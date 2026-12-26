// Тест магазина косметики: покупка через LAVA (подменённую), выдача предмета, защита от подделок
import assert from 'node:assert/strict'

// Цены сверяются без праздничных скидок (sales.ts → HOLIDAYS): часы идут как обычно,
// но от 15 ноября, когда ни одна встроенная акция не действует.
const RealDate = Date
const shift = RealDate.UTC(2026, 10, 15, 12) - RealDate.now()
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length) super(...args)
    else super(RealDate.now() + shift)
  }
  static now() {
    return RealDate.now() + shift
  }
}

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
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort()
    const from = cursor ? Number(cursor) : 0
    const keys = all.slice(from, from + limit).map((name) => ({ name }))
    const done = from + limit >= all.length
    return { keys, list_complete: done, cursor: done ? undefined : String(from + limit) }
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
      async list({ prefix = '' } = {}) {
        return new Map([...hubStore].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)]))
      },
    },
  },
  {},
)
const base = { SKINS, FRIENDS: { idFromName: (n) => n, get: () => hub } }
const SHOP = '1b6e9f2d-8c4a-4b7e-9d3f-2a5c8e1b4f7d'
const env = { ...base, COIN_STORE: 'enabled', LAVA_SHOP_ID: SHOP, LAVA_SECRET_KEY: 'test_secret', LAVA_ADDITIONAL_KEY: 'test_extra' }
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
const checkout={ nick:' thief ', item:other.id, attempt:crypto.randomUUID() }
const beforeCheckout=lavaInv.size
r = await order(checkout)
assert.equal(r.status, 200)
const siteOrder = await r.json()
assert.deepEqual(await (await order(checkout)).json(),siteOrder)
assert.equal((await order({...checkout,item:paid.id})).status,409)
assert.equal(lavaInv.size,beforeCheckout+1)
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

