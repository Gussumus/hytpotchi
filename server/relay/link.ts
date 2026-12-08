/**
 * Обратная связь сайта с сервером Hytpotchi: с VPS в России нет выхода за границу (до Cloudflare не
 * доходит даже TCP), а вот Cloudflare до VPS достаёт. Поэтому соединение открывает сервер:
 *
 *   Cloudflare (Durable Object SiteLink, server/skins/src/sitelink.ts)
 *        └─ wss://<сайт>/hyt-link  → nginx (TLS) → релей: GET /link (WebSocket, Bearer RELAY_KEY)
 *   api.php на сайте → POST http://127.0.0.1:<порт>/fwd → по этому WebSocket на сервер и обратно.
 *
 * Сервер держит связь, только пока на сайте есть посетители: раз в минуту он спрашивает
 * GET /link/status — «был ли кто-то», и если был, подключается. Первый запрос после тишины ждёт
 * связи до WAIT_LINK_MS.
 *
 * Сообщения (JSON-текст):
 *   релей → сервер  {t:'req', id, method, path, headers, body, ip}   body — base64 или null
 *   сервер → релей  {t:'res', id, status, headers, body}
 *   релей → сервер  {t:'pull', id, path} — запрос публичной косметики к Worker
 *   сервер → релей  {t:'pull-res', id, status, headers, body}
 *   сервер → релей  {t:'ping'}  ←  {t:'pong'}
 */

export interface LinkSocket {
  send(data: string): unknown
  close(code?: number, reason?: string): void
}

export interface FwdRequest {
  method: string
  path: string
  headers: Record<string, string>
  /** base64 */
  body: string | null
  ip: string
}

export interface FwdResponse {
  status: number
  headers: Record<string, string>
  body: string | null
}

/** Сколько считать сайт «живым» после последнего запроса — столько сервер держит связь */
export const ACTIVE_MS = 10 * 60_000
/** Сколько запрос ждёт, пока сервер подключится (он узнаёт о посетителях раз в минуту) */
export const WAIT_LINK_MS = 20_000
/** Сколько ждать ответа сервера по связи */
export const ANSWER_MS = 22_000
/** SiteLink просыпается ежеминутным кроном после запроса на VPS */
export const COSMETIC_WAIT_LINK_MS = 65_000
export const COSMETIC_ANSWER_MS = 35_000

const PATH_RE = /^\/[\x21-\x7e]{0,1000}$/

/** Только открытые данные косметики разрешено проксировать игрокам через VPS */
export function cosmeticPathAllowed(path: string): boolean {
  if (!PATH_RE.test(path)) return false
  let url: URL
  try {
    url = new URL(path, 'https://cosmetics.invalid')
  } catch {
    return false
  }
  if (url.origin !== 'https://cosmetics.invalid' || url.hash) return false
  if (url.pathname === '/api/cosmetics/catalog') {
    const keys = [...url.searchParams.keys()]
    return keys.length === 1 && keys[0] === 'retired' && url.searchParams.get('retired') === '1'
  }
  if (/^\/api\/cosmetics\/[A-Za-z0-9_]{3,16}$/.test(url.pathname)) return url.search === ''
  if (/^\/cosmetics\/[a-z_]{1,32}\/[a-z0-9_-]{1,64}\.json$/.test(url.pathname)) return url.search === ''
  if (/^\/cosmetics\/[a-z_]{1,32}\/tex\d{1,3}\.png$/.test(url.pathname)) return url.search === ''
  return false
}

export class LinkError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Pending = { resolve(r: FwdResponse): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }

export class LinkHub {
  private links: LinkSocket[] = []
  private pending = new Map<number, Pending>()
  private waiters: (() => void)[] = []
  private nextId = 1
  /** Последний запрос сайта (или 0) — по нему сервер решает, держать ли связь */
  lastActivity = 0

  private readonly key: string
  private readonly now: () => number

  constructor(key: string, now: () => number = Date.now) {
    this.key = key
    this.now = now
  }

  /** Ключ сервера — тот же RELAY_KEY (сравнение без утечки времени) */
  allowed(auth: string | null): boolean {
    const key = this.key.trim()
    const got = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (key.length < 32 || got.length !== key.length) return false
    let diff = 0
    for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ got.charCodeAt(i)
    return diff === 0
  }

  status() {
    const now = this.now()
    return {
      active: this.lastActivity > 0 && now - this.lastActivity < ACTIVE_MS,
      idleSec: this.lastActivity ? Math.round((now - this.lastActivity) / 1000) : null,
      linked: this.links.length,
      pending: this.pending.size,
    }
  }

  get linked() {
    return this.links.length > 0
  }

  attach(ws: LinkSocket) {
    this.links.push(ws)
    for (const w of this.waiters.splice(0)) w()
  }

  closed(ws: LinkSocket) {
    this.links = this.links.filter((l) => l !== ws)
  }

