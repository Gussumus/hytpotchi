// Тест обратной связи сайта: релей (link.ts) ↔ сервер (sitelink.ts), поддельный WebSocket между ними
import assert from 'node:assert/strict'

const { LinkHub, LinkError, parseFwd, parseApi, apiPathAllowed, API_PREFIX, API_MAX_BODY, ACTIVE_MS, cosmeticPathAllowed, ModCache, modCacheKey, MOD_CACHE_MS } = await import(new URL('../link.ts', import.meta.url).href)
const { toRequest, toMessage, PUBLIC_ORIGIN, siteLinkUrl, siteApiBase, publicBase, siteLinkName, siteLinkTick } = await import(new URL('../../skins/src/sitelink.ts', import.meta.url).href)

const key = 'k'.repeat(40)
let clock = 1_000_000
const hub = new LinkHub(key, () => clock)

// Ключ
assert.equal(hub.allowed('Bearer ' + key), true)
assert.equal(hub.allowed('Bearer ' + 'x'.repeat(40)), false)
assert.equal(hub.allowed(null), false)
assert.equal(new LinkHub('short').allowed('Bearer short'), false, 'короткий ключ не годится')

// Разбор запроса от api.php: лишние заголовки отбрасываются, метод и адрес проверяются
const fwd = parseFwd({ method: 'POST', path: '/api/shop/order', headers: { 'content-type': 'application/json', cookie: 'x' }, body: btoa('{"nick":"Steve"}'), ip: '1.2.3.4' })
assert.deepEqual(fwd.headers, { 'content-type': 'application/json' })
assert.equal(fwd.ip, '1.2.3.4')
assert.throws(() => parseFwd({ method: 'DELETE', path: '/' }), LinkError)
assert.equal(parseFwd({ method: 'GET', path: '/x', ip: 'evil host' }).ip, '')
assert.equal(cosmeticPathAllowed('/api/cosmetics/catalog?retired=1'), true)
assert.equal(cosmeticPathAllowed('/cosmetics/jester_hat/mesh.json'), true)
assert.equal(cosmeticPathAllowed('/cosmetics/jester_hat/tex0.png'), true)
assert.equal(cosmeticPathAllowed('/api/admin/backup'), false)
assert.equal(cosmeticPathAllowed('/cosmetics/../secrets.json'), false)

// Нет связи — короткое ожидание и 503, но посетитель отмечен (сервер подключится по крону)
assert.equal(hub.status().active, false)
await assert.rejects(hub.forward(fwd, 20), (e) => e.status === 503)
assert.equal(hub.status().active, true)
clock += ACTIVE_MS + 1
assert.equal(hub.status().active, false, 'через 10 минут тишины — неактивен')

// Сервер: обработчик, как в SiteLink (index.ts)
const seen = []
async function handle(request) {
  seen.push(request)
  const body = request.method === 'GET' ? null : await request.text()
  return Response.json({ path: new URL(request.url).pathname, body, ip: request.headers.get('cf-connecting-ip') }, { status: 201, headers: { 'cache-control': 'no-store' } })
}
// Сокет на стороне релея: отправленное уходит «на сервер», ответ приходит обратно в hub.message
const ws = {
  sent: [],
  send(data) {
    this.sent.push(data)
    const m = JSON.parse(data)
    if (m.t === 'req') queueMicrotask(async () => hub.message(ws, await toMessage(m.id, await handle(toRequest(m)))))
  },
  close() {},
}

// Запрос, ждущий связь, проходит, как только сервер подключился
const waiting = hub.forward(fwd, 5000)
await new Promise((r) => setTimeout(r, 10))
hub.attach(ws)
const res = await waiting
assert.equal(res.status, 201)
assert.equal(res.headers['cache-control'], 'no-store')
const out = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(res.body), (c) => c.charCodeAt(0))))
assert.deepEqual(out, { path: '/api/shop/order', body: '{"nick":"Steve"}', ip: '1.2.3.4' })
assert.equal(seen[0].url, PUBLIC_ORIGIN + '/api/shop/order', 'адрес сервера — для ссылок LAVA')
assert.equal(seen[0].headers.get('x-hyt-via'), 'site-link')

// GET без тела и ping
const g = await hub.forward(parseFwd({ method: 'GET', path: '/api/holiday' }))
assert.equal(g.status, 201)
const pull = hub.fetchCosmetic('/cosmetics/jester_hat/mesh.json')
await new Promise((r) => setTimeout(r, 10))
const pullRequest = JSON.parse(ws.sent.at(-1))
assert.deepEqual({ t: pullRequest.t, path: pullRequest.path }, { t: 'pull', path: '/cosmetics/jester_hat/mesh.json' })
hub.message(ws, JSON.stringify({ t: 'pull-res', id: pullRequest.id, status: 200, headers: { 'content-type': 'application/json' }, body: btoa('{"format":1}') }))
const pulled = await pull
assert.equal(pulled.status, 200)
assert.deepEqual(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(pulled.body), (c) => c.charCodeAt(0)))), { format: 1 })
const pong = { sent: [], send(d) { this.sent.push(d) }, close() {} }
hub.message(pong, JSON.stringify({ t: 'ping' }))
assert.deepEqual(pong.sent.map((d) => JSON.parse(d)), [{ t: 'pong' }])