// ---------- Подарки (ROADMAP 15) ----------
{
  const giver = await register('Giver')
  const friend = await register('Friendo')
  await register('Banned')
  store.set('ban:banned', JSON.stringify({ reason: 'тест', until: null }))
  const [g1, g2, g3] = CATALOG.filter((c) => c.price > 0).slice(4, 7)
  assert.ok(g1 && g2 && g3)
  const gift = (body, token = giver) => call('POST', '/api/shop/buy', { token, body: { nick: 'Giver', ...body } })
  const pay = async (id) => {
    setInv(id, { status: 'success' })
    return await (await call('GET', `/api/shop/payment/${id}`, { token: giver })).json()
  }
  const ownedBy = async (nick) => (await (await call('GET', `/api/cosmetics/${nick}`)).json()).owned

  assert.equal((await gift({ item: g1.id, to: 'NoSuchPlayer' })).status, 404, 'получатель должен существовать')
  assert.equal((await gift({ item: g1.id, to: 'плохо' })).status, 400)
  assert.equal((await gift({ item: g1.id, to: 'Banned' })).status, 403, 'заблокированному нельзя')
  assert.equal((await gift({ item: g1.id, to: 'giver' })).status, 400, 'себе нельзя')
  assert.equal((await gift({ item: 'bundle_x', to: 'Friendo' })).status, 400, 'наборы не дарим')

  // Обычный подарок: платит даритель, предмет — получателю и только после оплаты
  let r = await gift({ item: g1.id, to: 'friendo' })
  assert.equal(r.status, 200)
  const p1 = (await r.json()).paymentId
  assert.equal(JSON.parse(lavaInv.get(p1).sent.customFields).to, 'friendo', 'получатель записан в счёт')
  assert.deepEqual(await ownedBy('Friendo'), [], 'до оплаты ничего')
  assert.equal((await call('GET', `/api/shop/payment/${p1}`, { token: friend })).status, 403, 'статус видит даритель')
  let st = await pay(p1)
  assert.deepEqual([st.status, st.gift, st.to], ['succeeded', 'to', 'friendo'])
  assert.deepEqual(await ownedBy('Friendo'), [g1.id])
  assert.deepEqual(await ownedBy('Giver'), [], 'дарителю — ничего')
  assert.equal((await gift({ item: g1.id, to: 'Friendo' })).status, 409, 'у получателя уже есть')
  // Значки за подарок: «Щедрая душа» дарителю, «Сюрприз!» получателю
  const achOf = async (nick) => (await (await call('GET', `/api/achievements/${nick}`)).json()).achievements.map((x) => x.id)
  assert.ok((await achOf('Giver')).includes('generous'))
  assert.ok(!(await achOf('Giver')).includes('gifted'))
  assert.ok((await achOf('Friendo')).includes('gifted'))

  // Получатель узнаёт о подарке один раз
  assert.equal((await call('GET', '/api/shop/gifts')).status, 401)
  let notes = (await (await call('GET', '/api/shop/gifts', { token: friend })).json()).gifts
  assert.deepEqual(notes.map((n) => [n.from, n.item]), [['Giver', g1.id]])
  await call('POST', '/api/shop/gifts', { token: friend })
  // …и в колокольчике (inbox.ts)
  const bell = await (await call('POST', '/api/account/notices', { token: friend })).json()
  assert.deepEqual([bell.items[0].kind, bell.items[0].from], ['gift', 'Giver'])
  assert.match(bell.items[0].text, new RegExp(g1.name))
  assert.deepEqual((await (await call('GET', '/api/shop/gifts', { token: friend })).json()).gifts, [])

  // История: у дарителя «кому», у получателя «от кого»
  const mineOf = async (token) => (await (await call('GET', '/api/shop/mine', { token })).json()).payments
  assert.deepEqual((await mineOf(giver)).map((p) => [p.item, p.to, p.gift, p.status]), [[g1.id, 'friendo', 'to', 'succeeded']])
  assert.deepEqual((await mineOf(friend)).map((p) => [p.item, p.from, p.to]), [[g1.id, 'Giver', undefined]])

  // Пока даритель платил, получатель купил сам — предмет достаётся дарителю
  const p2 = (await (await gift({ item: g2.id, to: 'Friendo' })).json()).paymentId
  await call('POST', '/api/admin/cosmetics', { token: await register('Boss2'), body: { nick: 'Friendo', grant: [g1.id, g2.id] }, e: { ...env, ADMIN_NICKS: 'boss2' } })
  st = await pay(p2)
  assert.deepEqual([st.status, st.gift], ['succeeded', 'payer'])
  assert.deepEqual(await ownedBy('Giver'), [g2.id])
  assert.equal((await (await call('GET', '/api/shop/gifts', { token: friend })).json()).gifts.length, 0, 'получателю не сообщаем')

  // Есть у обоих — никому, запись в журнале админов (и сообщение в Telegram, если бот подключён)
  const p3 = (await (await gift({ item: g3.id, to: 'Friendo' })).json()).paymentId
  await call('POST', '/api/admin/cosmetics', { token: await register('Boss3'), body: { nick: 'Friendo', grant: [g1.id, g2.id, g3.id] }, e: { ...env, ADMIN_NICKS: 'boss3' } })
  await call('POST', '/api/admin/cosmetics', { token: await register('Boss4'), body: { nick: 'Giver', grant: [g2.id, g3.id] }, e: { ...env, ADMIN_NICKS: 'boss4' } })
  st = await pay(p3)
  assert.deepEqual([st.status, st.gift], ['succeeded', 'none'])
  const journal = await (await hub.fetch(new Request('https://hub/internal/admin/journal', { method: 'POST', body: '{}' }))).json()
  assert.ok(JSON.stringify(journal).includes(p3), 'спорный подарок — в журнале админов')
}