  message(ws: LinkSocket, raw: string | Uint8Array) {
    let msg: { t?: string; id?: number } & Partial<FwdResponse>
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw))
    } catch {
      return
    }
    if (msg.t === 'ping') {
      ws.send(JSON.stringify({ t: 'pong' }))
      return
    }
    if ((msg.t !== 'res' && msg.t !== 'pull-res') || typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(msg.headers ?? {})) if (typeof v === 'string') headers[k.toLowerCase()] = v
    p.resolve({ status: Number(msg.status) || 502, headers, body: typeof msg.body === 'string' ? msg.body : null })
  }

  /** Подождать, пока сервер подключится (или до ms) */
  private waitLink(ms: number): Promise<boolean> {
    if (this.linked) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        resolve(this.linked)
      }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done)
        resolve(this.linked)
      }, ms)
      this.waiters.push(done)
    })
  }

  /** Запрос сайта на сервер по связи */
  async forward(req: FwdRequest, waitMs = WAIT_LINK_MS, answerMs = ANSWER_MS): Promise<FwdResponse> {
    if (!PATH_RE.test(req.path)) throw new LinkError(400, 'Нет такого адреса')
    this.lastActivity = this.now()
    if (!(await this.waitLink(waitMs))) throw new LinkError(503, 'Сервер Hytpotchi подключается — попробуйте через минуту')
    // Самая свежая связь: старая могла оборваться без close
    const ws = this.links[this.links.length - 1]
    const id = this.nextId++
    return new Promise<FwdResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new LinkError(504, 'Сервер Hytpotchi не ответил'))
      }, answerMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        ws.send(JSON.stringify({ t: 'req', id, ...req }))
      } catch {
        this.pending.delete(id)
        clearTimeout(timer)
        this.closed(ws)
        reject(new LinkError(502, 'Связь с сервером Hytpotchi оборвалась'))
      }
    })
  }

  /** Запрос лаунчера → Worker по уже открытому SiteLink, только публичные GET-данные косметики */
  async fetchCosmetic(path: string, waitMs = COSMETIC_WAIT_LINK_MS, answerMs = COSMETIC_ANSWER_MS): Promise<FwdResponse> {
    if (!cosmeticPathAllowed(path)) throw new LinkError(400, 'Нет такого файла косметики')
    this.lastActivity = this.now()
    if (!(await this.waitLink(waitMs))) throw new LinkError(503, 'Сервер Hytpotchi подключается — попробуйте ещё раз')
    const ws = this.links[this.links.length - 1]
    const id = this.nextId++
    return new Promise<FwdResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new LinkError(504, 'Файл косметики не получен'))
      }, answerMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        ws.send(JSON.stringify({ t: 'pull', id, path }))
      } catch {
        this.pending.delete(id)
        clearTimeout(timer)
        this.closed(ws)
        reject(new LinkError(502, 'Связь с сервером Hytpotchi оборвалась'))
      }
    })
  }
}

/**
 * Лаунчер и мод без VPN: https://<сайт>/hyt-api/<путь сервера> → nginx (TLS) → релей → SiteLink → сервер.
 * Токен аккаунта идёт только по https (nginx), поэтому сюда пускаем лишь запросы от nginx.
 */
export const API_PREFIX = '/hyt-api'
/** Первый запрос после тишины ждёт, пока сервер подключится (крон раз в минуту) */
export const API_WAIT_LINK_MS = 65_000
/** Долгие запросы лаунчера (ожидание друга при входе в мир) — до 60 с */
export const API_ANSWER_MS = 60_000
/** Тело запроса лаунчера (загрузка скина, модели, темы) */
export const API_MAX_BODY = 6 * 1024 * 1024

/** Пути сервера, которые лаунчер и мод могут звать через VPS: всё, кроме вебхуков и служебного */
export function apiPathAllowed(path: string): boolean {
  if (!PATH_RE.test(path)) return false
  let url: URL
  try {
    url = new URL(path, 'https://api.invalid')
  } catch {
    return false
  }
  if (url.origin !== 'https://api.invalid' || url.hash) return false
  const p = url.pathname
  if (p.includes('..') || p.includes('//')) return false
  // Вебхуки LAVA и Telegram, сигнал сторожа — только с серверов этих служб
  if (p.startsWith('/api/shop/lava') || p.startsWith('/api/telegram/') || p.startsWith('/api/tg/') || p.startsWith('/api/monitor/')) return false
  // Туннель игры — WebSocket к самому релею, не сюда
  if (p.startsWith('/api/tunnel/')) return false
  return p.startsWith('/api/') || p.startsWith('/cosmetics/') || p === '/yggdrasil' || p.startsWith('/yggdrasil/')
    || /^\/textures\/[0-9a-f]{8,128}$/.test(p) || p === '/shop/return'
}

