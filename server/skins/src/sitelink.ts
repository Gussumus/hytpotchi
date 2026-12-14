/**
 * Обратная связь с сайтом на VPS (протокол и сторона VPS — server/relay/link.ts).
 *
 * С VPS в России нет выхода за границу, и запасной путь сайта (api.php) до этого сервера не достаёт.
 * Зато отсюда до VPS достать можно, поэтому соединение открываем мы: Durable Object SiteLink держит
 * WebSocket wss://<сайт>/hyt-link, а api.php шлёт запросы игроков по нему. Каждый запрос
 * обрабатывает обычный обработчик сервера — как если бы браузер пришёл напрямую.
 *
 * Связь держим не круглые сутки, а пока на сайте есть посетители: крон раз в минуту спрашивает у VPS
 * GET /hyt-link/status и, если кто-то был за последние 10 минут, будит SiteLink. Без запросов
 * SiteLink через IDLE_MS закрывает связь и засыпает — Durable Object не тратит время зря.
 *
 * Адрес — секрет SITE_LINK_URL (https://<сайт>/hyt-link), ключ — RELAY_KEY (тот же, что у релея).
 */

export interface SiteLinkEnv {
  SITE_LINK_URL?: string
  RELAY_KEY?: string
  /** Версия выложенного кода (wrangler.toml, [version_metadata]) */
  CF_VERSION_METADATA?: { id?: string }
  SITE_LINK?: {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(input: string | Request, init?: RequestInit): Promise<Response> }
  }
}

/** Адрес сервера для обработчика: от него считаются ссылки в счетах LAVA (вебхук, возврат) */
export const PUBLIC_ORIGIN = 'https://hytpotchi-skins.akiom31.workers.dev'
/** Без запросов сайта столько держим связь, потом закрываем */
export const IDLE_MS = 10 * 60_000
/** Как часто проверять связь (ping) */
const TICK_MS = 30_000
/** Ответ VPS на ping не пришёл за столько — связь считаем мёртвой */
const DEAD_MS = 75_000
/** Ответы больше этого VPS не примет (WebSocket) — отвечаем ошибкой */
const MAX_BODY = 4 * 1024 * 1024

const DEFAULT_URL = 'https://hytpotchi.hugitorch.ru/hyt-link'

export function siteLinkUrl(env: SiteLinkEnv): string | null {
  const url = (env.SITE_LINK_URL?.trim() || DEFAULT_URL).replace(/\/+$/, '')
  if (!/^https:\/\/[^\s/]+\/[\w-]+$/.test(url)) return null
  if (!env.RELAY_KEY || env.RELAY_KEY.trim().length < 32) return null
  return url
}

/**
 * Адрес этого сервера для игроков без VPN: https://<сайт>/hyt-api — nginx → релей → SiteLink
 * (server/relay/link.ts, parseApi). Лаунчер и мод переходят на него сами, когда Cloudflare закрыт.
 */
export function siteApiBase(env: SiteLinkEnv): string {
  const raw = env.SITE_LINK_URL?.trim() || DEFAULT_URL
  try {
    return new URL(raw).origin + '/hyt-api'
  } catch {
    return new URL(DEFAULT_URL).origin + '/hyt-api'
  }
}

/**
 * Начало ссылок в ответе (скины, страница после оплаты). Запрос пришёл через VPS — значит,
 * у игрока Cloudflare закрыт, и ссылки на workers.dev у него не откроются: даём ссылки через сайт.
 * Подделать x-hyt-via можно, но так получишь только ссылки на наш же сайт.
 */
export function publicBase(request: Request, env: SiteLinkEnv): string {
  if (request.headers.get('x-hyt-via') === 'site-link') return siteApiBase(env)
  return new URL(request.url).origin
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0))

type ReqMsg = {
  t: 'req'
  id: number
  method: string
  path: string
  headers?: Record<string, string>
  body?: string | null
  ip?: string
}