// Возврат денег (ROADMAP 5): начать → LAVA подтвердила (или админ сам) → предмет забран
{
  const { settleRefunds } = await import(new URL('../src/shop.ts', import.meta.url).href)
  const buyer = await register('Refundee')
  const boss = await register('RefundBoss')
  const helper = await register('RefundHelper')
  const benv = { ...env, ADMIN_NICKS: 'refundboss' }
  const admin = (op, body, token = boss) => call('POST', `/api/admin/${op}`, { token, body, e: benv })
  assert.equal((await admin('admins', { add: 'RefundHelper' })).status, 200)
  const [a, b] = CATALOG.filter((c) => c.price > 0).slice(8, 10)
  const ownedBy = async (nick) => (await (await call('GET', `/api/cosmetics/${nick}`)).json()).owned
  const buy = async (item) => {
    const id = (await (await call('POST', '/api/shop/buy', { token: buyer, body: { nick: 'Refundee', item } })).json()).paymentId
    setInv(id, { status: 'success' })
    assert.equal((await (await call('GET', `/api/shop/payment/${id}`, { token: buyer })).json()).status, 'succeeded')
    return id
  }
  const p1 = await buy(a.id)
  const p2 = await buy(b.id)
  await call('PUT', '/api/cosmetics/Refundee', { token: buyer, body: { items: [a.id] } })

  // Причина обязательна, вернуть можно только оплаченный счёт
  assert.equal((await admin('payment/refund', { id: p1 })).status, 400)
  assert.equal((await admin('payment/refund', { id: 'no-such-payment-0000000' , reason: 'тест' })).status, 404)
  // Админ (не владелец) может; повторное нажатие — 409, второго возврата нет
  let r = await admin('payment/refund', { id: p1, reason: 'Купил по ошибке' }, helper)
  assert.equal(r.status, 200)
  assert.equal((await r.json()).payment.status, 'refunding')
  assert.equal((await admin('payment/refund', { id: p1, reason: 'ещё раз' })).status, 409)
  // Пока LAVA не подтвердила — предмет у игрока
  assert.deepEqual((await ownedBy('Refundee')).sort(), [a.id, b.id].sort())
  await settleRefunds(benv)
  assert.ok((await ownedBy('Refundee')).includes(a.id))
  // LAVA вернула деньги → крон забирает предмет, снимает его с игрока
  setInv(p1, { status: 'refund' })
  assert.deepEqual(await settleRefunds(benv), { checked: 1, done: 1 })
  assert.deepEqual(await ownedBy('Refundee'), [b.id])
  assert.deepEqual((await (await call('GET', '/api/cosmetics/Refundee')).json()).items, [], 'надетый предмет снят')
  assert.equal((await (await call('GET', `/api/shop/payment/${p1}`, { token: buyer })).json()).status, 'refunded')
  assert.equal((await admin('payment/refund/done', { id: p1 })).status, 200, 'повтор подтверждения ничего не ломает')
  assert.deepEqual(await ownedBy('Refundee'), [b.id])
  const bell = await (await call('POST', '/api/account/notices', { token: buyer })).json()
  assert.match(bell.items[0].text, /возвращены/)

  // Отмена возврата: счёт снова оплачен, предмет на месте
  assert.equal((await admin('payment/refund', { id: p2, reason: 'Спорный' })).status, 200)
  r = await admin('payment/refund/cancel', { id: p2 })
  assert.equal((await r.json()).payment.status, 'succeeded')
  assert.equal((await admin('payment/refund/done', { id: p2 })).status, 409, 'без начатого возврата не подтвердить')
  // LAVA статус не прислала — админ подтверждает сам
  await admin('payment/refund', { id: p2, reason: 'Спорный' })
  r = await admin('payment/refund/done', { id: p2 })
  const done = (await r.json()).payment
  assert.deepEqual([done.status, done.refund.how, done.refund.doneBy], ['refunded', 'manual', 'RefundBoss'])
  assert.deepEqual(await ownedBy('Refundee'), [])

  // Деньги сотрудника возвращает только владелец
  const p3 = (await (await call('POST', '/api/shop/buy', { token: helper, body: { nick: 'RefundHelper', item: a.id } })).json()).paymentId
  setInv(p3, { status: 'success' })
  await call('GET', `/api/shop/payment/${p3}`, { token: helper })
  await admin('admins', { add: 'Refundee' })
  assert.equal((await admin('payment/refund', { id: p3, reason: 'сам себе' }, helper)).status, 403)
  assert.equal((await admin('payment/refund', { id: p3, reason: 'владелец решил' })).status, 200)

  // В журнале — кто начал и кто подтвердил
  const journal = JSON.stringify(await (await hub.fetch(new Request('https://hub/internal/admin/journal', { method: 'POST', body: '{}' }))).json())
  assert.ok(journal.includes('payment/refund') && journal.includes('Купил по ошибке'))
}

