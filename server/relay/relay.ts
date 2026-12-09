/**
 * Релей Hytpotchi для игры с друзьями без VPN — запускается на VPS в России (Bun, без зависимостей).
 *
 *   RELAY_KEY=<тот же ключ, что у воркера> PORT=8443 bun run server/relay/relay.ts
 *
 * Необязательно: TLS_CERT и TLS_KEY — пути к сертификату и ключу (тогда wss://).
 * Подробная инструкция — server/relay/README.md.
 */

import { RelayHub, TunnelError, type Accepted } from './core.ts'
import { MojangCheck } from './mojang.ts'
import { ANSWER_MS, API_ANSWER_MS, API_PREFIX, API_WAIT_LINK_MS, LinkError, LinkHub, ModCache, modCacheKey, parseApi, parseFwd, type FwdResponse, type LinkSocket } from './link.ts'

declare const Bun: {
  serve<T>(options: Record<string, unknown>): { port: number; upgrade(req: Request, opts: { data: T }): boolean }
  file(path: string): unknown
  env: Record<string, string | undefined>
}

/** Соединение туннеля игры или обратная связь сайта с сервером (link.ts) */
type WsData = Accepted | { link: true }
type Ws = {
  data: WsData
  send(data: string | ArrayBuffer | Uint8Array): number
  close(code?: number, reason?: string): void
}

const env = Bun.env
const key = env.RELAY_KEY ?? ''
const hub = new RelayHub(key)
setInterval(() => hub.sweep(), 60_000)
const mojang = new MojangCheck(key)
const link = new LinkHub(key)
/** Мод спрашивает, что надето у игроков, — повторы за минуту отвечаем сами (link.ts) */
const modCache = new ModCache()
const isLink = (d: WsData): d is { link: true } => 'link' in d
/** Запрос с этой же машины: api.php напрямую или nginx (тот ставит X-Hyt-Nginx) */
const loopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
const viaNginx = (req: Request) => req.headers.get('x-hyt-nginx') === '1'
const fromBase64 = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0))
/** Ответ сервера по связи → ответ клиенту (только безопасные заголовки) */
const linkResponse = (r: FwdResponse) => {
  const headers: Record<string, string> = { 'x-hyt-link': '1' }
  for (const name of ['content-type', 'cache-control']) if (r.headers[name]) headers[name] = r.headers[name]
  return new Response(r.body ? fromBase64(r.body) : null, { status: r.status, headers })
}
/** Адрес клиента (Bun: server.requestIP) — для ограничения частоты */
const srvIp = (srv: unknown, req: Request): string =>
  (srv as { requestIP?(r: Request): { address: string } | null }).requestIP?.(req)?.address ?? 'unknown'

const tls = env.TLS_CERT && env.TLS_KEY ? { cert: Bun.file(env.TLS_CERT), key: Bun.file(env.TLS_KEY) } : undefined

const jsonError = (status: number, message: string) =>
  new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })

