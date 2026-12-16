/**
 * Партнёрские серверы Minecraft (ROADMAP 16, 34, 38).
 *
 * Места бесплатные. Добавить сервер можно только заявкой через Telegram-бота (tgservers.ts): бот
 * спрашивает данные, заявка ждёт админа серверов, он добавляет или отклоняет. Партнёр (роль
 * «Партнёр-сервер», привязана к одному серверу) правит свою карточку сам, а смену адреса —
 * опять через проверку админом серверов (чтобы не подменить адрес на чужой).
 *
 * Раз в 5 минут воркер пингует каждый сервер (pingMinecraft). Не отвечает — пометка «не отвечает»;
 * больше суток — сервер сам скрывается из списка, админ серверов получает уведомление; ожил —
 * возвращается сам.
 *
 * Хранится в хабе: srv:list — серверы, srv:apps — заявки. Картинки — в KV (srvimg:<id>).
 */
import type { StorageLike } from './hub.ts'

export const LOADERS = ['vanilla', 'fabric', 'forge', 'neoforge', 'quilt'] as const
export type Loader = (typeof LOADERS)[number]

export interface ServerStatus {
  online: boolean
  players: number | null
  max: number | null
  /** Версия, которую сообщил сам сервер */
  version: string | null
  checked: number | null
  /** Последний удачный ответ */
  okAt: number | null
  /** С какого момента не отвечает */
  downSince: number | null
  /** Скрыт, потому что не отвечает больше суток (вернётся сам) */
  autoHidden: boolean
}

export interface PartnerServer {
  id: string
  name: string
  address: string
  version: string
  loader: Loader
  description: string
  discord: string
  /** Короткая новость партнёра (до 200 символов) */
  news: string
  /** Есть картинка (srvimg:<id> в KV) */
  image: boolean
  /** Скрыт админом */
  hidden: boolean
  /** Ник партнёра (нижний регистр) */
  partner: string | null
  created: number
  updated: number
  status: ServerStatus
  /** Нажатия «Играть» по дням (МСК), последние 14 дней */
  plays: Record<string, number>
}

export interface ServerFields {
  name: string
  address: string
  version: string
  loader: Loader
  description: string
  discord: string
}

export interface ServerApp {
  id: string
  /** new — новый сервер; address — партнёр просит сменить адрес */
  kind: 'new' | 'address'
  serverId?: string
  data: Partial<ServerFields>
  /** Картинка из Telegram (file_id) — скачивается при одобрении */
  photo?: string
  from: { tg?: { id: number; name: string }; nick?: string }
  at: number
  status: 'open' | 'approved' | 'rejected'
  note?: string
  closedBy?: string
  closedAt?: number
}

export class ServerError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export const MAX_SERVERS = 100
const MAX_APPS = 200
/** Не отвечает дольше — скрыть из списка */
export const HIDE_AFTER_MS = 24 * 3_600_000
/** Открытых заявок от одного Telegram */
const APPS_PER_TG = 3

const MSK = 3 * 3_600_000
export const mskDay = (ms: number) => new Date(ms + MSK).toISOString().slice(0, 10)

const trim = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '')