// «Деньги» (ROADMAP 35): журнал оплат, фильтры, CSV для «Мой налог», права бухгалтера
{
  const boss = await register('MoneyBoss')
  const acc = await register('Counter')
  const stranger = await register('Stranger')
  const menv = { ...env, ADMIN_NICKS: 'moneyboss' }
  const admin = (op, body = {}, token = boss) => call('POST', `/api/admin/${op}`, { token, body, e: menv })
  // Бухгалтера назначает только владелец; без роли — нельзя
  assert.equal((await admin('money', {}, stranger)).status, 403)
  assert.equal((await admin('admins', { add: 'Counter', role: 'accountant' })).status, 200)
  const me = await (await admin('me', {}, acc)).json()
  assert.deepEqual(me.access, ['money', 'payouts', 'telegram'])

  // Оплаты из блоков выше уже в журнале; возвраты — со статусом refunded
  let m = await (await admin('money', {}, acc)).json()
  assert.ok(m.total >= 5, 'оплаченные счета попали в журнал')
  assert.ok(m.rows.some((r) => r.status === 'refunded' && r.refund.reason === 'Купил по ошибке'))
  assert.ok(m.rows.every((r) => ['succeeded', 'refunding', 'refunded'].includes(r.status)), 'неоплаченных нет')
  assert.ok(m.totals.day.paid > 0 && m.totals.day.refunded > 0)
  assert.equal(m.totals.day.net, m.totals.day.paid - m.totals.day.refunded)
  // Фильтры: только возвраты, только подарки, по нику
  m = await (await admin('money', { status: 'refunds' }, acc)).json()
  assert.ok(m.rows.length >= 2 && m.rows.every((r) => r.status !== 'succeeded'))
  m = await (await admin('money', { gift: 'gift' }, acc)).json()
  assert.ok(m.rows.length > 0 && m.rows.every((r) => r.to))
  m = await (await admin('money', { q: 'refundee' }, acc)).json()
  assert.ok(m.rows.length >= 2 && m.rows.every((r) => r.nick === 'Refundee' || r.nick === 'refundee'))
  m = await (await admin('money', { from: '2000-01-01', to: '2000-01-02' }, acc)).json()
  assert.equal(m.rows.length, 0)

  // CSV: продажи и возвраты — отдельными файлами, «;», BOM
  const sales = (await (await admin('money/csv', { kind: 'sales' }, acc)).json()).csv
  assert.ok(sales.startsWith(String.fromCharCode(0xfeff) + 'Дата оплаты (МСК);Товар;Сумма, ₽'))
  assert.ok(sales.includes('Косметика Hytpotchi «'))
  const refunds = (await (await admin('money/csv', { kind: 'refunds' }, acc)).json()).csv
  assert.ok(refunds.includes('Купил по ошибке'))
  assert.equal(refunds.trim().split(String.fromCharCode(13, 10)).length - 1, (await (await admin('money', { status: 'refunds' }, acc)).json()).rows.filter((r) => r.status === 'refunded').length)

  // Подтянуть старые счета: повтор не плодит дубликатов
  const before = (await (await admin('money', {}, acc)).json()).total
  let cursor
  do {
    const x = await (await admin('money/import', cursor ? { cursor } : {}, acc)).json()
    cursor = x.cursor
  } while (cursor)
  assert.equal((await (await admin('money', {}, acc)).json()).total, before)

  // Бухгалтер может вернуть деньги (владелец узнаёт), но не трогает цены, акции и роли
  assert.equal((await admin('sales', {}, acc)).status, 403)
  assert.equal((await admin('admins', { add: 'Stranger' }, acc)).status, 403)
  assert.equal((await admin('smm/blogger/set', { nick: 'x', percent: 5 }, acc)).status, 403)
}

