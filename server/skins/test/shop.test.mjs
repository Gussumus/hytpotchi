// Тест магазина косметики: покупка через LAVA (подменённую), выдача предмета, защита от подделок
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { CATALOG } = await import(new URL('../src/cosmetics.ts', import.meta.url).href)
const { LAVA_API, lavaSign } = await import(new URL('../src/shop.ts', import.meta.url).href)

// KV и хаб аккаунтов в памяти — как в worker.test.mjs
const store = new Map()
const SKINS = {
  async get(key) {
    return store.get(key) ?? null
  },
  async put(key, value) {
    store.set(key, value)
  },
  async delete(key) {
    store.delete(key)
  },
  async list({ prefix = '', limit = 1000 } = {}) {
    const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((name) => ({ name }))
    return { keys, list_complete: true }
  },
}
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const hubStore = new Map()
const hub = new FriendsHub(
  {
    storage: {
      async get(k) {
        const v = hubStore.get(k)
        return v === undefined ? undefined : structuredClone(v)
      },
      async put(k, v) {
        hubStore.set(k, structuredClone(v))
      },
      async delete(k) {
        return hubStore.delete(k)
      },
    },
  },
  {},
)
const base = { SKINS, FRIENDS: { idFromName: (n) => n, get: () => hub } }
const SHOP = '1b6e9f2d-8c4a-4b7e-9d3f-2a5c8e1b4f7d'
const env = { ...base, LAVA_SHOP_ID: SHOP, LAVA_SECRET_KEY: 'test_secret', LAVA_ADDITIONAL_KEY: 'test_extra' }
const call = (method, path, { body, token, e = env } = {}) =>
  worker.fetch(
    new Request(`https://skins.test${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    e,
  )

async function register(nick) {
  const r = await call('POST', '/api/account/register', { body: { nick, password: 'correct horse 42' } })
  assert.equal(r.status, 200, `регистрация ${nick}`)
  return (await r.json()).token
}
const steve = await register('Steve')
const thief = await register('Thief')

// Подменённая LAVA: счета в памяти, статус меняем вручную; подпись каждого запроса проверяем
const lavaInv = new Map()
let lavaCalls = 0
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (!url.startsWith(LAVA_API)) return realFetch(input, init)
  lavaCalls++
  assert.equal(init.headers.signature, await lavaSign(init.body, 'test_secret'), 'подпись секретным ключом')
  const body = JSON.parse(init.body)
  assert.equal(body.shopId, SHOP)
  if (url === `${LAVA_API}/invoice/create`) {
    const id = `inv-${lavaInv.size}`
    lavaInv.set(body.orderId, { id, order_id: body.orderId, shop_id: SHOP, amount: body.sum, status: 'created', sent: body })
    return Response.json({ data: { id, url: `https://pay.lava.test/${id}`, status: 'created' }, status: 200, status_check: true })
  }
  if (url === `${LAVA_API}/invoice/status` && lavaInv.has(body.orderId)) {
    const { sent: _sent, ...inv } = lavaInv.get(body.orderId)
    return Response.json({ data: inv, status: 200, status_check: true })
  }
  return Response.json({ error: 'not found', data: null, status: null, status_check: null }, { status: 404 })
}
const setInv = (orderId, patch) => lavaInv.set(orderId, { ...lavaInv.get(orderId), ...patch })

// Вебхук с подписью дополнительным ключом
const hook = async (body, key = 'test_extra') => {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  return worker.fetch(
    new Request('https://skins.test/api/shop/lava', { method: 'POST', body: raw, headers: { signature: await lavaSign(raw, key) } }),
    env,
  )
}

const paid = CATALOG.find((c) => c.price > 0)
const free = CATALOG.find((c) => c.price === 0 && c.spot !== paid.spot)
assert.ok(paid && free)

