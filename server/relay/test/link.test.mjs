// Тест обратной связи сайта: релей (link.ts) ↔ сервер (sitelink.ts), поддельный WebSocket между ними
import assert from 'node:assert/strict'

const { LinkHub, LinkError, parseFwd, ACTIVE_MS, cosmeticPathAllowed } = await import(new URL('../link.ts', import.meta.url).href)
const { toRequest, toMessage, PUBLIC_ORIGIN, siteLinkUrl } = await import(new URL('../../skins/src/sitelink.ts', import.meta.url).href)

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

// Адрес связи: по умолчанию сайт; без ключа или с кривым адресом — выключено
assert.equal(siteLinkUrl({ RELAY_KEY: key }), 'https://hytpotchi.hugitorch.ru/hyt-link')
assert.equal(siteLinkUrl({ RELAY_KEY: key, SITE_LINK_URL: 'ws://1.2.3.4:8443' }), null)
assert.equal(siteLinkUrl({}), null)

console.log('link: ok')