// Аудит 1.1: один счёт разбирают вебхук LAVA, лаунчер и крон, а KV в другом месте ещё видит «ждёт оплаты».
// Начислять должен один — столб в хабе (payclaim.ts); повтор после сбоя ничего не удваивает
{
  const racer = await register('Racer')
  await register('RaceFriend') // получатель подарка в гонке ниже
  const spent = () => JSON.parse(store.get('badge:racer') ?? '{}').spent ?? 0
  const ownedBy = async (nick) => (await (await call('GET', `/api/cosmetics/${nick}`)).json()).owned
  // Только то, что сейчас продаётся (без снятых с продажи и предметов месяца Plus)
  const pick = (await (await call('GET', '/api/cosmetics/catalog')).json()).items.filter((c) => c.price > 0 && !c.plusOnly && !c.retired).slice(10, 13)
  assert.equal(pick.length, 3)
  const buy = async (body) => (await (await call('POST', '/api/shop/buy', { token: racer, body: { nick: 'Racer', ...body } })).json()).paymentId
  // KV в другом месте: запись счёта ещё старая («ждёт оплаты»), как бы её ни обновили
  const stale = (id) => {
    const snapshot = store.get(`pay:${id}`)
    return { ...env, SKINS: { ...SKINS, async get(k) { return k === `pay:${id}` ? snapshot : SKINS.get(k) } } }
  }
  const poll = (id, e = env) => worker.fetch(new Request(`https://skins.test/api/shop/payment/${id}`, { headers: { authorization: `Bearer ${racer}` } }), e)
  const hookIn = async (id, e) => {
    const raw = JSON.stringify({ order_id: id, status: 'success' })
    return worker.fetch(new Request('https://skins.test/api/shop/lava', { method: 'POST', body: raw, headers: { signature: await lavaSign(raw, 'test_extra') } }), e)
  }

  // Предмет: вебхук, два опроса лаунчера и крон — одновременно и по устаревшей записи
  let id = await buy({ item: pick[0].id })
  setInv(id, { status: 'success' })
  let e = stale(id)
  await Promise.all([hookIn(id, e), poll(id, e), poll(id, e), worker.scheduled({ cron: '*/5 * * * *' }, e)])
  await hookIn(id, e)
  await poll(id, e)
  assert.equal(spent(), pick[0].price, '«Спонсор»: сумма один раз')
  assert.deepEqual((await ownedBy('Racer')).filter((i) => i === pick[0].id), [pick[0].id])
  assert.ok(hubStore.get(`once:sale:${id}`), 'статистика продаж — один раз')
  assert.equal(hubStore.get(`paid:pay:${id}`).state, 'done')
  assert.equal((await (await poll(id)).json()).status, 'succeeded')

  // Plus: та же гонка — подписка продлевается на 30 дней один раз
  id = await buy({ item: 'plus_30d' })
  setInv(id, { status: 'success' })
  e = stale(id)
  await Promise.all([hookIn(id, e), poll(id, e), hookIn(id, e), worker.scheduled({ cron: '*/5 * * * *' }, e)])
  await poll(id, e)
  const plus = JSON.parse(store.get('plus:racer'))
  assert.equal(plus.history.filter((h) => h.orderId === id).length, 1)
  assert.ok(Math.abs(plus.until - Date.now() - 30 * 86_400_000) < 60_000, 'ровно 30 дней')
  const notes = (await (await call('POST', '/api/account/notices', { token: racer, body: {} })).json()).items
  assert.equal(notes.filter((n) => n.text.includes('Plus продлён')).length, 1, 'одно уведомление, а не по одному на каждый обработчик')
  const plusSum = (await (await call('GET', '/api/cosmetics/catalog')).json()).plusPrice
  assert.equal(spent(), pick[0].price + plusSum)

  // Счёт прямо сейчас начисляет другой — не трогаем и отвечаем «ждёт оплаты»
  id = await buy({ item: pick[1].id, to: 'RaceFriend' })
  setInv(id, { status: 'success' })
  const claimNow = async () => (await hub.fetch(new Request('https://hub/internal/admin/pay/claim', { method: 'POST', body: JSON.stringify({ kind: 'pay', orderId: id }) }))).json()
  const held = await claimNow()
  assert.equal(held.go, true)
  assert.equal((await (await poll(id)).json()).status, 'pending')
  assert.ok(!(await ownedBy('RaceFriend')).includes(pick[1].id), 'ничего не выдано')
  // …а тот упал на середине: подарок получателю уже выдан и записан в его историю
  store.set(`pays:racefriend`, JSON.stringify([id]))
  store.set('own:racefriend', JSON.stringify([pick[1].id]))
  // Через 5 минут счёт забирает следующий: подарок остаётся у получателя, дарителю не выдаётся
  hubStore.set(`paid:pay:${id}`, { ...hubStore.get(`paid:pay:${id}`), at: Date.now() - 6 * 60_000 })
  assert.equal((await (await poll(id)).json()).status, 'succeeded')
  assert.deepEqual(await ownedBy('RaceFriend'), [pick[1].id])
  assert.ok(!(await ownedBy('Racer')).includes(pick[1].id), 'даритель подарок не получил')
  assert.equal(JSON.parse(store.get(`pay:${id}`)).gift, 'to')
  const giftSum = JSON.parse(store.get(`pay:${id}`)).sum
  assert.ok(giftSum > 0 && giftSum <= pick[1].price, 'со скидкой Plus')
  assert.equal(spent(), pick[0].price + plusSum + giftSum)
  // Знак упавшего обработчика столб уже не закрывает
  assert.equal((await (await hub.fetch(new Request('https://hub/internal/admin/pay/done', { method: 'POST', body: JSON.stringify({ kind: 'pay', orderId: id, owner: held.owner }) }))).json()).ok, false)

  // Возврат: крон (LAVA подтвердила) и админ («деньги вернул») одновременно — проводит один
  const raceBoss = await register('RaceBoss')
  const aenv = { ...env, ADMIN_NICKS: 'raceboss' }
  const admin = (op, body) => call('POST', `/api/admin/${op}`, { token: raceBoss, body, e: aenv })
  id = await buy({ item: pick[2].id })
  setInv(id, { status: 'success' })
  assert.equal((await (await poll(id)).json()).status, 'succeeded')
  const before = spent()
  assert.equal((await admin('payment/refund', { id, reason: 'гонка возврата' })).status, 200)
  setInv(id, { status: 'refund' })
  const { settleRefunds } = await import(new URL('../src/shop.ts', import.meta.url).href)
  const answers = await Promise.all([settleRefunds(aenv), admin('payment/refund/done', { id }), admin('payment/refund/done', { id })])
  for (const r of answers.slice(1)) assert.ok([200, 409].includes(r.status), `админ: ${r.status}`)
  await admin('payment/refund/done', { id })
  assert.equal(JSON.parse(store.get(`pay:${id}`)).status, 'refunded')
  assert.equal(spent(), before - JSON.parse(store.get(`pay:${id}`)).sum, 'сумма вычтена один раз')
  assert.ok(hubStore.get(`once:refund:${id}`))
  assert.ok(!(await ownedBy('Racer')).includes(pick[2].id))
}