// Каталог говорит, работает ли магазин
assert.equal((await (await call('GET', '/api/cosmetics/catalog')).json()).shop, true)
assert.equal((await (await call('GET', '/api/cosmetics/catalog', { e: base })).json()).shop, false)

// Платное без покупки надеть нельзя, бесплатное — можно
let r = await call('PUT', '/api/cosmetics/Steve', { token: steve, body: { items: [paid.id, free.id] } })
assert.deepEqual((await r.json()).items, [free.id])

// Покупка: только владелец ника, только существующий платный предмет
assert.equal((await call('POST', '/api/shop/buy', { token: thief, body: { nick: 'Steve', item: paid.id } })).status, 403)
assert.equal((await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: 'nope' } })).status, 404)
assert.equal((await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: free.id } })).status, 400)
assert.equal((await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: paid.id }, e: base })).status, 503, 'без ключей магазин выключен')

r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: paid.id } })
assert.equal(r.status, 200)
const { paymentId, url } = await r.json()
assert.ok(url.startsWith('https://pay.lava.test/'))
const sent = lavaInv.get(paymentId).sent
assert.equal(sent.sum, paid.price, 'сумма — цена из каталога')
assert.equal(sent.hookUrl, 'https://skins.test/api/shop/lava')
assert.equal(sent.successUrl, 'https://skins.test/shop/return')
assert.deepEqual(JSON.parse(sent.customFields), { nick: 'steve', item: paid.id })

// Пока не оплачено — предмета нет
r = await call('GET', `/api/shop/payment/${paymentId}`, { token: steve })
assert.equal((await r.json()).status, 'pending')
assert.equal((await call('GET', `/api/shop/payment/${paymentId}`, { token: thief })).status, 403, 'чужой платёж')

// Вебхук без подписи или с чужой подписью — 401
assert.equal((await call('POST', '/api/shop/lava', { body: { order_id: paymentId, status: 'success' } })).status, 401)
assert.equal((await hook({ order_id: paymentId, status: 'success' }, 'wrong')).status, 401)

// Подписанный вебхук «оплачено», но LAVA говорит created — ничего не выдаём
r = await hook({ order_id: paymentId, status: 'success' })
assert.equal(r.status, 200)
assert.deepEqual((await (await call('GET', '/api/cosmetics/Steve')).json()).owned, [])

// Оплачено, но сумма не та или магазин чужой — не выдаём
setInv(paymentId, { status: 'success', amount: 1 })
await hook({ order_id: paymentId, status: 'success' })
setInv(paymentId, { amount: paid.price, shop_id: 'other-shop' })
await hook({ order_id: paymentId, status: 'success' })
assert.deepEqual((await (await call('GET', '/api/cosmetics/Steve')).json()).owned, [])

// Настоящая оплата — предмет навсегда у игрока, и его можно надеть
setInv(paymentId, { shop_id: SHOP })
r = await hook({ invoice_id: 'inv-0', order_id: paymentId, status: 'success', amount: paid.price })
assert.equal(r.status, 200)
let cos = await (await call('GET', '/api/cosmetics/Steve')).json()
assert.deepEqual(cos.owned, [paid.id])
r = await call('PUT', '/api/cosmetics/Steve', { token: steve, body: { items: [paid.id, free.id] } })
assert.deepEqual((await r.json()).items, [paid.id, free.id])

// Повторный вебхук ничего не ломает и не ходит в LAVA заново
const before = lavaCalls
await hook({ order_id: paymentId, status: 'success' })
assert.equal(lavaCalls, before)
cos = await (await call('GET', '/api/cosmetics/Steve')).json()
assert.deepEqual(cos.owned, [paid.id])
assert.equal((await (await call('GET', `/api/shop/payment/${paymentId}`, { token: steve })).json()).status, 'succeeded')

// Второй раз уже купленное не продаём
assert.equal((await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: paid.id } })).status, 409)

