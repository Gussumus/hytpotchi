/**
 * SMM-специалисты и блогеры (ROADMAP 31). Живёт в хабе (Durable Object), рядом с аккаунтами.
 *
 * Посты (роль smm, «Админ» → «SMM»): текст + ссылка на видео, каналы telegram/discord/vk.
 *   черновик → на одобрение → владелец/админ «Опубликовать» (отправляет воркер, smm-publish.ts) или «Вернуть».
 *   Хранилище: smm:post:<id>, smm:posts — номера, новые первыми (до MAX_POSTS).
 *
 * Блогеры (роль promoter): у каждого свой код. Новый игрок вводит код в «Аккаунтах» (первые ENTER_DAYS дней)
 * — с его покупок блогеру начисляется percent% (в копейках, округление вниз). Выплаты — вручную, владелец
 * отмечает их в админке.
 *   POST /api/promo/me              [🔑] → {canEnter, enterUntil, blogger}
 *   POST /api/promo/enter {code}    [🔑] → то же
 *   Хранилище: smm:pr:<userId> — блогер, smm:prs — список id, smm:code:<КОД> → userId,
 *   smm:sales:<userId> — последние покупки, smm:paid:<orderId> — счёт уже учтён.
 *   В аккаунте игрока: promoBy (id блогера), promoAt.
 *
 * Каналы (только владелец): smm:channels — {telegram: {chat}, discord: {webhook}, vk: {group, token}}.
 * Секреты наружу не отдаём — только «настроено» и хвост.
 *
 * Автопосты (ROADMAP 15): объявление из админки, новая версия лаунчера и старт акции сами уходят во все
 * настроенные каналы — постом от AUTO_AUTHOR, сразу без одобрения (видно в списке постов, неудачный можно
 * повторить). Что включено — smm:auto (владелец); каждое событие — один раз (smm:sent:<ключ>),
 * последняя увиденная версия — smm:release (самую первую только запоминаем, чтобы не постить старую).
 */

export const CHANNELS = ['telegram', 'discord', 'vk'] as const
/** Автор автопостов: не ник (у ников нет «@»), уведомлений никому не уходит */
export const AUTO_AUTHOR = '@auto'
export const AUTO_KINDS = ['announce', 'release', 'sale'] as const
/** Картинка для автопоста об обновлении (лежит в репозитории, assets/update-card.png). Только она и никакая другая */
export const UPDATE_IMAGE = 'https://raw.githubusercontent.com/Gussumus/hytpotchi/main/assets/update-card.png'
export type AutoKind = (typeof AUTO_KINDS)[number]
export interface AutoConfig {
  announce: boolean
  release: boolean
  sale: boolean
  /** Ссылка в постах о новой версии (сайт); пусто — страница выпуска на GitHub */
  link: string
}
export const DEFAULT_AUTO: AutoConfig = { announce: true, release: true, sale: true, link: '' }
export type Channel = (typeof CHANNELS)[number]

export const MAX_POSTS = 200
export const MAX_TEXT = 3000
export const MAX_NOTE = 500
export const ENTER_DAYS = 30
export const STARLOCS_CODE = 'STARLOCS'
export const DEFAULT_PERCENT = 10
export const MAX_PERCENT = 50
export const MAX_SALES = 200
export const MAX_PAYOUTS = 100
export const MAX_BLOGGER_PLAYERS = 500
const DAY = 86_400_000

export type PostStatus = 'draft' | 'review' | 'publishing' | 'published' | 'failed' | 'rejected'

export interface ChannelResult {
  ok: boolean
  error?: string
  url?: string
  at: number
}

export interface Post {
  id: string
  author: string
  text: string
  link: string
  /** Картинка к посту (только Telegram и Discord) */
  image?: string
  channels: Channel[]
  status: PostStatus
  /** Почему вернули на доработку */
  note?: string
  created: number
  updated: number
  /** Кто и когда отправил на каналы */
  publishedBy?: string
  publishedAt?: number
  results?: Partial<Record<Channel, ChannelResult>>
}