/** host или host:port; без схемы и пробелов */
const ADDRESS_RE = /^(?=.{3,80}$)[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*(:\d{2,5})?$/
const VERSION_RE = /^1\.\d{1,2}(\.\d{1,2})?$/

export function cleanAddress(v: unknown): string {
  const a = trim(v, 80).toLowerCase().replace(/^minecraft:\/\//, '')
  if (!ADDRESS_RE.test(a)) throw new ServerError('Адрес сервера: например, play.example.ru или play.example.ru:25565')
  const port = Number(a.split(':')[1] ?? 25565)
  if (port < 1 || port > 65535) throw new ServerError('Порт: от 1 до 65535')
  // Свои и локальные адреса — нет: проверка с нашего сервера ходила бы во внутреннюю сеть
  const host = a.split(':')[0]
  if (host === 'localhost' || /^(10|127|0)\./.test(host) || host.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.startsWith('169.254.')) {
    throw new ServerError('Нужен внешний адрес сервера')
  }
  return a
}

export function cleanVersion(v: unknown): string {
  const s = trim(v, 10)
  if (!VERSION_RE.test(s)) throw new ServerError('Версия Minecraft: например, 1.20.1')
  return s
}

export function cleanLoader(v: unknown): Loader {
  const s = trim(v, 12).toLowerCase()
  const map: Record<string, Loader> = { ванилла: 'vanilla', vanilla: 'vanilla', без: 'vanilla', fabric: 'fabric', forge: 'forge', neoforge: 'neoforge', quilt: 'quilt' }
  const l = map[s]
  if (!l) throw new ServerError('Загрузчик: vanilla, fabric, forge, neoforge или quilt')
  return l
}

export function cleanDiscord(v: unknown): string {
  const s = trim(v, 100)
  if (!s || s === '-') return ''
  if (!/^(https:\/\/)?(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]{2,40}$/.test(s)) throw new ServerError('Ссылка на Discord: например, https://discord.gg/abcd')
  return s.startsWith('https://') ? s : `https://${s}`
}

export const cleanName = (v: unknown) => {
  const s = trim(v, 40)
  if (s.length < 3) throw new ServerError('Название: от 3 до 40 символов')
  return s
}
export const cleanDescription = (v: unknown) => {
  const s = trim(v, 300)
  if (s.length < 10) throw new ServerError('Описание: от 10 до 300 символов')
  return s
}

/** Поля карточки, которые меняют (все необязательны); адрес — отдельно */
export function cleanPatch(body: Record<string, unknown>, withAddress: boolean): Partial<ServerFields> & { news?: string } {
  const out: Partial<ServerFields> & { news?: string } = {}
  if (body.name !== undefined) out.name = cleanName(body.name)
  if (body.version !== undefined) out.version = cleanVersion(body.version)
  if (body.loader !== undefined) out.loader = cleanLoader(body.loader)
  if (body.description !== undefined) out.description = cleanDescription(body.description)
  if (body.discord !== undefined) out.discord = cleanDiscord(body.discord)
  if (body.news !== undefined) out.news = trim(body.news, 200)
  if (withAddress && body.address !== undefined) out.address = cleanAddress(body.address)
  return out
}

const emptyStatus = (): ServerStatus => ({ online: false, players: null, max: null, version: null, checked: null, okAt: null, downSince: null, autoHidden: false })

const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12)

/** Что видит игрок */
export function publicView(s: PartnerServer) {
  return {
    id: s.id,
    name: s.name,
    address: s.address,
    version: s.version,
    loader: s.loader,
    description: s.description,
    discord: s.discord,
    news: s.news,
    image: s.image,
    online: s.status.online,
    players: s.status.players,
    max: s.status.max,
    /** Не отвечает (но ещё меньше суток) */
    down: s.status.checked !== null && !s.status.online,
  }
}

/** Событие проверки, о котором надо сообщить */
export interface StatusEvent {
  id: string
  name: string
  kind: 'hidden' | 'back'
}

export class Servers {
  private storage: StorageLike
  private now: () => number
  constructor(storage: StorageLike, now: () => number = Date.now) {
    this.storage = storage
    this.now = now
  }

  async all(): Promise<PartnerServer[]> {
    return (await this.storage.get<PartnerServer[]>('srv:list')) ?? []
  }
  private async saveAll(list: PartnerServer[]) {
    await this.storage.put('srv:list', list)
  }
  async apps(): Promise<ServerApp[]> {
    return (await this.storage.get<ServerApp[]>('srv:apps')) ?? []
  }
  private async saveApps(list: ServerApp[]) {
    // Открытые — все, разобранные — последние 50
    const open = list.filter((a) => a.status === 'open')
    const closed = list.filter((a) => a.status !== 'open').slice(0, 50)
    await this.storage.put('srv:apps', [...open, ...closed].slice(0, MAX_APPS))
  }

  /** Список на «Главной»: без скрытых админом и упавших больше суток */
  async visible() {
    return (await this.all()).filter((s) => !s.hidden && !s.status.autoHidden).map(publicView)
  }

  async get(id: string): Promise<PartnerServer> {
    const s = (await this.all()).find((x) => x.id === id)
    if (!s) throw new ServerError('Сервер не найден', 404)
    return s
  }

  async ofPartner(nick: string): Promise<PartnerServer | null> {
    return (await this.all()).find((s) => s.partner === nick.toLowerCase()) ?? null
  }

  /** Заявка на новый сервер из Telegram-бота (поля уже проверены ботом — проверяем ещё раз) */
  async applyNew(data: Record<string, unknown>, tg: { id: number; name: string }, photo?: string): Promise<ServerApp> {
    const fields: ServerFields = {
      name: cleanName(data.name),
      address: cleanAddress(data.address),
      version: cleanVersion(data.version),
      loader: cleanLoader(data.loader),
      description: cleanDescription(data.description),
      discord: cleanDiscord(data.discord),
    }
    const apps = await this.apps()
    if (apps.some(a => a.status === 'open' && a.from.tg?.id === tg.id && a.data.address === fields.address)) {
      throw new ServerError('Этот адрес уже на проверке. Откройте «Мои заявки».', 409)
    }
    if (apps.filter((a) => a.status === 'open' && a.from.tg?.id === tg.id).length >= APPS_PER_TG) {
      throw new ServerError('У вас уже есть заявки на рассмотрении — дождитесь ответа', 429)
    }
    if ((await this.all()).some((s) => s.address === fields.address)) throw new ServerError('Сервер с таким адресом уже есть в списке', 409)
    const app: ServerApp = { id: newId(), kind: 'new', data: fields, from: { tg }, at: this.now(), status: 'open' }
    if (photo) app.photo = photo
    await this.saveApps([app, ...apps])
    return app
  }

  /** Партнёр просит сменить адрес — до проверки адрес прежний */
  async applyAddress(nick: string, address: unknown): Promise<ServerApp> {
    const s = await this.ofPartner(nick)
    if (!s) throw new ServerError('Ваш сервер не найден — обратитесь к админу серверов', 404)
    const a = cleanAddress(address)
    if (a === s.address) throw new ServerError('Это и так адрес вашего сервера')
    const apps = (await this.apps()).filter((x) => !(x.status === 'open' && x.kind === 'address' && x.serverId === s.id))
    const app: ServerApp = { id: newId(), kind: 'address', serverId: s.id, data: { address: a }, from: { nick }, at: this.now(), status: 'open' }
    await this.saveApps([app, ...apps])
    return app
  }

  async app(id: string): Promise<ServerApp> {
    const a = (await this.apps()).find((x) => x.id === id)
    if (!a) throw new ServerError('Заявка не найдена', 404)
    return a
  }

  /** Одобрить: новый сервер появляется в списке (с правками админа), адрес — меняется */
  async approve(id: string, by: string, patch: Record<string, unknown> = {}, image = false): Promise<{ app: ServerApp; server: PartnerServer }> {
    const apps = await this.apps()
    const app = apps.find((x) => x.id === id)
    if (!app) throw new ServerError('Заявка не найдена', 404)
    if (app.status !== 'open') throw new ServerError('Заявка уже разобрана', 409)
    const list = await this.all()
    let server: PartnerServer
    if (app.kind === 'new') {
      if (list.length >= MAX_SERVERS) throw new ServerError(`В списке уже ${MAX_SERVERS} серверов`, 409)
      const f = { ...(app.data as ServerFields), ...cleanPatch(patch, true) }
      if (list.some((s) => s.address === f.address)) throw new ServerError('Сервер с таким адресом уже есть в списке', 409)
      const now = this.now()
      server = { id: app.id, ...f, news: '', image, hidden: false, partner: null, created: now, updated: now, status: emptyStatus(), plays: {} }
      list.push(server)
    } else {
      const i = list.findIndex((s) => s.id === app.serverId)
      if (i < 0) throw new ServerError('Сервер уже удалён', 404)
      const address = String(app.data.address)
      if (list.some((s) => s.address === address && s.id !== app.serverId)) throw new ServerError('Сервер с таким адресом уже есть в списке', 409)
      // Новый адрес — проверка с нуля
      server = list[i] = { ...list[i], address, updated: this.now(), status: emptyStatus() }
    }
    Object.assign(app, { status: 'approved', closedBy: by, closedAt: this.now() })
    await this.saveAll(list)
    await this.saveApps(apps)
    return { app, server }
  }

  async reject(id: string, by: string, note: unknown): Promise<ServerApp> {
    const apps = await this.apps()
    const app = apps.find((x) => x.id === id)
    if (!app) throw new ServerError('Заявка не найдена', 404)
    if (app.status !== 'open') throw new ServerError('Заявка уже разобрана', 409)
    const why = trim(note, 300)
    if (why.length < 3) throw new ServerError('Напишите причину — её получит автор заявки')
    Object.assign(app, { status: 'rejected', note: why, closedBy: by, closedAt: this.now() })
    await this.saveApps(apps)
    return app
  }

  private async update(id: string, fn: (s: PartnerServer) => void): Promise<PartnerServer> {
    const list = await this.all()
    const s = list.find((x) => x.id === id)
    if (!s) throw new ServerError('Сервер не найден', 404)
    fn(s)
    s.updated = this.now()
    await this.saveAll(list)
    return s
  }

  /** Правка админом серверов: всё, включая адрес */
  async save(id: string, body: Record<string, unknown>) {
    const p = cleanPatch(body, true)
    if (p.address) {
      const list = await this.all()
      if (list.some((s) => s.address === p.address && s.id !== id)) throw new ServerError('Сервер с таким адресом уже есть в списке', 409)
    }
    return this.update(id, (s) => {
      if (p.address && p.address !== s.address) s.status = emptyStatus()
      Object.assign(s, p)
    })
  }

  /** Правка партнёром: без адреса */
  async savePartner(nick: string, body: Record<string, unknown>) {
    const s = await this.ofPartner(nick)
    if (!s) throw new ServerError('Ваш сервер не найден — обратитесь к админу серверов', 404)
    const p = cleanPatch(body, false)
    return this.update(s.id, (x) => Object.assign(x, p))
  }

  setHidden = (id: string, hidden: boolean) => this.update(id, (s) => (s.hidden = hidden))
  setImage = (id: string, image: boolean) => this.update(id, (s) => (s.image = image))

  /** Привязать партнёра (один ник — один сервер); null — отвязать */
  async setPartner(id: string, nick: string | null) {
    const n = nick ? nick.toLowerCase() : null
    const list = await this.all()
    const s = list.find((x) => x.id === id)
    if (!s) throw new ServerError('Сервер не найден', 404)
    for (const x of list) if (n && x.partner === n) x.partner = null
    s.partner = n
    await this.saveAll(list)
    return s
  }

  async remove(id: string) {
    const list = await this.all()
    if (!list.some((s) => s.id === id)) throw new ServerError('Сервер не найден', 404)
    await this.saveAll(list.filter((s) => s.id !== id))
  }

  /** Нажали «Играть» */
  async play(id: string) {
    const list = await this.all()
    const s = list.find((x) => x.id === id && !x.hidden)
    if (!s) return
    const day = mskDay(this.now())
    s.plays[day] = (s.plays[day] ?? 0) + 1
    const keep = new Set([...Array(14)].map((_, i) => mskDay(this.now() - i * 86_400_000)))
    for (const d of Object.keys(s.plays)) if (!keep.has(d)) delete s.plays[d]
    await this.saveAll(list)
  }

  /** Нажатий «Играть» за сегодня и за 7 дней */
  playStats(s: PartnerServer) {
    const days = [...Array(7)].map((_, i) => mskDay(this.now() - i * 86_400_000))
    return { day: s.plays[days[0]] ?? 0, week: days.reduce((n, d) => n + (s.plays[d] ?? 0), 0) }
  }

  /** Записать результаты проверки; вернуть, о чём сообщить (скрыт / вернулся) */
  async applyChecks(results: Record<string, PingResult | null>): Promise<StatusEvent[]> {
    const now = this.now()
    const list = await this.all()
    const events: StatusEvent[] = []
    for (const s of list) {
      if (!(s.id in results)) continue
      const r = results[s.id]
      const st = s.status
      st.checked = now
      if (r) {
        if (st.autoHidden) events.push({ id: s.id, name: s.name, kind: 'back' })
        Object.assign(st, { online: true, players: r.players, max: r.max, version: r.version, okAt: now, downSince: null, autoHidden: false })
      } else {
        st.online = false
        st.downSince ??= now
        if (!st.autoHidden && now - st.downSince >= HIDE_AFTER_MS) {
          st.autoHidden = true
          events.push({ id: s.id, name: s.name, kind: 'hidden' })
        }
      }
    }
    await this.saveAll(list)
    return events
  }
}

// ── Проверка сервера: Server List Ping (протокол Minecraft) ─────────────────

export interface PingResult {
  players: number | null
  max: number | null
  version: string | null
}

/** Сокет как у cloudflare:sockets connect() — подменяется в тестах */
export interface SocketLike {
  readable: ReadableStream<Uint8Array>
  writable: WritableStream<Uint8Array>
  close(): Promise<void>
}
export type Connect = (address: { hostname: string; port: number }) => SocketLike

function varint(n: number): number[] {
  const out: number[] = []
  do {
    let b = n & 0x7f
    n >>>= 7
    if (n) b |= 0x80
    out.push(b)
  } while (n)
  return out
}

const packet = (id: number, body: number[]) => {
  const data = [...varint(id), ...body]
  return [...varint(data.length), ...data]
}

/** Пакеты рукопожатия и запроса статуса */
export function statusRequest(host: string, port: number): Uint8Array {
  const h = [...new TextEncoder().encode(host)]
  const handshake = packet(0x00, [...varint(-1 >>> 0), // протокол −1: «просто покажи статус»
    ...varint(h.length), ...h, (port >> 8) & 0xff, port & 0xff, ...varint(1)])
  return new Uint8Array([...handshake, ...packet(0x00, [])])
}

/** Прочитать VarInt из буфера; null — данных пока мало */
export function readVarint(buf: Uint8Array, at: number): [number, number] | null {
  let n = 0
  let shift = 0
  for (let i = at; i < buf.length && i < at + 5; i++) {
    n |= (buf[i] & 0x7f) << shift
    if (!(buf[i] & 0x80)) return [n >>> 0, i + 1]
    shift += 7
  }
  return null
}

/** Разобрать ответ статуса: длина, id 0, строка JSON */
export function parseStatus(buf: Uint8Array): PingResult | 'more' | null {
  const len = readVarint(buf, 0)
  if (!len) return 'more'
  const [size, body] = len
  if (size > 64 * 1024) return null
  if (buf.length < body + size) return 'more'
  const id = readVarint(buf, body)
  if (!id || id[0] !== 0) return null
  const sl = readVarint(buf, id[1])
  if (!sl) return null
  try {
    const j = JSON.parse(new TextDecoder().decode(buf.slice(sl[1], sl[1] + sl[0]))) as { players?: { online?: number; max?: number }; version?: { name?: string } }
    return {
      players: typeof j.players?.online === 'number' ? j.players.online : null,
      max: typeof j.players?.max === 'number' ? j.players.max : null,
      version: typeof j.version?.name === 'string' ? j.version.name.slice(0, 40) : null,
    }
  } catch {
    return null
  }
}

/** Опросить сервер; null — не ответил за timeoutMs или ответил не так */
export async function pingMinecraft(connect: Connect, address: string, timeoutMs = 5000): Promise<PingResult | null> {
  const [hostname, p] = address.split(':')
  const port = Number(p ?? 25565)
  let socket: SocketLike | null = null
  const work = (async () => {
    socket = connect({ hostname, port })
    const writer = socket.writable.getWriter()
    await writer.write(statusRequest(hostname, port))
    writer.releaseLock()
    const reader = socket.readable.getReader()
    let buf = new Uint8Array(0)
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return null
      const next = new Uint8Array(buf.length + value.length)
      next.set(buf)
      next.set(value, buf.length)
      buf = next
      const r = parseStatus(buf)
      if (r !== 'more') return r
      if (buf.length > 70 * 1024) return null
    }
  })()
  const timer = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
  try {
    return await Promise.race([work.catch(() => null), timer])
  } finally {
    try {
      await (socket as SocketLike | null)?.close()
    } catch {
      // сокет уже закрыт
    }
  }
}
