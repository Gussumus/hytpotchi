// Личные заказы 3D-косметики (ROADMAP 42): шаги заказа, отмена по правилам, выдача только заказчику, 20% модельеру
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const { Orders, playerMayCancel } = await import(new URL('../src/orders.ts', import.meta.url).href)

/** KV в памяти: get/put/delete/list (как у Cloudflare) */
const kvMock = (map) => ({
  async get(k, type) {
    const v = map.get(k)
    if (v === undefined) return null
    if (type === 'arrayBuffer') return typeof v === 'string' ? new TextEncoder().encode(v).buffer : v
    return typeof v === 'string' ? v : new TextDecoder().decode(v)
  },
  async put(k, v) {
    map.set(k, v)
  },
  async delete(k) {
    map.delete(k)
  },
  async list({ prefix = '' } = {}) {
    return { keys: [...map.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }
  },
})
const store = new Map()
const SKINS = kvMock(store)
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
      async list({ prefix }) {
        return new Map([...hubStore].filter(([k]) => k.startsWith(prefix)))
      },
    },
  },
  {},
)
const env = {
  SKINS,
  FRIENDS: { idFromName: (n) => n, get: () => hub },
  ADMIN_NICKS: 'Boss',
}
const call = async (method, path, { body, token, raw } = {}) => {
  const r = await worker.fetch(
    new Request(`https://skins.test${path}`, {
      method,
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'cf-connecting-ip': '1.2.3.4' },
    }),
    env,
  )
  return { status: r.status, body: await r.json().catch(() => null) }
}
const register = async (nick) => (await call('POST', '/api/account/register', { body: { nick, password: 'correct horse 42' } })).body.token
const boss = await register('Boss')
const helper = await register('Helper')
const player = await register('Player')

const artist = await register('Artist')
const other = await register('Other')
const admin = (op, body = {}, token = boss) => call('POST', `/api/admin/${op}`, { token, body })
const order = (op, body = {}, token = player) => call('POST', `/api/orders/${op}`, { token, body })
await admin('admins', { add: 'Artist', role: 'modeler' })

const request = { terms: 1, type: 'hat', desc: 'Шляпа в виде чайника с паром', links: ['https://example.test/ref.png'], exclusive: true }

// Заявка: только с аккаунтом, с принятыми условиями и понятными ссылками
assert.notEqual((await call('POST', '/api/orders/create', { body: request })).status, 200)
assert.equal((await order('create', { ...request, terms: undefined })).status, 400)
assert.equal((await order('create', { ...request, links: ['javascript:alert(1)'] })).status, 400)
let r = await order('create', request)
assert.equal(r.status, 200, JSON.stringify(r.body))
const id = r.body.order.id
assert.equal((await order('create', request)).status, 400, 'один открытый заказ')
assert.deepEqual((await order('mine', {}, other)).body.orders, [], 'чужие заказы не видны')
assert.equal((await order('cancel', { id }, other)).status, 404)

// Админка: заказы видят и ведут только владелец и админы
assert.equal((await admin('orders', {}, artist)).status, 403)
assert.equal((await admin('orders/update', { id, action: 'paid' }, artist)).status, 403)
assert.equal((await admin('orders')).body.orders[0].nick, 'Player')

// Цена → согласие → оплата → работа
assert.equal((await admin('orders/update', { id, action: 'paid' })).status, 400, 'оплата до согласия')
assert.equal((await admin('orders/update', { id, action: 'price', price: 799 })).status, 200)
assert.equal((await order('accept', { id, price: 399 })).status, 400, 'согласие на чужую цену')
assert.equal((await order('accept', { id, price: 799 })).body.order.status, 'agreed')
r = await admin('orders/update', { id, action: 'paid' })
assert.equal(r.body.order.status, 'work')
assert.equal(r.body.order.paid, 799)
assert.ok(r.body.order.deadline - r.body.order.paidAt === 14 * 86_400_000)

// Черновик модельера
const tri = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
const model = {
  id: 'u_teapot',
  name: 'Чайник',
  slot: 'head',
  price: 100,
  parts: [{ bone: 'head', file: 'mesh.json' }],
  files: { 'mesh.json': { format: 1, textures: [], groups: [{ texture: -1, v: [...tri, ...tri, ...tri], i: [0, 1, 2] }] } },
}
r = await admin('models/save', model, artist)
assert.equal(r.status, 200, JSON.stringify(r.body))

