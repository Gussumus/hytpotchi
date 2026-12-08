// Тест подписки Plus (ROADMAP 26): покупка, подарок, скидка, предмет месяца, возврат, пробник, голосование, плащ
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
const env = { ...base, LAVA_SHOP_ID: SHOP, LAVA_SECRET_KEY: 'test_secret', LAVA_ADDITIONAL_KEY: 'test_extra', ADMIN_NICKS: 'Boss' }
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
const alex = await register('Alex')
const boss = await register('Boss')
const newbie = await register('Newbie')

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


const P = await import(new URL('../src/plus.ts', import.meta.url).href)
const admin = (op, b = {}) => call('POST', `/api/admin/${op}`, { token: boss, body: b })
const plus = async (op, token, b = {}) => {
  const r = await call('POST', `/api/plus/${op}`, { token, body: b })
  return { status: r.status, body: await r.json() }
}
const DAY = 86_400_000
const paid = CATALOG.filter((c) => c.price > 0 && !c.draft)
const [itemA, itemB, itemC] = paid
const now = Date.now()
const month = P.monthOf(now)

// Без подписки
let r = await plus('me', steve)
assert.equal(r.status, 200)
assert.equal(r.body.active, false)
assert.equal(r.body.price, 499)
assert.equal((await plus('me', null)).status, 401)

// Админ: цена, предмет месяца, плащ
r = await admin('plus/config', { price: 499, discount: 20, month, item: itemC.id })
assert.equal(r.status, 200, JSON.stringify(await r.clone().json()))
assert.equal((await admin('plus/config', { price: 5 })).status, 400, 'слишком дешёво')
assert.equal((await admin('plus/config', { month: '2020-01', item: itemC.id })).status, 400, 'прошлый месяц нельзя')
const capePng = new Uint8Array(64)
capePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
new DataView(capePng.buffer).setUint32(16, 64)
new DataView(capePng.buffer).setUint32(20, 32)
r = await admin('plus/cape', { data: btoa(String.fromCharCode(...capePng)) })
assert.equal(r.status, 200)
assert.ok((await r.json()).config.cape, 'плащ Plus загружен')

// Предмет месяца в магазине не продаётся, в каталоге — «только Plus»
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: itemC.id } })
assert.equal(r.status, 403)
const cat = await (await call('GET', '/api/cosmetics/catalog')).json()
assert.equal(cat.items.find((i) => i.id === itemC.id).plusOnly, true)
assert.equal(cat.plusPrice, 499)

// Покупка Plus: счёт 499 ₽, после оплаты — 30 дней и предмет месяца
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: 'plus_30d' } })
assert.equal(r.status, 200, JSON.stringify(await r.clone().json()))
const order1 = (await r.json()).paymentId
assert.equal(lavaInv.get(order1).amount, 499)
setInv(order1, { status: 'success' })
r = await call('GET', `/api/shop/payment/${order1}`, { token: steve })
assert.equal((await r.json()).status, 'succeeded')
r = await plus('me', steve)
assert.equal(r.body.active, true)
assert.ok(Math.abs(r.body.until - (now + 30 * DAY)) < 60_000, '30 дней')
assert.equal(r.body.monthItem, itemC.id)
let own = JSON.parse(store.get('own:steve') ?? '[]')
assert.ok(own.includes(itemC.id), 'предмет месяца выдан')
// Повторная проверка счёта не продлевает второй раз
await call('GET', `/api/shop/payment/${order1}`, { token: steve })
assert.ok(Math.abs((await plus('me', steve)).body.until - (now + 30 * DAY)) < 60_000)

// Продление раньше срока не сгорает: +30 к сроку
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: 'plus_30d' } })
const order2 = (await r.json()).paymentId
setInv(order2, { status: 'success' })
await call('GET', `/api/shop/payment/${order2}`, { token: steve })
assert.ok(Math.abs((await plus('me', steve)).body.until - (now + 60 * DAY)) < 60_000, '60 дней')