/** Запрос сайта → Request для обработчика сервера */
export function toRequest(m: ReqMsg): Request {
  const headers = new Headers()
  // user-agent — от лаунчера и мода (relay: /hyt-api): мод получает каталог с черновиками модельеров
  for (const name of ['content-type', 'authorization', 'user-agent']) {
    const v = m.headers?.[name]
    if (typeof v === 'string' && v.length < 400) headers.set(name, v)
  }
  // Адрес игрока (передал api.php) — для ограничения попыток входа и частоты запросов
  if (m.ip) headers.set('cf-connecting-ip', m.ip)
  headers.set('x-hyt-via', 'site-link')
  const hasBody = m.method !== 'GET' && m.method !== 'HEAD'
  return new Request(PUBLIC_ORIGIN + m.path, {
    method: m.method,
    headers,
    body: hasBody && m.body ? fromBase64(m.body) : hasBody ? '' : undefined,
  })
}

/** Ответ обработчика → сообщение для VPS */
export async function toMessage(id: number, res: Response, type: 'res' | 'pull-res' = 'res'): Promise<string> {
  const buf = await res.arrayBuffer()
  if (buf.byteLength > MAX_BODY) {
    return JSON.stringify({
      t: type,
      id,
      status: 502,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: toBase64(new TextEncoder().encode(JSON.stringify({ error: 'Слишком большой ответ' })).buffer as ArrayBuffer),
    })
  }
  const headers: Record<string, string> = {}
  for (const name of ['content-type', 'cache-control']) {
    const v = res.headers.get(name)
    if (v) headers[name] = v
  }
  return JSON.stringify({ t: type, id, status: res.status, headers, body: buf.byteLength ? toBase64(buf) : null })
}

type State = {
  storage: {
    setAlarm(at: number): Promise<void>
    deleteAlarm(): Promise<void>
  }
  waitUntil?(p: Promise<unknown>): void
}

/**
 * Durable Object связи. Обработчик запросов (handle) задаёт index.ts — там весь сервер.
 *   POST /start — подключиться (или проверить связь) и держать её IDLE_MS
 *   GET  /      — состояние
 */
export abstract class SiteLinkCore {
  private ws: WebSocket | null = null
  private connecting: Promise<void> | null = null
  private lastSeen = 0
  private lastReq = 0
  private served = 0
  private lastError = ''

  protected readonly state: State
  protected readonly env: SiteLinkEnv

  constructor(state: State, env: SiteLinkEnv) {
    this.state = state
    this.env = env
  }