// Правки: первая бесплатно, вторая +200 ₽ и требует доплаты; «не прошёл нашу проверку» — не в счёт
await admin('orders/update', { id, action: 'review' })
assert.equal((await order('cancel', { id })).status, 400, 'после черновика без возврата')
r = await admin('orders/update', { id, action: 'revise', ours: true })
assert.deepEqual([r.body.order.edits, r.body.order.price], [0, 799])
await admin('orders/update', { id, action: 'review' })
r = await admin('orders/update', { id, action: 'revise' })
assert.deepEqual([r.body.order.edits, r.body.order.price], [1, 799])
assert.equal((await order('cancel', { id })).status, 400, 'черновик уже был — без возврата')
await admin('orders/update', { id, action: 'review' })
r = await admin('orders/update', { id, action: 'revise' })
assert.deepEqual([r.body.order.edits, r.body.order.price], [2, 999])
assert.equal((await admin('orders/deliver', { id, item: 'u_teapot' })).status, 400, 'без доплаты не выдаём')
assert.equal((await admin('orders/update', { id, action: 'paid' })).body.order.paid, 999)

// Выдача: в магазине предмета нет, у заказчика есть, модельеру 20% и без бесплатной копии
r = await admin('orders/deliver', { id, item: 'u_teapot' })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.order.status, 'done')
const catalog = (await call('GET', '/api/cosmetics/catalog')).body.items
assert.ok(!catalog.some((c) => c.id === 'u_teapot'), 'в магазине нет')
const has = async (nick) => (await admin('cosmetics', { nick })).body.owned.includes('u_teapot')
assert.ok(await has('Player'))
assert.ok(!(await has('Artist')))
const maker = (await admin('makers/me', {}, artist)).body.maker
assert.equal(maker.earned, Math.floor(999 * 20), '20% в копейках')
assert.equal((await admin('orders/deliver', { id, item: 'u_teapot' })).status, 400, 'второй раз не выдаётся и не начисляется')

// Эксклюзив: не продать, не подарить, не выдать другому
assert.equal((await call('POST', '/api/shop/buy', { token: other, body: { nick: 'Other', item: 'u_teapot' } })).status >= 400, true)
assert.equal((await admin('models/state', { id: 'u_teapot', state: 'sale' })).status, 400)
assert.equal((await admin('gift/run', { item: 'u_teapot', nicks: ['Other'] })).status, 400)
assert.equal((await admin('cosmetics', { nick: 'Other', grant: ['u_teapot'] })).status, 400)

assert.equal((await admin('events/prizes/set', { items: ['u_teapot'] })).status, 400)
assert.equal((await admin('plus/config', { month: new Date().toISOString().slice(0, 7), item: 'u_teapot' })).body.error, 'Эксклюзивный личный заказ не может быть предметом Plus')

// Отмена до черновика: возврат полный, админ отмечает, что вернул
r = await order('create', { ...request, exclusive: false }, other)
const second = r.body.order.id
await admin('orders/update', { id: second, action: 'price', price: 399 })
await order('accept', { id: second, price: 399 }, other)
await admin('orders/update', { id: second, action: 'paid' })
r = await order('cancel', { id: second }, other)
assert.deepEqual([r.body.order.status, r.body.order.refund], ['cancelled', 399])
assert.equal((await admin('orders/update', { id: second, action: 'refunded' })).body.order.refunded, true)

// Срок прошёл — можно забрать деньги даже после черновика
assert.equal(playerMayCancel({ status: 'review', edits: 1, deadline: 1000 }, 2000), true)
assert.equal(playerMayCancel({ status: 'review', edits: 1, deadline: 3000 }, 2000), false)
assert.equal(playerMayCancel({ status: 'done', edits: 0 }, 2000), false)

// Не больше трёх заявок в сутки
const mem = new Map()
const orders = new Orders({ get: async (k) => mem.get(k), put: async (k, v) => void mem.set(k, v), delete: async (k) => mem.delete(k) }, () => 1000)
for (let i = 0; i < 3; i++) {
  const o = await orders.create({ id: 'u1', nick: 'A' }, request)
  await orders.cancel('u1', o.id)
}
await assert.rejects(orders.create({ id: 'u1', nick: 'A' }, request), /за сутки/)

console.log('OK: личные заказы')
