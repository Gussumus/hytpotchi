/**
 * Платные темы лаунчера и дизайнер тем (ROADMAP 20, 36) — данные в хабе; права проверяет воркер.
 *
 * Тема — только цвета из набора переменных (акцент, фон, карточки, текст), затемнение и размытие
 * фона и сам фон (картинка или короткое видео до 5 МБ). Ни CSS, ни скриптов — тема ничего не сломает.
 * Сервер не пропускает тему, где текст сливается с фоном (контраст по WCAG).
 *
 * Дизайнер: черновик → «На рассмотрение» → админ ставит цену и публикует (или «Вернуть» с причиной).
 * Продаётся как предмет косметики (own:<ник>, id theme_<…>); дизайнеру — процент с продаж, как
 * блогеру: начисления видят владелец и бухгалтер, выплаты отмечают вручную.
 *
 * Фон лежит в KV кусками по 512 КБ (themebg:<id>:<n>): ответ через релей и SiteLink должен быть меньше 1 МБ.
 */
import type { StorageLike } from './hub.ts'

export const THEME_PREFIX = 'theme_'
export const BG_PART = 512 * 1024
export const MAX_BG = 5 * 1024 * 1024
export const BG_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm']
const MAX_THEMES = 200

export interface ThemeColors {
  accent: string
  bg: string
  surface: string
  text: string
}

export interface Theme {
  id: string
  name: string
  author: string
  authorName: string
  colors: ThemeColors
  /** Затемнение фона, % (0–80) */
  dim: number
  /** Размытие фона, px (0–20) */
  blur: number
  bg: { mime: string; parts: number; size: number } | null
  status: 'draft' | 'review' | 'published' | 'rejected'
  /** Цена в рублях — ставит админ при публикации */
  price: number | null
  note?: string
  created: number
  updated: number
  publishedBy?: string
  sales: number
}

export interface Designer {
  nick: string
  /** Процент с продаж (задаёт владелец) */
  percent: number
  /** Начислено и выплачено, копейки */
  earned: number
  paid: number
  sales: number
  payouts: { sum: number; note: string; by: string; at: number }[]
}

export class ThemeError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

// ── Контраст (WCAG 2) ──────────────────────────────────────────────────────

const HEX = /^#[0-9a-f]{6}$/
function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}
function lum(hex: string) {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrast(a: string, b: string) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** Проверить цвета; ошибка — понятным текстом, что поправить */
export function cleanColors(v: unknown): ThemeColors {
  const c = (v ?? {}) as Record<string, unknown>
  const out = {} as ThemeColors
  for (const k of ['accent', 'bg', 'surface', 'text'] as const) {
    const s = String(c[k] ?? '').toLowerCase()
    if (!HEX.test(s)) throw new ThemeError('Цвета — в виде #rrggbb')
    out[k] = s
  }
  if (contrast(out.text, out.bg) < 4.5) throw new ThemeError(`Текст сливается с фоном (контраст ${contrast(out.text, out.bg).toFixed(1)}, нужно от 4,5) — сделайте текст светлее или фон темнее`)
  if (contrast(out.text, out.surface) < 4.5) throw new ThemeError(`Текст сливается с карточками (контраст ${contrast(out.text, out.surface).toFixed(1)}, нужно от 4,5)`)
  if (contrast(out.accent, out.bg) < 3) throw new ThemeError(`Акцент плохо виден на фоне (контраст ${contrast(out.accent, out.bg).toFixed(1)}, нужно от 3)`)
  return out
}

const trim = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '')
const clamp = (v: unknown, lo: number, hi: number, def: number) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : def
}

/** Что видит игрок */
export function publicTheme(t: Theme) {
  return { id: t.id, name: t.name, author: t.authorName, colors: t.colors, dim: t.dim, blur: t.blur, bg: t.bg, price: t.price }
}

export class Themes {
  private storage: StorageLike
  private now: () => number
  constructor(storage: StorageLike, now: () => number = Date.now) {
    this.storage = storage
    this.now = now
  }

  async all(): Promise<Theme[]> {
    return (await this.storage.get<Theme[]>('themes')) ?? []
  }
  private async saveAll(list: Theme[]) {
    await this.storage.put('themes', list.slice(0, MAX_THEMES))
  }
  async get(id: string): Promise<Theme> {
    const t = (await this.all()).find((x) => x.id === id)
    if (!t) throw new ThemeError('Тема не найдена', 404)
    return t
  }
  async published() {
    return (await this.all()).filter((t) => t.status === 'published').map(publicTheme)
  }

  private async update(id: string, fn: (t: Theme) => void) {
    const list = await this.all()
    const t = list.find((x) => x.id === id)
    if (!t) throw new ThemeError('Тема не найдена', 404)
    fn(t)
    t.updated = this.now()
    await this.saveAll(list)
    return t
  }

  /** Создать или изменить черновик. Опубликованную менять нельзя — сначала снять с продажи */
  async save(body: Record<string, unknown>, by: { nick: string; staff: boolean }): Promise<Theme> {
    const name = trim(body.name, 40)
    if (name.length < 3) throw new ThemeError('Название: от 3 до 40 символов')
    const colors = cleanColors(body.colors)
    const dim = clamp(body.dim, 0, 80, 30)
    const blur = clamp(body.blur, 0, 20, 0)
    const list = await this.all()
    const id = typeof body.id === 'string' ? body.id : null
    if (id) {
      return this.update(id, (t) => {
        if (t.author !== by.nick.toLowerCase() && !by.staff) throw new ThemeError('Это тема другого дизайнера', 403)
        if (t.status === 'published') throw new ThemeError('Тема в магазине — попросите админа снять её с продажи, чтобы изменить', 409)
        Object.assign(t, { name, colors, dim, blur })
        if (t.status === 'rejected') t.status = 'draft'
      })
    }
    const now = this.now()
    const t: Theme = {
      id: THEME_PREFIX + crypto.randomUUID().replace(/-/g, '').slice(0, 10),
      name, author: by.nick.toLowerCase(), authorName: by.nick, colors, dim, blur, bg: null,
      status: 'draft', price: null, created: now, updated: now, sales: 0,
    }
    await this.saveAll([t, ...list])
    return t
  }