/** Запрос лаунчера (пришёл через nginx) → запрос по связи. ip — адрес игрока от nginx (X-Real-IP) */
export async function parseApi(req: Request): Promise<FwdRequest> {
  const url = new URL(req.url)
  if (!url.pathname.startsWith(API_PREFIX + '/')) throw new LinkError(404, 'Нет такого адреса')
  const path = url.pathname.slice(API_PREFIX.length) + url.search
  if (!apiPathAllowed(path)) throw new LinkError(404, 'Нет такого адреса')
  const method = req.method === 'HEAD' ? 'GET' : req.method
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) throw new LinkError(405, 'Метод не поддерживается')
  const headers: Record<string, string> = { 'x-hyt-api': '1' }
  // user-agent: мод получает каталог с черновиками модельеров (сервер узнаёт его по User-Agent)
  for (const name of ['content-type', 'authorization', 'user-agent']) {
    const v = req.headers.get(name)
    if (v && v.length < 400) headers[name] = v
  }
  let body: string | null = null
  if (method !== 'GET') {
    const len = Number(req.headers.get('content-length') ?? 0)
    if (len > API_MAX_BODY) throw new LinkError(413, 'Слишком большой запрос')
    const buf = new Uint8Array(await req.arrayBuffer())
    if (buf.byteLength > API_MAX_BODY) throw new LinkError(413, 'Слишком большой запрос')
    if (buf.byteLength) {
      let s = ''
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000))
      body = btoa(s)
    }
  }
  const real = req.headers.get('x-real-ip') ?? ''
  const ip = /^[0-9a-fA-F:.]{2,45}$/.test(real) ? real : ''
  return { method, path, headers, body, ip }
}

/** Разбор тела POST /fwd от api.php */
export function parseFwd(raw: unknown): FwdRequest {
  const b = (raw ?? {}) as Record<string, unknown>
  const method = String(b.method ?? '')
  if (!['GET', 'POST', 'PUT'].includes(method)) throw new LinkError(405, 'Метод не поддерживается')
  const path = String(b.path ?? '')
  const headers: Record<string, string> = {}
  const h = (b.headers ?? {}) as Record<string, unknown>
  for (const name of ['content-type', 'authorization']) {
    const v = h[name]
    if (typeof v === 'string' && v.length < 400) headers[name] = v
  }
  const body = typeof b.body === 'string' && b.body ? b.body : null
  if (body && body.length > 90_000) throw new LinkError(413, 'Слишком большой запрос')
  const ip = typeof b.ip === 'string' && /^[0-9a-fA-F:.]{2,45}$/.test(b.ip) ? b.ip : ''
  // Пометку «запрос лаунчера» (x-hyt-api) ставит только parseApi
  return { method, path, headers, body, ip }
}

/**
 * Кэш ответов моду: что надето у игрока и каталог (GET /api/cosmetics/…). Мод в игре спрашивает
 * каждого видимого игрока раз в 1–3 минуты — на людном сервере это сотни запросов в час с одного
 * игрока, и бесплатный тариф Cloudflare (100 000 запросов в сутки) кончился бы. Одинаковые вопросы
 * разных игроков за минуту — один запрос к серверу, одновременные — тоже один.
 * Только мод (его User-Agent) и только без токена: лаунчер после покупки должен видеть свежее.
 */
export const MOD_CACHE_MS = 60_000
const MOD_CACHE_MAX = 5000
const MOD_UA = 'HytpotchiCosmetics/'
const MOD_PATH_RE = /^\/api\/cosmetics\/[^/?#]{1,64}$/
/** Ответы, которые не зависят от времени запроса: есть косметика, нет такого ника, неверный ник */
const MOD_CACHE_STATUS = new Set([200, 400, 404])

/** Ключ кэша для запроса мода; null — этот запрос не кэшируем */
export function modCacheKey(req: FwdRequest, userAgent: string | null): string | null {
  if (req.method !== 'GET' || req.headers.authorization || !userAgent?.startsWith(MOD_UA)) return null
  return MOD_PATH_RE.test(req.path) ? req.path.toLowerCase() : null
}

export class ModCache {
  private readonly saved = new Map<string, { at: number; res: FwdResponse }>()
  private readonly loading = new Map<string, Promise<FwdResponse>>()

  private readonly ttl: number
  private readonly max: number

  constructor(ttl = MOD_CACHE_MS, max = MOD_CACHE_MAX) {
    this.ttl = ttl
    this.max = max
  }

  get size() {
    return this.saved.size
  }

  async fetch(key: string, load: () => Promise<FwdResponse>, now = Date.now): Promise<FwdResponse> {
    const hit = this.saved.get(key)
    if (hit && now() - hit.at < this.ttl) return hit.res
    const running = this.loading.get(key)
    if (running) return running
    const p = load()
      .then((res) => {
        if (MOD_CACHE_STATUS.has(res.status)) this.put(key, res, now())
        return res
      })
      .finally(() => this.loading.delete(key))
    this.loading.set(key, p)
    return p
  }

  private put(key: string, res: FwdResponse, at: number) {
    this.saved.delete(key)
    this.saved.set(key, { at, res })
    // Самые старые — первыми в Map: убираем их, пока не влезем в предел
    for (const old of this.saved.keys()) {
      if (this.saved.size <= this.max) break
      this.saved.delete(old)
    }
  }
}