export interface ChannelConfig {
  telegram?: { chat: string }
  discord?: { webhook: string }
  vk?: { group: string; token: string }
}

export interface Payout {
  at: number
  /** Копейки */
  sum: number
  by: string
  note: string
}

export interface Blogger {
  id: string
  nick: string
  code: string
  percent: number
  added: number
  by: string
  /** Сколько игроков ввели код */
  players: number
  /** Последние игроки: ник и когда ввёл */
  recent: { nick: string; at: number }[]
  /** Покупок приведённых игроков, их сумма (₽), начислено и выплачено (копейки) */
  sales: number
  revenue: number
  earned: number
  paid: number
  payouts: Payout[]
}

export interface BloggerSale {
  at: number
  nick: string
  /** ₽ */
  sum: number
  /** Копейки */
  earn: number
}

export class SmmError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

interface Storage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
}

/** Поля аккаунта, нужные блогерам (User из hub.ts) */
export interface PromoUser {
  id: string
  nick: string
  created: number
  promoBy?: string
  promoAt?: number
  promoReward?: string
}

export interface SmmDeps {
  storage: Storage
  now: () => number
  user(id: string): Promise<PromoUser | undefined>
  userByNick(nick: string): Promise<PromoUser | undefined>
  save(user: PromoUser): Promise<void>
  banned(user: PromoUser): boolean
  notify(userId: string, text: string, from?: string): Promise<void>
}

/** Код как ввёл игрок → вид в хранилище: заглавные, без пробелов и дефисов */
export function cleanCode(raw: unknown): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .slice(0, 20)
}

const CODE_RE = /^[A-Z0-9_]{3,16}$/