// Бесплатный тариф Cloudflare: списков ключей KV — 1000 в сутки, записей и удалений — по 1000.
// Крон смотрит список счетов, только когда они есть (флаг flag:pend), и не чаще раза в 10 минут
{
  const ops = { list: [], put: [], delete: [] }
  const counted = {
    ...SKINS,
    async list(o) {
      ops.list.push(o.prefix)
      return SKINS.list(o)
    },
    async put(k, v, o) {
      ops.put.push(k)
      return SKINS.put(k, v, o)
    },
    async delete(k) {
      ops.delete.push(k)
      return SKINS.delete(k)
    },
  }
  const cenv = { ...env, SKINS: counted }
  const at = (minute) => worker.scheduled({ cron: '* * * * *', scheduledTime: Date.UTC(2026, 11, 9, 12, minute) }, cenv)
  const pendLists = () => ops.list.filter((p) => p === 'pend:').length
  for (const k of store.keys()) if (k.startsWith('pend:') || k.startsWith('rfd:') || k.startsWith('flag:')) store.delete(k)

  // Сервер только что обновился: флага нет — один раз смотрим список и опускаем флаг
  await at(10)
  assert.equal(pendLists(), 1)
  assert.equal(store.get('flag:pend'), 'idle')
  for (const m of [11, 15, 20, 30, 40]) await at(m)
  assert.equal(pendLists(), 1, 'пустая очередь — без списков')

  // Новый счёт поднимает флаг; второй за 5 минут флаг не переписывает
  const items = CATALOG.filter((c) => c.price > 0).slice(4, 6)
  const ids = []
  ops.put.length = 0
  for (const it of items) ids.push((await (await worker.fetch(new Request('https://skins.test/api/shop/order', { method: 'POST', body: JSON.stringify({ nick: 'Thief', item: it.id }) }), cenv)).json()).paymentId)
  assert.equal(ops.put.filter((k) => k === 'flag:pend').length, 1)
  assert.notEqual(store.get('flag:pend'), 'idle')
  await at(45)
  assert.equal(pendLists(), 1, 'не в ту минуту — ждём')
  await at(50)
  assert.equal(pendLists(), 2)
  // Оплатили — очередь пуста, но флаг поднят недавно: список мог ещё не показать новый счёт
  for (const id of ids) setInv(id, { status: 'success' })
  await at(0)
  assert.equal(pendLists(), 3)
  await at(10)
  assert.equal(pendLists(), 4)
  assert.notEqual(store.get('flag:pend'), 'idle')
  // Давно никто не вставал в очередь — флаг опускается, дальше списков нет
  store.set('flag:pend', String(Date.now() - 11 * 60_000))
  await at(20)
  assert.equal(store.get('flag:pend'), 'idle')
  await at(30)
  await at(40)
  assert.equal(pendLists(), 5)
  // Возвраты: тот же флаг, список — раз в 30 минут
  const rfdLists = () => ops.list.filter((p) => p === 'rfd:').length
  assert.equal(rfdLists(), 1, 'один раз после обновления сервера')
  assert.equal(store.get('flag:rfd'), 'idle')
  await at(30)
  await at(0)
  assert.equal(rfdLists(), 1, 'пустая очередь возвратов — без списков')

  // Регистрация: удаляем старый скин ника, только если он есть (удалений — 1000 в сутки)
  ops.delete.length = 0
  let r = await worker.fetch(new Request('https://skins.test/api/account/register', { method: 'POST', body: JSON.stringify({ nick: 'KvNewbie', password: 'correct horse 42' }) }), cenv)
  assert.equal(r.status, 200)
  assert.deepEqual(ops.delete, [])
  store.set('profile:kvold', '{}')
  r = await worker.fetch(new Request('https://skins.test/api/account/register', { method: 'POST', body: JSON.stringify({ nick: 'KvOld', password: 'correct horse 42' }) }), cenv)
  assert.equal(r.status, 200)
  assert.deepEqual(ops.delete, ['profile:kvold'])
  const newbie = (await r.json()).token

  // Значки списка друзей: у игроков без покупок ничего не записываем
  ops.put.length = 0
  r = await worker.fetch(new Request('https://skins.test/api/badges/of', { method: 'POST', headers: { authorization: `Bearer ${newbie}` }, body: JSON.stringify({ nicks: ['KvNewbie', 'KvOld', 'Steve'] }) }), cenv)
  assert.equal(r.status, 200)
  assert.deepEqual(ops.put.filter((k) => k.startsWith('badge:kv')), [])

  // Мод спрашивает, что надето, снова и снова — повтор из памяти, без чтений KV
  let reads = 0
  const renv = { ...cenv, SKINS: { ...counted, async get(k, t) { reads++; return SKINS.get(k, t) } } }
  const mod = (nick, ua = 'HytpotchiCosmetics/4') => worker.fetch(new Request(`https://skins.test/api/cosmetics/${nick}`, { headers: { 'user-agent': ua } }), renv)
  const first = await (await mod('Thief')).json()
  const used = reads
  assert.ok(used > 0)
  assert.deepEqual(await (await mod('THIEF')).json(), first)
  assert.equal(reads, used, 'второй раз — из памяти')
  await mod('Thief', 'Hytpotchi/2.11.1')
  assert.ok(reads > used, 'лаунчер — всегда свежее')
  // Игрок сменил косметику — его же ответ из памяти сбрасывается
  const wear = first.owned.slice(0, 1)
  assert.equal((await worker.fetch(new Request('https://skins.test/api/cosmetics/Thief', { method: 'PUT', headers: { authorization: `Bearer ${thief}` }, body: JSON.stringify({ items: wear }) }), renv)).status, 200)
  assert.deepEqual((await (await mod('thief')).json()).items, wear)
}