// Скидка подписчика: −20% (акций нет)
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: itemA.id } })
const orderA = (await r.json()).paymentId
assert.equal(lavaInv.get(orderA).amount, Math.max(1, Math.round(itemA.price * 0.8)))
r = await call('POST', '/api/shop/buy', { token: alex, body: { nick: 'Alex', item: itemA.id } })
assert.equal(lavaInv.get((await r.json()).paymentId).amount, itemA.price, 'без Plus — полная цена')

// Значок и золотой ник
r = await call('POST', '/api/badges/of', { token: alex, body: { nicks: ['Steve', 'Alex'] } })
assert.deepEqual((await r.json()).plus, ['Steve'])

// Плащ Plus — в профиле для игры и на сайте; «мой плащ» — свой (его нет)
store.set('profile:steve', JSON.stringify({ username: 'Steve', model: 'default', hash: 'a'.repeat(64) }))
let prof = await (await call('GET', '/Steve.json')).json()
assert.ok(prof.cape, 'плащ Plus в игре')
assert.equal((await plus('cape', steve, { mode: 'own' })).status, 200)
prof = await (await call('GET', '/Steve.json')).json()
assert.equal(prof.cape, undefined, 'выбрал свой плащ — его нет')
await plus('cape', steve, { mode: 'plus' })

// Красивый профиль на сайте
assert.equal((await plus('profile', steve, { bg: 'aurora', caption: 'Строю <замки>' })).status, 200)
const site = await (await call('GET', '/api/profile/Steve')).json()
assert.deepEqual(site.plus, { bg: 'aurora', caption: 'Строю замки' })
assert.equal((await plus('profile', alex, { bg: 'aurora', caption: '' })).status, 403, 'без Plus — нельзя')
assert.equal((await plus('profile', steve, { bg: 'nope' })).status, 400)

// Подарок Plus другу
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: 'plus_30d', to: 'Alex' } })
assert.equal(r.status, 200, JSON.stringify(await r.clone().json()))
const giftOrder = (await r.json()).paymentId
setInv(giftOrder, { status: 'success' })
await call('GET', `/api/shop/payment/${giftOrder}`, { token: steve })
r = await plus('me', alex)
assert.equal(r.body.active, true, 'получателю — подписка')
assert.ok(Math.abs((await plus('me', steve)).body.until - (now + 60 * DAY)) < 60_000, 'дарителю не продлили')

// Возврат за подарок: подписка получателя укорачивается, предмет месяца остаётся
assert.equal((await admin('payment/refund', { id: giftOrder, reason: 'ошибся' })).status, 200)
assert.equal((await admin('payment/refund/done', { id: giftOrder })).status, 200)
r = await plus('me', alex)
assert.equal(r.body.active, false, 'после возврата Plus у Alex закончился')
assert.ok(JSON.parse(store.get('own:alex') ?? '[]').includes(itemC.id), 'предмет месяца остался')

// Пробник: подписчик дарит раз в месяц тем, у кого Plus не было; принимают с меткой компьютера
r = await plus('trial', steve, { to: 'Alex' })
assert.equal(r.status, 409, 'у Alex уже был Plus')
r = await plus('trial', steve, { to: 'Newbie' })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.trial.canGive, false)
assert.equal((await plus('trial', steve, { to: 'Boss' })).status, 409, 'второй в месяце — нельзя')
assert.equal((await plus('trial', alex, { to: 'Boss' })).status, 403, 'без оплаченного Plus — нельзя')
r = await plus('me', newbie)
assert.equal(r.body.trial.pending.from, 'Steve')
assert.equal((await plus('claim', newbie, {})).status, 400, 'без метки компьютера')
const device = 'ab'.repeat(16)
r = await plus('claim', newbie, { device })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.active, true)
assert.equal(r.body.trialOnly, true, 'пробник — без предмета месяца')
assert.ok(!JSON.parse(store.get('own:newbie') ?? '[]').includes(itemC.id))
// Тот же компьютер — второй пробник нельзя
await P.giveTrial(env, 'Steve', 'Boss', now + 40 * DAY)
r = await plus('claim', boss, { device })
assert.equal(r.status, 409)