/** Ссылка на видео: только http(s), без пробелов */
export function cleanLink(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (s.length > 500 || /\s/.test(s)) throw new SmmError(400, 'Ссылка — одной строкой, до 500 символов')
  let u: URL
  try {
    u = new URL(s)
  } catch {
    throw new SmmError(400, 'Ссылка должна начинаться с https://')
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SmmError(400, 'Ссылка должна начинаться с https://')
  return u.toString()
}

export function cleanChannels(raw: unknown): Channel[] {
  const list = Array.isArray(raw) ? raw : []
  return CHANNELS.filter((c) => list.includes(c))
}

/** Хвост секрета для показа: «настроено …abcd» */
const tail = (s: string | undefined) => (s ? `…${s.slice(-4)}` : '')

export class Smm {
  private d: SmmDeps

  constructor(deps: SmmDeps) {
    this.d = deps
  }

  // ---------- Посты ----------

  async post(id: string): Promise<Post | null> {
    if (!/^[a-z0-9]{8,32}$/.test(id)) return null
    return (await this.d.storage.get<Post>(`smm:post:${id}`)) ?? null
  }

  private async savePost(p: Post) {
    p.updated = this.d.now()
    await this.d.storage.put(`smm:post:${p.id}`, p)
  }

  async posts(): Promise<Post[]> {
    const ids = (await this.d.storage.get<string[]>('smm:posts')) ?? []
    const out: Post[] = []
    for (const id of ids) {
      const p = await this.post(id)
      if (p) out.push(p)
    }
    return out
  }

  /** Создать или изменить пост. Менять можно черновик и возвращённый; чужой — только staff */
  async save(raw: unknown, who: { nick: string; staff: boolean }): Promise<Post> {
    const r = (raw ?? {}) as Record<string, unknown>
    const text = String(r.text ?? '').trim()
    if (!text) throw new SmmError(400, 'Напишите текст поста')
    if (text.length > MAX_TEXT) throw new SmmError(400, `Текст — до ${MAX_TEXT} символов`)
    const link = cleanLink(r.link)
    const channels = cleanChannels(r.channels)
    if (!channels.length) throw new SmmError(400, 'Выберите хотя бы один канал')
    const now = this.d.now()
    if (typeof r.id === 'string' && r.id) {
      const p = await this.post(r.id)
      if (!p) throw new SmmError(404, 'Нет такого поста')
      if (!who.staff && p.author !== who.nick.toLowerCase()) throw new SmmError(403, 'Это чужой пост')
      if (p.status !== 'draft' && p.status !== 'rejected') throw new SmmError(409, 'Пост уже отправлен — менять нельзя')
      Object.assign(p, { text, link, channels, status: 'draft' as const })
      await this.savePost(p)
      return p
    }
    const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')
    const p: Post = { id, author: who.nick.toLowerCase(), text, link, channels, status: 'draft', created: now, updated: now }
    await this.savePost(p)
    const ids = (await this.d.storage.get<string[]>('smm:posts')) ?? []
    const keep = [id, ...ids]
    for (const old of keep.slice(MAX_POSTS)) await this.d.storage.delete(`smm:post:${old}`)
    await this.d.storage.put('smm:posts', keep.slice(0, MAX_POSTS))
    return p
  }

  async remove(id: string, who: { nick: string; staff: boolean }): Promise<void> {
    const p = await this.post(id)
    if (!p) return
    if (!who.staff && p.author !== who.nick.toLowerCase()) throw new SmmError(403, 'Это чужой пост')
    if (!who.staff && p.status !== 'draft' && p.status !== 'rejected') throw new SmmError(409, 'Отправленный пост удалить нельзя')
    if (p.status === 'publishing') throw new SmmError(409, 'Пост сейчас публикуется')
    await this.d.storage.delete(`smm:post:${id}`)
    const ids = (await this.d.storage.get<string[]>('smm:posts')) ?? []
    await this.d.storage.put(
      'smm:posts',
      ids.filter((x) => x !== id),
    )
  }

  /** Отправить на одобрение */
  async submit(id: string, who: { nick: string; staff: boolean }): Promise<Post> {
    const p = await this.post(id)
    if (!p) throw new SmmError(404, 'Нет такого поста')
    if (!who.staff && p.author !== who.nick.toLowerCase()) throw new SmmError(403, 'Это чужой пост')
    if (p.status !== 'draft' && p.status !== 'rejected') throw new SmmError(409, 'Пост уже отправлен')
    p.status = 'review'
    delete p.note
    await this.savePost(p)
    return p
  }

  async reject(id: string, note: unknown): Promise<Post> {
    const p = await this.post(id)
    if (!p) throw new SmmError(404, 'Нет такого поста')
    if (p.status !== 'review') throw new SmmError(409, 'Вернуть можно только пост на одобрении')
    p.status = 'rejected'
    p.note = String(note ?? '').trim().slice(0, MAX_NOTE)
    await this.savePost(p)
    await this.notifyNick(p.author, `Пост вернули на доработку${p.note ? `: ${p.note}` : ''}`)
    return p
  }

  /**
   * Начать публикацию: пост на одобрении (или неудачный — повторить) → publishing.
   * Возвращает пост и каналы, куда ещё не ушло. Повторное нажатие, пока идёт отправка, — 409.
   */
  async lock(id: string): Promise<{ post: Post; pending: Channel[] }> {
    const p = await this.post(id)
    if (!p) throw new SmmError(404, 'Нет такого поста')
    // Зависшая отправка (воркер упал) — через 5 минут можно повторить
    const stale = p.status === 'publishing' && this.d.now() - p.updated > 5 * 60_000
    if (p.status !== 'review' && p.status !== 'failed' && !stale) {
      throw new SmmError(409, p.status === 'publishing' ? 'Пост уже публикуется' : 'Этот пост не ждёт публикации')
    }
    const pending = p.channels.filter((c) => !p.results?.[c]?.ok)
    p.status = 'publishing'
    await this.savePost(p)
    return { post: p, pending }
  }

  /** Итог публикации от воркера */
  async published(id: string, results: Partial<Record<Channel, ChannelResult>>, by: string): Promise<Post> {
    const p = await this.post(id)
    if (!p) throw new SmmError(404, 'Нет такого поста')
    p.results = { ...p.results }
    for (const c of CHANNELS) {
      const r = results[c]
      if (r) p.results[c] = { ok: !!r.ok, at: this.d.now(), ...(r.error ? { error: String(r.error).slice(0, 300) } : {}), ...(r.url ? { url: String(r.url).slice(0, 500) } : {}) }
    }
    const allOk = p.channels.every((c) => p.results?.[c]?.ok)
    p.status = allOk ? 'published' : 'failed'
    p.publishedBy = by
    p.publishedAt = this.d.now()
    await this.savePost(p)
    if (allOk) await this.notifyNick(p.author, 'Ваш пост опубликован')
    return p
  }

  // ---------- Автопосты ----------

  async auto(): Promise<AutoConfig> {
    return { ...DEFAULT_AUTO, ...(await this.d.storage.get<Partial<AutoConfig>>('smm:auto')) }
  }

  async setAuto(raw: unknown): Promise<AutoConfig> {
    const r = (raw ?? {}) as Record<string, unknown>
    const a = await this.auto()
    for (const k of AUTO_KINDS) if (typeof r[k] === 'boolean') a[k] = r[k] as boolean
    if (r.link !== undefined) a.link = cleanLink(r.link)
    await this.d.storage.put('smm:auto', a)
    return a
  }

  /**
   * Автопост: пост от AUTO_AUTHOR сразу в публикацию, во все настроенные каналы.
   * key — событие один раз (повтор → null); null также если этот вид выключен или каналов нет.
   */
  async autoPost(kind: AutoKind, key: string | null, text: string, link: string, image = ''): Promise<{ post: Post; pending: Channel[]; config: ChannelConfig } | null> {
    const auto = await this.auto()
    if (!AUTO_KINDS.includes(kind) || !auto[kind]) return null
    const config = await this.channels()
    const channels = CHANNELS.filter((c) => config[c])
    if (!channels.length) return null
    if (key) {
      const k = `smm:sent:${key.slice(0, 100)}`
      if (await this.d.storage.get(k)) return null
      await this.d.storage.put(k, this.d.now())
    }
    const p = await this.save({ text: text.slice(0, MAX_TEXT), link, channels }, { nick: AUTO_AUTHOR, staff: true })
    if (image === UPDATE_IMAGE) {
      p.image = image
      await this.savePost(p)
    }
    await this.submit(p.id, { nick: AUTO_AUTHOR, staff: true })
    return { ...(await this.lock(p.id)), config }
  }

  /** Новая версия лаунчера: true — видим впервые. Самую первую только запоминаем */
  async newRelease(version: string): Promise<boolean> {
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)) return false
    const last = await this.d.storage.get<string>('smm:release')
    if (last === version) return false
    await this.d.storage.put('smm:release', version)
    return last !== undefined
  }

  // ---------- Каналы ----------

  async channels(): Promise<ChannelConfig> {
    return (await this.d.storage.get<ChannelConfig>('smm:channels')) ?? {}
  }

  /** Что видит админка: без секретов */
  async channelsView() {
    const c = await this.channels()
    return {
      telegram: c.telegram ? { chat: c.telegram.chat } : null,
      discord: c.discord ? { webhook: tail(c.discord.webhook) } : null,
      vk: c.vk ? { group: c.vk.group, token: tail(c.vk.token) } : null,
    }
  }

  /**
   * Изменить каналы. У каждого: объект — задать, null — убрать, нет поля — не трогать.
   * Секрет (вебхук, токен VK) можно не присылать заново — тогда остаётся прежний.
   */
  async setChannels(raw: unknown) {
    const r = (raw ?? {}) as Record<string, unknown>
    const c = await this.channels()
    const s = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max)
    if (r.telegram === null) delete c.telegram
    else if (r.telegram && typeof r.telegram === 'object') {
      const chat = s((r.telegram as Record<string, unknown>).chat, 100)
      if (!/^(@[A-Za-z0-9_]{4,64}|-?\d{5,20})$/.test(chat)) throw new SmmError(400, 'Telegram: @имя_канала или числовой id (-100…)')
      c.telegram = { chat }
    }
    if (r.discord === null) delete c.discord
    else if (r.discord && typeof r.discord === 'object') {
      const webhook = s((r.discord as Record<string, unknown>).webhook, 300) || c.discord?.webhook || ''
      if (!/^https:\/\/(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) {
        throw new SmmError(400, 'Discord: адрес вебхука https://discord.com/api/webhooks/…')
      }
      c.discord = { webhook }
    }
    if (r.vk === null) delete c.vk
    else if (r.vk && typeof r.vk === 'object') {
      const v = r.vk as Record<string, unknown>
      const group = s(v.group, 20).replace(/^-/, '')
      const token = s(v.token, 400) || c.vk?.token || ''
      if (!/^\d{1,15}$/.test(group)) throw new SmmError(400, 'VK: числовой id группы (без минуса)')
      if (token.length < 20) throw new SmmError(400, 'VK: вставьте токен доступа')
      c.vk = { group, token }
    }
    await this.d.storage.put('smm:channels', c)
    return this.channelsView()
  }

  // ---------- Блогеры ----------

  async blogger(id: string): Promise<Blogger | null> {
    return (await this.d.storage.get<Blogger>(`smm:pr:${id}`)) ?? null
  }

  async bloggers(): Promise<Blogger[]> {
    const ids = (await this.d.storage.get<string[]>('smm:prs')) ?? []
    const out: Blogger[] = []
    for (const id of ids) {
      const b = await this.blogger(id)
      if (b) out.push(b)
    }
    return out
  }

  async sales(id: string): Promise<BloggerSale[]> {
    return (await this.d.storage.get<BloggerSale[]>(`smm:sales:${id}`)) ?? []
  }

  /**
   * Список блогеров поменялся (роль promoter в «Команде»): новым — запись и код (ник), у убранных код
   * перестаёт работать, но запись с деньгами остаётся.
   */
  async syncBloggers(nicks: string[], by: string): Promise<void> {
    const ids = (await this.d.storage.get<string[]>('smm:prs')) ?? []
    const keep: string[] = []
    for (const nick of nicks) {
      const u = await this.d.userByNick(nick)
      if (!u) continue
      keep.push(u.id)
      const old = await this.blogger(u.id)
      if (old) {
        if (old.code && !(await this.d.storage.get(`smm:code:${old.code}`))) await this.d.storage.put(`smm:code:${old.code}`, u.id)
        continue
      }
      let code = cleanCode(u.nick)
      if (!CODE_RE.test(code) || (await this.d.storage.get(`smm:code:${code}`))) code = ''
      const b: Blogger = {
        id: u.id,
        nick: u.nick,
        code,
        percent: DEFAULT_PERCENT,
        added: this.d.now(),
        by,
        players: 0,
        recent: [],
        sales: 0,
        revenue: 0,
        earned: 0,
        paid: 0,
        payouts: [],
      }
      await this.d.storage.put(`smm:pr:${u.id}`, b)
      if (code) await this.d.storage.put(`smm:code:${code}`, u.id)
    }
    for (const id of ids) {
      if (keep.includes(id)) continue
      const b = await this.blogger(id)
      if (b?.code && (await this.d.storage.get(`smm:code:${b.code}`)) === id) await this.d.storage.delete(`smm:code:${b.code}`)
    }
    // Убранные остаются в списке (там долг по выплатам), пока по ним есть деньги
    const rest = []
    for (const id of ids) {
      if (keep.includes(id)) continue
      const b = await this.blogger(id)
      if (b && b.earned > b.paid) rest.push(id)
    }
    await this.d.storage.put('smm:prs', [...new Set([...keep, ...rest])])
  }

  /** Есть ли у блогера действующий код (он сейчас в роли) */
  private async active(b: Blogger): Promise<boolean> {
    return !!b.code && (await this.d.storage.get<string>(`smm:code:${b.code}`)) === b.id
  }

  /** Владелец: процент и код блогера */
  async setBlogger(nick: string, raw: unknown): Promise<Blogger> {
    const u = await this.d.userByNick(nick)
    const b = u ? await this.blogger(u.id) : null
    if (!u || !b) throw new SmmError(404, 'Нет такого блогера')
    const r = (raw ?? {}) as Record<string, unknown>
    if (r.percent !== undefined) {
      const p = Number(r.percent)
      if (!Number.isFinite(p) || p < 0 || p > MAX_PERCENT) throw new SmmError(400, `Процент — от 0 до ${MAX_PERCENT}`)
      b.percent = Math.round(p * 10) / 10
    }
    if (r.code !== undefined) {
      const code = cleanCode(r.code)
      if (!CODE_RE.test(code)) throw new SmmError(400, 'Код — 3–16 латинских букв, цифр или _')
      if (code !== b.code) {
        const taken = await this.d.storage.get<string>(`smm:code:${code}`)
        if (taken && taken !== b.id) throw new SmmError(409, 'Этот код уже занят')
        // Убранный из роли блогер — код запоминаем, но он не работает, пока роль не вернут
        const wasActive = !b.code || (await this.active(b))
        if (b.code && (await this.active(b))) await this.d.storage.delete(`smm:code:${b.code}`)
        b.code = code
        if (wasActive) await this.d.storage.put(`smm:code:${code}`, b.id)
      }
    }
    await this.d.storage.put(`smm:pr:${b.id}`, b)
    return b
  }

  /** Владелец: отметить выплату блогеру (sum — рубли, можно с копейками) */
  async payout(nick: string, sumRub: unknown, note: unknown, by: string): Promise<Blogger> {
    const u = await this.d.userByNick(nick)
    const b = u ? await this.blogger(u.id) : null
    if (!u || !b) throw new SmmError(404, 'Нет такого блогера')
    const sum = Math.round(Number(sumRub) * 100)
    if (!Number.isFinite(sum) || sum <= 0) throw new SmmError(400, 'Сумма выплаты — больше нуля')
    if (sum > b.earned - b.paid) throw new SmmError(409, `Больше, чем должны: ${((b.earned - b.paid) / 100).toFixed(2)} ₽`)
    b.paid += sum
    b.payouts = [{ at: this.d.now(), sum, by, note: String(note ?? '').trim().slice(0, 200) }, ...b.payouts].slice(0, MAX_PAYOUTS)
    await this.d.storage.put(`smm:pr:${b.id}`, b)
    await this.d.notify(b.id, `Вам отмечена выплата ${(sum / 100).toFixed(2)} ₽ за продвижение Hytpotchi`)
    return b
  }

  /** Вид для самого блогера и для админки */
  async bloggerView(b: Blogger) {
    return {
      nick: b.nick,
      code: b.code,
      active: await this.active(b),
      percent: b.percent,
      players: b.players,
      recent: b.recent,
      sales: b.sales,
      revenue: b.revenue,
      earned: b.earned,
      paid: b.paid,
      owed: b.earned - b.paid,
      payouts: b.payouts,
      lastSales: (await this.sales(b.id)).slice(0, 50),
    }
  }

  // ---------- Игрок: код блогера ----------

  async promoView(me: PromoUser) {
    const by = me.promoBy ? await this.blogger(me.promoBy) : null
    const enterUntil = me.created + ENTER_DAYS * DAY
    return { canEnter: !me.promoBy && this.d.now() < enterUntil, enterUntil, blogger: by?.nick ?? null }
  }

  async enter(me: PromoUser, raw: unknown, rewardItem?: string) {
    if (me.promoBy) throw new SmmError(409, 'Вы уже ввели код блогера')
    if (this.d.now() >= me.created + ENTER_DAYS * DAY) {
      throw new SmmError(409, `Код блогера можно ввести только в первые ${ENTER_DAYS} дней после регистрации`)
    }
    const code = cleanCode(raw)
    if (!CODE_RE.test(code)) throw new SmmError(400, 'Код — латинские буквы и цифры')
    const id = await this.d.storage.get<string>(`smm:code:${code}`)
    const b = id ? await this.blogger(id) : null
    const owner = id ? await this.d.user(id) : undefined
    if (!b || !owner || this.d.banned(owner)) throw new SmmError(404, 'Нет такого кода — проверьте, нет ли опечатки')
    if (b.id === me.id) throw new SmmError(400, 'Это ваш собственный код — его вводят ваши зрители')
    me.promoBy = b.id
    me.promoAt = this.d.now()
    if (code === STARLOCS_CODE && rewardItem) me.promoReward = rewardItem
    await this.d.save(me)
    b.players++
    b.recent = [{ nick: me.nick, at: this.d.now() }, ...b.recent].slice(0, MAX_BLOGGER_PLAYERS)
    await this.d.storage.put(`smm:pr:${b.id}`, b)
    return this.promoView(me)
  }

  /** Internal worker-only reward lease. Claim is bound to the authenticated account. */
  async claimPromoReward(me: PromoUser) {
    if (!me.promoReward) return null
    const key = `smm:prize:${me.id}`
    const old = await this.d.storage.get<{ lease: string; until: number; done?: boolean }>(key)
    if (old?.done || (old && old.until > this.d.now())) return null
    const lease = crypto.randomUUID()
    // Keep retries away from KV propagation time; prior successful writes are idempotent.
    await this.d.storage.put(key, { lease, until: this.d.now() + 180_000 })
    return { nick: me.nick, item: me.promoReward, lease, orderId: `promo:STARLOCS:${me.id}` }
  }

  async finishPromoReward(me: PromoUser, lease: unknown) {
    const key = `smm:prize:${me.id}`
    const old = await this.d.storage.get<{ lease: string; until: number; done?: boolean }>(key)
    if (!me.promoReward || !old || old.lease !== lease) throw new SmmError(409, 'Награда уже обрабатывается')
    if (!old.done) {
      await this.d.storage.put(key, { ...old, done: true })
      await this.d.notify(me.id, 'Промокод STARLOCS: косметика и один день Plus начислены!', 'Hytpotchi').catch(() => {})
    }
    return { ok: true }
  }

  /** Оплаченный счёт (из shop.ts через хаб): начислить блогеру, если покупатель пришёл по коду. Идемпотентно */
  async sale(nick: string, sumRub: number, orderId: string): Promise<void> {
    if (!nick || !orderId || !(sumRub > 0)) return
    if (await this.d.storage.get(`smm:paid:${orderId}`)) return
    const buyer = await this.d.userByNick(nick)
    if (!buyer?.promoBy) return
    const b = await this.blogger(buyer.promoBy)
    if (!b) return
    const earn = Math.floor(sumRub * b.percent)
    // Кому и сколько начислили — чтобы снять при возврате денег (ROADMAP 5)
    await this.d.storage.put(`smm:paid:${orderId}`, { b: b.id, sum: sumRub, earn })
    b.sales++
    b.revenue += sumRub
    b.earned += earn
    await this.d.storage.put(`smm:pr:${b.id}`, b)
    const list = await this.sales(b.id)
    await this.d.storage.put(`smm:sales:${b.id}`, [{ at: this.d.now(), nick: buyer.nick, sum: sumRub, earn }, ...list].slice(0, MAX_SALES))
  }

  /** Деньги за счёт вернули — снять начисление блогеру. Старые записи (без суммы) не трогаем */
  async refund(orderId: string): Promise<void> {
    const paid = await this.d.storage.get<{ b: string; sum: number; earn: number } | number>(`smm:paid:${orderId}`)
    if (!paid || typeof paid !== 'object') return
    const b = await this.blogger(paid.b)
    await this.d.storage.put(`smm:paid:${orderId}`, 'refunded')
    if (!b) return
    b.sales = Math.max(0, b.sales - 1)
    b.revenue -= paid.sum
    b.earned -= paid.earn
    await this.d.storage.put(`smm:pr:${b.id}`, b)
    const list = await this.sales(b.id)
    await this.d.storage.put(`smm:sales:${b.id}`, [{ at: this.d.now(), nick: 'возврат', sum: -paid.sum, earn: -paid.earn }, ...list].slice(0, MAX_SALES))
  }

  private async notifyNick(nick: string, text: string) {
    const u = await this.d.userByNick(nick)
    if (u) await this.d.notify(u.id, text)
  }
}