{
  const token=await register('WalletTest')
  const ask=(body)=>call('POST','/api/shop/wallet',{token,body:{attempt:crypto.randomUUID(),...body}})
  const balance=async()=> (await (await ask({action:'balance'})).json()).balance
  assert.equal(await balance(),0)
  assert.equal((await ask({action:'topup',item:'coins',confirm:-10})).status,400)
  const invoice=await (await ask({action:'topup',item:'coins',confirm:2000})).json()
  const check=()=>call('GET','/api/shop/payment/'+invoice.paymentId,{token})
  setInv(invoice.paymentId,{status:'success',amount:1})
  await check()
  assert.equal(await balance(),0)
  setInv(invoice.paymentId,{status:'success',amount:2000})
  await check()
  await check()
  assert.equal(await balance(),2000)
  const {price}=await (await ask({action:'quote',item:paid.id,confirm:0})).json()
  assert.ok(price>0)
  const order={action:'buy',attempt:crypto.randomUUID(),item:paid.id,confirm:price}
  assert.equal((await ask({...order,confirm:price-1})).status,409)
  const sale=await (await ask(order)).json()
  assert.ok(sale.paymentId,JSON.stringify(sale))
  assert.equal((await (await ask(order)).json()).paymentId,sale.paymentId)
  assert.equal(await balance(),2000-price)
  assert.ok(JSON.parse(store.get('own:wallettest')||'[]').includes(paid.id))
  const {startRefund,finishRefund}=await import('../src/shop.ts')
  await startRefund(env,sale.paymentId,'Boss','test return')
  await finishRefund(env,sale.paymentId,'manual','Boss')
  await finishRefund(env,sale.paymentId,'manual','Boss')
  assert.equal(await balance(),2000)
}
globalThis.fetch = realFetch
console.log('shop: все проверки пройдены')