// Просроченный счёт — без предмета; вебхук о несуществующем заказе или мусор — просто 200
const other = CATALOG.filter((c) => c.price > 0)[1]
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: other.id } })
const second = (await r.json()).paymentId
setInv(second, { status: 'expired' })
assert.equal((await (await call('GET', `/api/shop/payment/${second}`, { token: steve })).json()).status, 'canceled')
assert.deepEqual((await (await call('GET', '/api/cosmetics/Steve')).json()).owned, [paid.id])
assert.equal((await hook({ order_id: 'nope' })).status, 200)
assert.equal((await hook('мусор')).status, 200)

// Заказ с сайта: без входа, по нику; ответ разрешён для любого сайта (CORS)
const order = (body) =>
  worker.fetch(new Request('https://skins.test/api/shop/order', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), env)
r = await worker.fetch(new Request('https://skins.test/api/shop/order', { method: 'OPTIONS' }), env)
assert.equal(r.status, 204)
assert.equal(r.headers.get('access-control-allow-origin'), '*')
assert.equal((await call('GET', '/api/cosmetics/catalog')).headers.get('access-control-allow-origin'), '*')
assert.equal((await order({ nick: 'плохо', item: other.id })).status, 400)
r = await order({ nick: 'NoSuchPlayer', item: other.id })
assert.equal(r.status, 404, 'незарегистрированный ник')
assert.equal(r.headers.get('access-control-allow-origin'), '*')
assert.equal((await order({ nick: 'steve', item: paid.id })).status, 409, 'уже куплено')
r = await order({ nick: ' thief ', item: other.id })
assert.equal(r.status, 200)
const siteOrder = await r.json()
assert.ok(siteOrder.url.startsWith('https://pay.lava.test/'))
assert.equal(lavaInv.get(siteOrder.paymentId).sent.sum, other.price)
setInv(siteOrder.paymentId, { status: 'success' })
await hook({ order_id: siteOrder.paymentId, status: 'success' })
assert.deepEqual((await (await call('GET', '/api/cosmetics/Thief')).json()).owned, [other.id])

// Вебхук не дошёл, а статус никто не спрашивает (купили на сайте) — крон сам перепроверит счёт
const pending = () => [...store.keys()].filter((k) => k.startsWith('pend:'))
assert.deepEqual(pending(), [], 'оплаченные и отменённые счета не ждут перепроверки')
const third = CATALOG.filter((c) => c.price > 0)[2]
r = await order({ nick: 'Thief', item: third.id })
const lost = (await r.json()).paymentId
assert.deepEqual(pending(), [`pend:${lost}`])
const cron = () => worker.scheduled({ cron: '*/5 * * * *' }, env)
await cron()
assert.deepEqual(pending(), [`pend:${lost}`], 'ещё не оплачен — ждём дальше')
setInv(lost, { status: 'success' })
await cron()
assert.ok((await (await call('GET', '/api/cosmetics/Thief')).json()).owned.includes(third.id), 'выдан без вебхука')
assert.deepEqual(pending(), [])
// LAVA недоступна — крон не падает, счёт остаётся в очереди
r = await order({ nick: 'Thief', item: CATALOG.filter((c) => c.price > 0)[3].id })
const down = (await r.json()).paymentId
lavaInv.delete(down)
await cron()
assert.deepEqual(pending(), [`pend:${down}`])
store.delete(`pend:${down}`)