// Голосование за предмет следующего месяца: последние 14 дней месяца, только подписчики
const next = P.nextMonth(month)
assert.equal((await admin('plus/config', { month: next, options: [itemA.id, itemB.id] })).status, 200)
const d = new Date(now + 3 * 3_600_000)
const lastDay = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 9) - 3 * 3_600_000
const early = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 2, 9) - 3 * 3_600_000
await assert.rejects(P.votePlus(env, 'Steve', itemA.id, early), /две недели/)
if (P.monthOf(lastDay) === month) {
  await P.votePlus(env, 'Steve', itemB.id, lastDay)
  await assert.rejects(P.votePlus(env, 'Alex', itemB.id, lastDay), /подписчики/)
  assert.equal(P.monthItemFor(await P.plusConfig(env), next), itemB.id, 'победитель голосования — предмет месяца')
}

// Напоминание за 3 дня и в последний день — один раз
const notes = []
const sendTo = async (n, t) => { notes.push([n, t]) }
const steveUntil = (await P.plusRecord(env, 'Steve')).until
await P.plusReminders(env, sendTo, steveUntil - 2 * DAY)
await P.plusReminders(env, sendTo, steveUntil - 2 * DAY + 3_600_000)
assert.equal(notes.filter(([n]) => n === 'steve').length, 1)
await P.plusReminders(env, sendTo, steveUntil - 3_600_000)
assert.equal(notes.filter(([n]) => n === 'steve').length, 2)

// Админка: список, выдача дней
r = await admin('plus/grant', { nick: 'Alex', days: 7 })
assert.equal(r.status, 200)
r = await (await admin('plus')).json()
assert.ok(r.subs.some((s) => s.nick === 'alex' && s.active))
assert.ok(r.stats.active >= 2)
assert.ok(r.income.month >= 499)
assert.equal((await call('POST', '/api/admin/plus', { token: alex, body: {} })).status, 403)

// Оплачено наперёд: игрок не заходил весь следующий месяц — предмет того месяца всё равно положен
{
  const { owned } = await import(new URL('../src/shop.ts', import.meta.url).href)
  const t0 = Date.UTC(2031, 0, 25, 12) // 25 января (МСК)
  const [ja, fe] = ['2031-01', '2031-02']
  const free = paid.filter((c) => !(r.months ?? []).some((m) => m.item === c.id)).slice(-2)
  const cfg = JSON.parse((await env.SKINS.get('plus:config')) ?? '{}')
  cfg.monthItems = { ...(cfg.monthItems ?? {}), [ja]: free[0].id, [fe]: free[1].id }
  await env.SKINS.put('plus:config', JSON.stringify(cfg))
  await P.extendPlus(env, 'Latecomer', 30, { kind: 'paid', orderId: 'late-1' }, t0)
  assert.ok((await owned(env, 'Latecomer')).includes(free[0].id), 'январский предмет — сразу')
  assert.ok(!(await owned(env, 'Latecomer')).includes(free[1].id), 'февральский — ещё рано')
  // Вошёл только в марте, когда подписка уже кончилась
  const rec = await P.ensureMonth(env, 'Latecomer', Date.UTC(2031, 2, 10))
  assert.deepEqual(rec.months, [ja, fe])
  assert.ok((await owned(env, 'Latecomer')).includes(free[1].id), 'февральский предмет выдан задним числом')
  // Возврат сразу после покупки: февраль не засчитывается
  await P.extendPlus(env, 'Refunded', 30, { kind: 'paid', orderId: 'ref-1' }, t0)
  await P.shortenPlus(env, 'Refunded', 30, 'ref-1', t0 + 3_600_000)
  assert.deepEqual((await P.ensureMonth(env, 'Refunded', Date.UTC(2031, 2, 10))).months, [ja])
  // Пробник месяцев не даёт
  await P.extendPlus(env, 'Trialist', 3, { kind: 'trial' }, t0)
  assert.deepEqual((await P.ensureMonth(env, 'Trialist', Date.UTC(2031, 2, 10))).months, [])
}

globalThis.fetch = realFetch
console.log('plus: все проверки пройдены')