  /** Фон загружен целиком (куски уже в KV) */
  setBg(id: string, bg: Theme['bg']) {
    return this.update(id, (t) => {
      if (t.status === 'published') throw new ThemeError('Тема в магазине — фон не меняется', 409)
      t.bg = bg
    })
  }

  submit(id: string, nick: string) {
    return this.update(id, (t) => {
      if (t.author !== nick.toLowerCase()) throw new ThemeError('Это тема другого дизайнера', 403)
      if (t.status !== 'draft' && t.status !== 'rejected') throw new ThemeError('Тема уже на рассмотрении или в магазине', 409)
      t.status = 'review'
      delete t.note
    })
  }

  publish(id: string, price: unknown, by: string) {
    const p = Math.round(Number(price))
    if (!(p >= 1 && p <= 10_000)) throw new ThemeError('Цена: от 1 до 10 000 ₽')
    return this.update(id, (t) => {
      if (t.status !== 'review' && t.status !== 'published') throw new ThemeError('Тема не на рассмотрении', 409)
      cleanColors(t.colors)
      Object.assign(t, { status: 'published', price: p, publishedBy: by })
      delete t.note
    })
  }

  reject(id: string, note: unknown) {
    const why = trim(note, 300)
    if (why.length < 3) throw new ThemeError('Напишите, что поправить — дизайнер это увидит')
    return this.update(id, (t) => {
      if (t.status !== 'review') throw new ThemeError('Тема не на рассмотрении', 409)
      Object.assign(t, { status: 'rejected', note: why })
    })
  }

  /** Снять с продажи: купившие оставляют тему себе */
  unpublish(id: string) {
    return this.update(id, (t) => {
      if (t.status !== 'published') throw new ThemeError('Тема не в магазине', 409)
      t.status = 'draft'
    })
  }

  async remove(id: string, by: { nick: string; staff: boolean }) {
    const t = await this.get(id)
    if (t.author !== by.nick.toLowerCase() && !by.staff) throw new ThemeError('Это тема другого дизайнера', 403)
    if (t.status === 'published' || t.sales > 0) throw new ThemeError('Тему уже покупали или она в магазине — удалить нельзя', 409)
    await this.saveAll((await this.all()).filter((x) => x.id !== id))
    return t
  }

  // ---------- Дизайнеры и деньги ----------

  async designers(): Promise<Designer[]> {
    return (await this.storage.get<Designer[]>('themes:designers')) ?? []
  }
  private async designer(nick: string): Promise<{ list: Designer[]; d: Designer }> {
    const list = await this.designers()
    const n = nick.toLowerCase()
    let d = list.find((x) => x.nick === n)
    if (!d) {
      d = { nick: n, percent: 0, earned: 0, paid: 0, sales: 0, payouts: [] }
      list.push(d)
    }
    return { list, d }
  }

  async setPercent(nick: string, percent: unknown) {
    const p = Number(percent)
    if (!(p >= 0 && p <= 90)) throw new ThemeError('Процент: от 0 до 90')
    const { list, d } = await this.designer(nick)
    d.percent = Math.round(p * 10) / 10
    await this.storage.put('themes:designers', list)
    return d
  }

  /** Купили тему — начислить дизайнеру */
  async sale(items: string[], sumRub: number, orderId: string) {
    const id = items.find((i) => i.startsWith(THEME_PREFIX))
    if (!id || !orderId || !(sumRub > 0)) return
    if (await this.storage.get(`themes:paid:${orderId}`)) return
    const list = await this.all()
    const t = list.find((x) => x.id === id)
    if (!t) return
    t.sales++
    await this.saveAll(list)
    const { list: ds, d } = await this.designer(t.author)
    const earn = Math.floor(sumRub * d.percent)
    d.earned += earn
    d.sales++
    await this.storage.put('themes:designers', ds)
    await this.storage.put(`themes:paid:${orderId}`, { nick: d.nick, earn })
  }

  /** Деньги за тему вернули — снять начисление */
  async refund(orderId: string) {
    const paid = await this.storage.get<{ nick: string; earn: number } | string>(`themes:paid:${orderId}`)
    if (!paid || typeof paid !== 'object') return
    await this.storage.put(`themes:paid:${orderId}`, 'refunded')
    const { list, d } = await this.designer(paid.nick)
    d.earned -= paid.earn
    d.sales = Math.max(0, d.sales - 1)
    await this.storage.put('themes:designers', list)
  }

  async payout(nick: string, sumRub: unknown, note: unknown, by: string) {
    const sum = Math.round(Number(sumRub) * 100)
    if (!(sum > 0)) throw new ThemeError('Сумма выплаты — больше нуля')
    const { list, d } = await this.designer(nick)
    if (sum > d.earned - d.paid) throw new ThemeError('Это больше, чем начислено')
    d.paid += sum
    d.payouts = [{ sum, note: trim(note, 200), by, at: this.now() }, ...d.payouts].slice(0, 50)
    await this.storage.put('themes:designers', list)
    return d
  }
}