// Кабинет на сайте: мои покупки (с токеном), профиль игрока (открыто), запросы с другого домена
r = await call('GET', '/api/shop/mine', { token: steve })
assert.equal(r.status, 200)
let mine = await r.json()
assert.ok(mine.payments.some((p) => p.status === 'succeeded' && p.item === paid.id && p.sum === paid.price), 'оплаченное видно')
assert.ok(mine.payments.some((p) => p.status === 'canceled'), 'отменённое тоже видно')
assert.equal((await call('GET', '/api/shop/mine')).status, 401)
assert.equal(r.headers.get('access-control-allow-origin'), '*')
r = await worker.fetch(new Request('https://skins.test/api/shop/mine', { method: 'OPTIONS' }), env)
assert.equal(r.status, 204)
assert.match(r.headers.get('access-control-allow-headers'), /authorization/)
r = await call('GET', '/api/profile/steve')
assert.equal(r.status, 200)
const prof = await r.json()
assert.equal(prof.registered, true)
assert.equal(prof.skin, null, 'скина нет — сайт покажет стандартный')
assert.ok(prof.owned >= 1)
assert.equal((await call('GET', '/api/profile/NoSuchPlayer')).status, 404)
assert.equal((await call('GET', '/api/profile/плохо')).status, 400)

// Достижения: серверные считаются сами, лаунчерные — только из разрешённого списка
r = await call('GET', '/api/achievements/Steve')
assert.equal(r.status, 200)
const achBody = await r.json()
let ach = achBody.achievements.map((a) => a.id)
assert.equal(achBody.achievements.length + achBody.locked.length, achBody.total, 'полученные + ещё нет = все')
assert.ok(achBody.locked.some((a) => a.id === 'play_10h' && a.name && !('src' in a)))
assert.ok(ach.includes('welcome') && ach.includes('first_purchase'), JSON.stringify(ach))
assert.ok(!ach.includes('play_10h'))
assert.equal(r.headers.get('access-control-allow-origin'), '*', 'сайт показывает значки в профиле')
assert.equal((await call('POST', '/api/achievements/report', { body: { ids: ['play_10h'] } })).status, 401)
r = await call('POST', '/api/achievements/report', { token: steve, body: { ids: ['play_10h', 'collector', 'выдумка'] } })
ach = (await r.json()).achievements.map((a) => a.id)
assert.ok(ach.includes('play_10h'), 'от лаунчера')
assert.ok(!ach.includes('collector'), 'серверное лаунчер прислать не может')
assert.ok(!ach.includes('выдумка'))
assert.ok((await (await call('GET', '/api/achievements/steve')).json()).achievements.some((a) => a.id === 'play_10h' && a.at > 0), 'запомнено с датой')
assert.equal((await call('GET', '/api/achievements/NoSuchPlayer')).status, 404)

// Страница возврата после оплаты
r = await call('GET', '/shop/return')
assert.equal(r.status, 200)
assert.match(await r.text(), /Спасибо/)
assert.match(await (await call('GET', '/shop/return?fail=1')).text(), /не прошла/)

// Админка: без ADMIN_NICKS и не-админу — 403; админ выдаёт и забирает
const admin = await register('Boss')
assert.equal((await call('POST', '/api/admin/cosmetics', { token: admin, body: {} })).status, 403)
const aenv = { ...env, ADMIN_NICKS: 'someone, boss' }
const acall = (body, token = admin) => call('POST', '/api/admin/cosmetics', { token, body, e: aenv })
assert.equal((await acall({}, thief)).status, 403)
assert.equal((await acall({})).status, 200)
assert.deepEqual(await (await acall({})).json(), { admin: true })
assert.equal((await acall({ nick: 'Steve', grant: ['нет_такого'] })).status, 400)
assert.equal((await acall({ nick: 'плохой ник' })).status, 400)
const another = CATALOG.filter((c) => c.price > 0 && c.id !== paid.id)[1]
let a = await (await acall({ nick: 'Steve', grant: [another.id, paid.id] })).json()
assert.deepEqual(a.owned, [paid.id, another.id])
a = await (await acall({ nick: 'steve', revoke: [paid.id] })).json()
assert.deepEqual(a.owned, [another.id])
assert.deepEqual((await (await acall({ nick: 'Steve' })).json()).owned, [another.id])
assert.deepEqual((await (await call('GET', '/api/cosmetics/Steve')).json()).owned, [another.id])

globalThis.fetch = realFetch
console.log('shop: все проверки пройдены')