// Сервер молчит — 504
const mute = { send() {}, close() {} }
const hub2 = new LinkHub(key)
hub2.attach(mute)
await assert.rejects(hub2.forward(fwd, 10, 20), (e) => e.status === 504)
// Связь закрылась — снова 503
hub2.closed(mute)
await assert.rejects(hub2.forward(fwd, 10), (e) => e.status === 503)

// Лаунчер и мод без VPN: https://<сайт>/hyt-api/<путь> → релей → связь (parseApi)
assert.equal(apiPathAllowed('/api/friends/sync'), true)
assert.equal(apiPathAllowed('/api/orders/mine'), true)
assert.equal(apiPathAllowed('/api/admin/players?x=1'), true)
assert.equal(apiPathAllowed('/api/cosmetics/catalog?retired=1'), true)
assert.equal(apiPathAllowed('/cosmetics/jester_hat/tex0.png'), true)
assert.equal(apiPathAllowed('/yggdrasil'), true)
assert.equal(apiPathAllowed('/yggdrasil/sessionserver/session/minecraft/hasJoined?username=Steve&serverId=1'), true)
assert.equal(apiPathAllowed('/textures/' + 'a1'.repeat(32)), true)
assert.equal(apiPathAllowed('/shop/return?fail=1'), true)
assert.equal(apiPathAllowed('/api/shop/lava'), false, 'вебхук LAVA — только от LAVA')
assert.equal(apiPathAllowed('/api/telegram/hook'), false)
assert.equal(apiPathAllowed('/api/tg/x'), false)
assert.equal(apiPathAllowed('/api/monitor/beat'), false)
assert.equal(apiPathAllowed('/api/tunnel/abc/join'), false)
assert.equal(apiPathAllowed('/tg/app'), false)
assert.equal(apiPathAllowed('/'), false)
assert.equal(apiPathAllowed('/api/../tg/app'), false)
assert.equal(apiPathAllowed('/api/x y'), false)

const apiReq = (path, init = {}) => new Request('http://127.0.0.1:8443' + API_PREFIX + path, init)
const pa = await parseApi(apiReq('/api/friends/sync', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer t', cookie: 'c', 'x-real-ip': '5.6.7.8', 'x-hyt-api': '0' },
  body: '{"a":1}',
}))
assert.deepEqual(pa, {
  method: 'POST',
  path: '/api/friends/sync',
  headers: { 'x-hyt-api': '1', 'content-type': 'application/json', authorization: 'Bearer t' },
  body: btoa('{"a":1}'),
  ip: '5.6.7.8',
})
const pg = await parseApi(apiReq('/api/cosmetics/catalog?retired=1', { headers: { 'x-real-ip': 'bad ip' } }))
assert.deepEqual({ m: pg.method, p: pg.path, b: pg.body, ip: pg.ip }, { m: 'GET', p: '/api/cosmetics/catalog?retired=1', b: null, ip: '' })
assert.equal((await parseApi(apiReq('/api/skins/Steve', { method: 'DELETE' }))).method, 'DELETE')
await assert.rejects(parseApi(apiReq('/api/shop/lava', { method: 'POST', body: '{}' })), (e) => e.status === 404)
await assert.rejects(parseApi(apiReq('/api/x', { method: 'PATCH', body: '{}' })), (e) => e.status === 405)
await assert.rejects(parseApi(new Request('http://127.0.0.1:8443/api/friends/sync')), (e) => e.status === 404)
// Двоичное тело (скин PNG) доходит без искажений
const png = new Uint8Array(70_000).map((_, i) => (i * 7) & 255)
const pb = await parseApi(apiReq('/api/skins/Steve', { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png }))
assert.deepEqual(Uint8Array.from(atob(pb.body), (c) => c.charCodeAt(0)), png)
await assert.rejects(parseApi(apiReq('/api/skins/Steve', { method: 'PUT', body: new Uint8Array(API_MAX_BODY + 1) })), (e) => e.status === 413)

// Запрос лаунчера проходит до обработчика сервера целиком: метод, тело, токен, адрес игрока
const viaApi = await hub.forward(pa)
assert.equal(viaApi.status, 201)
const last = seen.at(-1)
assert.equal(last.url, PUBLIC_ORIGIN + '/api/friends/sync')
assert.equal(last.headers.get('authorization'), 'Bearer t')
assert.equal(last.headers.get('cf-connecting-ip'), '5.6.7.8')
assert.equal(last.headers.get('x-hyt-via'), 'site-link')
const del = await hub.forward(await parseApi(apiReq('/api/skins/Steve', { method: 'DELETE' })))
assert.equal(del.status, 201)
assert.equal(seen.at(-1).method, 'DELETE')