const server = Bun.serve<WsData>({
  port: Number(env.PORT ?? 8443),
  tls,
  // HTTP-запрос через SiteLink может ждать до 65 секунд, пока Worker свяжется с VPS.
  idleTimeout: 180,
  async fetch(req: Request, srv: { upgrade(req: Request, opts: { data: WsData }): boolean }) {
    const url = new URL(req.url)
    if (url.pathname === '/') {
      return Response.json({ service: 'hytpotchi-relay', ok: true, ...hub.stats(), site: link.status() })
    }
    // Обратная связь сайта с сервером (link.ts). Сервер приходит только через nginx (TLS, /hyt-link)
    if (url.pathname === '/link' || url.pathname === '/link/status') {
      if (!loopback(srvIp(srv, req)) || !viaNginx(req)) return jsonError(404, 'Нет такого адреса')
      if (!link.allowed(req.headers.get('authorization'))) return jsonError(403, 'Нет доступа')
      if (url.pathname === '/link/status') return Response.json({ ok: true, ...link.status() })
      if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return jsonError(426, 'Нужен WebSocket')
      if (srv.upgrade(req, { data: { link: true } })) return undefined
      return jsonError(400, 'Не удалось открыть WebSocket')
    }
    // Запрос сайта (api.php на этой же машине) → сервер по обратной связи
    if (url.pathname === '/fwd') {
      if (!loopback(srvIp(srv, req)) || viaNginx(req)) return jsonError(404, 'Нет такого адреса')
      if (req.method !== 'POST') return jsonError(405, 'Только POST')
      try {
        // Связь поднимается кроном сервера раз в минуту: после тишины сайт ждёт её, как лаунчер (аудит С1, 503)
        const r = await link.forward(parseFwd(await req.json().catch(() => null)), API_WAIT_LINK_MS, ANSWER_MS)
        const headers: Record<string, string> = { 'x-hyt-link': '1' }
        for (const name of ['content-type', 'cache-control']) if (r.headers[name]) headers[name] = r.headers[name]
        return new Response(r.body ? fromBase64(r.body) : null, { status: r.status, headers })
      } catch (e) {
        if (e instanceof LinkError) {
          const res = jsonError(e.status, e.message)
          res.headers.set('x-hyt-link-error', '1')
          return res
        }
        console.error(e)
        return jsonError(500, 'Ошибка релея')
      }
    }
    // Проверка лицензии Minecraft для сервера Hytpotchi (Mojang не отвечает Cloudflare) — mojang.ts
    if (url.pathname === '/mojang') {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204 })
      if (req.method !== 'POST') return jsonError(405, 'Только POST')
      // Адрес — от самого соединения: заголовкам вроде X-Forwarded-For не верим (подделываются)
      const [status, body] = await mojang.handle(await req.json().catch(() => null), srvIp(srv, req))
      return Response.json(body, { status })
    }
    // Есть ли лицензия с таким ником — для админки (mojang.ts, byName)
    if (url.pathname === '/mojang/name') {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204 })
      if (req.method !== 'POST') return jsonError(405, 'Только POST')
      const [status, body] = await mojang.byName(await req.json().catch(() => null), srvIp(srv, req))
      return Response.json(body, { status })
    }
    // Лаунчер и мод без VPN (link.ts, parseApi): https://<сайт>/hyt-api/… → nginx → сюда → SiteLink.
    // Только через nginx: там TLS, а в запросах — токены аккаунтов
    if (url.pathname.startsWith(API_PREFIX + '/')) {
      if (!loopback(srvIp(srv, req)) || !viaNginx(req)) return jsonError(404, 'Нет такого адреса')
      try {
        const fwd = await parseApi(req)
        const send = () => link.forward(fwd, API_WAIT_LINK_MS, API_ANSWER_MS)
        const cacheKey = modCacheKey(fwd, req.headers.get('user-agent'))
        return linkResponse(cacheKey ? await modCache.fetch(cacheKey, send) : await send())
      } catch (e) {
        if (e instanceof LinkError) {
          const res = jsonError(e.status, e.message)
          res.headers.set('x-hyt-link-error', '1')
          return res
        }
        console.error('Запрос лаунчера по SiteLink', e)
        return jsonError(500, 'Ошибка релея')
      }
    }
    // Открытые файлы косметики для лаунчера: запрос идёт по SiteLink к Worker.
    // LinkHub проверяет путь и разрешает только каталог, публичный выбор и файлы моделей.
    if (url.pathname === '/cosmetics/file') {
      if (req.method !== 'GET') return jsonError(405, 'Только GET')
      try {
        const result = await link.fetchCosmetic(url.searchParams.get('path') ?? '')
        const headers = new Headers()
        for (const name of ['content-type', 'cache-control']) if (result.headers[name]) headers.set(name, result.headers[name])
        headers.set('x-hyt-link', '1')
        return new Response(result.body ? fromBase64(result.body) : null, { status: result.status, headers })
      } catch (e) {
        if (e instanceof LinkError) {
          const res = jsonError(e.status, e.message)
          res.headers.set('x-hyt-link-error', '1')
          return res
        }
        console.error('Файл косметики по SiteLink', e)
        return jsonError(500, 'Ошибка релея')
      }
    }
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return jsonError(426, 'Нужен WebSocket')
    try {
      const auth = req.headers.get('authorization') ?? ''
      const credential = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null
      const accepted = await hub.accept(url.pathname, credential, url.searchParams.get('c'))
      if (srv.upgrade(req, { data: accepted })) return undefined
      return jsonError(400, 'Не удалось открыть WebSocket')
    } catch (e) {
      if (e instanceof TunnelError) return jsonError(e.status, e.message)
      console.error(e)
      return jsonError(500, 'Ошибка релея')
    }
  },
  websocket: {
    // Игровой трафик — без сжатия и с запасом на рывки (загрузка чанков)
    perMessageDeflate: false,
    maxPayloadLength: 8 * 1024 * 1024,
    idleTimeout: 120,
    open(ws: Ws) {
      const d = ws.data
      if (isLink(d)) link.attach(ws as LinkSocket)
      else d.tunnel.attach(ws, d.role)
    },
    message(ws: Ws, msg: string | Uint8Array) {
      const d = ws.data
      if (isLink(d)) link.message(ws as LinkSocket, msg)
      else d.tunnel.message(ws, msg)
    },
    close(ws: Ws) {
      const d = ws.data
      if (isLink(d)) link.closed(ws as LinkSocket)
      else d.tunnel.closed(ws)
    },
  },
})

console.log(`Релей Hytpotchi слушает порт ${server.port}${tls ? ' (TLS)' : ''}`)