  protected abstract handle(request: Request): Promise<Response>

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    if (path === '/start') {
      this.lastReq = Math.max(this.lastReq, Date.now())
      await this.ensure()
      await this.state.storage.setAlarm(Date.now() + TICK_MS)
    }
    return Response.json(this.info())
  }

  async alarm(): Promise<void> {
    if (Date.now() - this.lastReq > IDLE_MS) {
      this.drop('простой')
      return
    }
    await this.ensure()
    await this.state.storage.setAlarm(Date.now() + TICK_MS)
  }

  private info() {
    return {
      linked: !!this.ws,
      idleSec: this.lastReq ? Math.round((Date.now() - this.lastReq) / 1000) : null,
      served: this.served,
      error: this.lastError || null,
    }
  }

  private drop(reason: string) {
    const ws = this.ws
    this.ws = null
    try {
      ws?.close(1000, reason)
    } catch {
      /* уже закрыт */
    }
  }

  /** Связь есть и отвечает — ping; нет или молчит — подключиться заново */
  private async ensure() {
    if (this.ws && Date.now() - this.lastSeen < DEAD_MS) {
      try {
        this.ws.send(JSON.stringify({ t: 'ping' }))
        return
      } catch {
        /* оборвалась — подключаемся ниже */
      }
    }
    this.drop('переподключение')
    this.connecting ??= this.connect().finally(() => (this.connecting = null))
    await this.connecting
  }

  private async connect() {
    const url = siteLinkUrl(this.env)
    if (!url) {
      this.lastError = 'не настроено (SITE_LINK_URL, RELAY_KEY)'
      return
    }
    try {
      const res = await fetch(url, { headers: { upgrade: 'websocket', authorization: `Bearer ${this.env.RELAY_KEY!.trim()}` } })
      const ws = (res as Response & { webSocket?: WebSocket | null }).webSocket
      if (!ws) {
        this.lastError = `VPS ответил ${res.status}`
        return
      }
      ;(ws as WebSocket & { accept(): void }).accept()
      this.ws = ws
      this.lastSeen = Date.now()
      this.lastError = ''
      ws.addEventListener('message', (ev: MessageEvent) => {
        this.lastSeen = Date.now()
        const p = this.onMessage(ws, ev.data)
        this.state.waitUntil?.(p)
      })
      const gone = () => {
        if (this.ws === ws) this.ws = null
      }
      ws.addEventListener('close', gone)
      ws.addEventListener('error', gone)
    } catch (e) {
      this.lastError = String(e)
    }
  }

  private async onMessage(ws: WebSocket, data: unknown) {
    let m: { t?: string; id?: number; path?: string } & Partial<Omit<ReqMsg,'t'>>
    try {
      m = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer))
    } catch {
      return
    }
    if (typeof m.id !== 'number' || typeof m.path !== 'string') return
    const pull = m.t === 'pull'
    if (!pull && (m.t !== 'req' || typeof m.method !== 'string')) return
    this.lastReq = Date.now()
    this.served++
    let out: string
    try {
      if (pull) {
        const path = m.path
        const allowed = /^\/api\/cosmetics\/catalog\?retired=1$/.test(path)
          || /^\/api\/cosmetics\/[A-Za-z0-9_]{3,16}$/.test(path)
          || /^\/cosmetics\/[a-z_]{1,32}\/[a-z0-9_-]{1,64}\.json$/.test(path)
          || /^\/cosmetics\/[a-z_]{1,32}\/tex\d{1,3}\.png$/.test(path)
        if (!allowed) {
          out = await toMessage(m.id, Response.json({ error: 'Нет такого файла косметики' }, { status: 400 }), 'pull-res')
        } else {
          const req = new Request(PUBLIC_ORIGIN + path, { headers: { 'x-hyt-via': 'site-link' } })
          out = await toMessage(m.id, await this.handle(req), 'pull-res')
        }
      } else {
        out = await toMessage(m.id, await this.handle(toRequest(m as ReqMsg)))
      }
    } catch (e) {
      console.error('Связь с сайтом: запрос', m.path, e)
      out = await toMessage(m.id, Response.json({ error: 'Ошибка сервера' }, { status: 500 }), pull ? 'pull-res' : 'res')
    }
    try {
      ws.send(out)
    } catch {
      /* связь оборвалась — api.php получит «не ответил» */
    }
  }
}

/**
 * Имя объекта связи — свое у каждой выложенной версии. Объект с открытой связью Cloudflare при выкладке
 * не перезапускает, а крон будит его каждую минуту: со старым именем запросы с VPS так и шли бы в старый
 * код. Новая версия подключается новым объектом, релей отдаёт запросы самой свежей связи, а старый
 * объект без запросов сам закрывает связь через IDLE_MS.
 */
export const siteLinkName = (env: SiteLinkEnv) => `site:${env.CF_VERSION_METADATA?.id || 'local'}`

/**
 * Крон раз в минуту: были ли посетители на сайте (спрашиваем VPS) — если да, будим SiteLink.
 * Возвращает true, если VPS ответил: для сторожа (monitor.ts) это тоже «VPS на связи».
 */
export async function siteLinkTick(env: SiteLinkEnv): Promise<{ vps: boolean; active: boolean; relay: boolean }> {
  const url = siteLinkUrl(env)
  if (!url || !env.SITE_LINK) return { vps: false, active: false, relay: false }
  let st: { active?: boolean; linked?: number } | null = null
  try {
    const r = await fetch(`${url}/status`, {
      headers: { authorization: `Bearer ${env.RELAY_KEY!.trim()}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (r.ok) st = await r.json()
  } catch {
    st = null
  }
  if (!st) return { vps: false, active: false, relay: false }
  if (st.active) {
    const stub = env.SITE_LINK.get(env.SITE_LINK.idFromName(siteLinkName(env)))
    await stub.fetch('https://site-link/start', { method: 'POST' }).catch((e) => console.error('Связь с сайтом', e))
  }
  return { vps: true, active: !!st.active, relay: true }
}