// Мод: User-Agent доходит до сервера (каталог с черновиками модельеров)
const MOD = 'HytpotchiCosmetics/4'
const pm = await parseApi(apiReq('/api/cosmetics/Steve', { headers: { 'user-agent': MOD } }))
assert.equal(pm.headers['user-agent'], MOD)
await hub.forward(pm)
assert.equal(seen.at(-1).headers.get('user-agent'), MOD)

// Кэш ответов моду: только мод, только GET без токена, только косметика
assert.equal(modCacheKey(pm, MOD), '/api/cosmetics/steve')
assert.equal(modCacheKey(await parseApi(apiReq('/api/cosmetics/catalog', { headers: { 'user-agent': MOD } })), MOD), '/api/cosmetics/catalog')
assert.equal(modCacheKey(pm, 'Hytpotchi/2.11.1'), null, 'лаунчер — всегда свежее')
assert.equal(modCacheKey(pm, null), null)
assert.equal(modCacheKey(await parseApi(apiReq('/api/cosmetics/Steve', { headers: { 'user-agent': MOD, authorization: 'Bearer t' } })), MOD), null)
assert.equal(modCacheKey(await parseApi(apiReq('/api/cosmetics/catalog?retired=1')), MOD), null)
assert.equal(modCacheKey(await parseApi(apiReq('/api/friends/sync')), MOD), null)
assert.equal(modCacheKey({ ...pm, method: 'PUT' }, MOD), null)
{
  let clock = 1_000
  const now = () => clock
  const cache = new ModCache(MOD_CACHE_MS, 2)
  let calls = 0
  const answer = (status = 200) => async () => {
    calls++
    await new Promise((r) => setTimeout(r, 5))
    return { status, headers: {}, body: btoa(String(calls)) }
  }
  // Одновременные вопросы — один запрос к серверу
  const [a, b] = await Promise.all([cache.fetch('/x', answer(), now), cache.fetch('/x', answer(), now)])
  assert.equal(calls, 1)
  assert.equal(a, b)
  // Повтор в пределах минуты — из кэша; позже — снова к серверу
  clock += MOD_CACHE_MS - 1
  await cache.fetch('/x', answer(), now)
  assert.equal(calls, 1)
  clock += 1
  await cache.fetch('/x', answer(), now)
  assert.equal(calls, 2)
  // Ошибки сервера не запоминаем
  await cache.fetch('/y', answer(502), now)
  await cache.fetch('/y', answer(502), now)
  assert.equal(calls, 4)
  // Связь упала — ошибка доходит до мода, следующий вопрос снова идёт к серверу
  await assert.rejects(cache.fetch('/z', async () => { throw new LinkError(503, 'нет связи') }, now), (e) => e.status === 503)
  await cache.fetch('/z', answer(), now)
  assert.equal(calls, 5)
  // Предел записей: самые старые уходят
  await cache.fetch('/w', answer(), now)
  assert.ok(cache.size <= 2)
}

// Ссылки в ответах через VPS — тоже через сайт
assert.equal(siteApiBase({}), 'https://hytpotchi.hugitorch.ru/hyt-api')
assert.equal(siteApiBase({ SITE_LINK_URL: 'https://hytpotchi.ru/hyt-link' }), 'https://hytpotchi.ru/hyt-api')
assert.equal(publicBase(last, {}), 'https://hytpotchi.hugitorch.ru/hyt-api')
assert.equal(publicBase(new Request(PUBLIC_ORIGIN + '/yggdrasil'), {}), PUBLIC_ORIGIN)

// Адрес связи: по умолчанию сайт; без ключа или с кривым адресом — выключено
assert.equal(siteLinkUrl({ RELAY_KEY: key }), 'https://hytpotchi.hugitorch.ru/hyt-link')
assert.equal(siteLinkUrl({ RELAY_KEY: key, SITE_LINK_URL: 'ws://1.2.3.4:8443' }), null)
assert.equal(siteLinkUrl({}), null)

// Объект связи — свой у каждой выложенной версии: старый объект с открытой связью Cloudflare не перезапускает
assert.equal(siteLinkName({ CF_VERSION_METADATA: { id: 'v2' } }), 'site:v2')
assert.notEqual(siteLinkName({ CF_VERSION_METADATA: { id: 'v2' } }), siteLinkName({ CF_VERSION_METADATA: { id: 'v1' } }))
assert.equal(siteLinkName({}), 'site:local')
{
  const woke = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ active: true, linked: 1 })
  try {
    const env = {
      RELAY_KEY: key,
      CF_VERSION_METADATA: { id: 'cb73' },
      SITE_LINK: { idFromName: (n) => n, get: (id) => ({ fetch: async () => (woke.push(id), Response.json({})) }) },
    }
    assert.deepEqual(await siteLinkTick(env), { vps: true, active: true, relay: true })
    assert.deepEqual(woke, ['site:cb73'])
  } finally {
    globalThis.fetch = realFetch
  }
}

console.log('link: ok')
