// 3D-модельеры: процент с продаж их предметов и выплаты (makers.ts)
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const M = await import(new URL('../src/makers.ts', import.meta.url).href)
const C = await import(new URL('../src/cosmetics-custom.ts', import.meta.url).href)

// ---------- Доли в счёте ----------
assert.deepEqual(M.makerShares(['a', 'b'], 150, { a: 'anna' }, { a: 100, b: 50 }), [{ nick: 'anna', item: 'a', rub: 100 }])
assert.deepEqual(M.makerShares(['a'], 0, { a: 'anna' }, { a: 100 }), [])
assert.deepEqual(M.makerShares(['x'], 99, {}, { x: 99 }), [])

// ---------- Сервер целиком ----------
const store = new Map()
const SKINS = {
  async get(k) {
    return store.get(k) ?? null
  },
  async put(k, v) {
    store.set(k, v)
  },
  async delete(k) {
    store.delete(k)
  },
  async list({ prefix = '' } = {}) {
    return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }
  },
}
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
const env = { SKINS, FRIENDS: { idFromName: (n) => n, get: () => hub }, ADMIN_NICKS: 'Boss' }

const sent = []
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (!url.startsWith('https://api.telegram.org/')) return new Response('', { status: 503 })
  const method = url.split('/').pop().split('?')[0]
  const body = init.body ? JSON.parse(init.body) : {}
  if (method === 'sendMessage') sent.push(body)
  if (method === 'getMe') return Response.json({ ok: true, result: { username: 'hyt_bot' } })
  if (method === 'getFile') return Response.json({ ok: true, result: { file_path: 'photos/x.jpg' } })
  return Response.json({ ok: true, result: true })
}

const call = async (method, path, { body, token, headers = {} } = {}) => {
  const r = await worker.fetch(
    new Request(`https://skins.test${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'cf-connecting-ip': '5.6.7.8', ...headers },
    }),
    env,
  )
  const text = await r.text()
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = text
  }
  return { status: r.status, body: parsed }
}
const register = async (nick) => (await call('POST', '/api/account/register', { body: { nick, password: 'correct horse 42' } })).body.token


const boss = await register('Boss')
const mod = await register('Modeler')
const acc = await register('Counter')
const admin = (op, body = {}, token = boss) => call('POST', `/api/admin/${op}`, { token, body })
assert.equal((await admin('admins', { add: 'Modeler', role: 'modeler' })).status, 200)
assert.equal((await admin('admins', { add: 'Counter', role: 'accountant' })).status, 200)
assert.deepEqual((await admin('me', {}, acc)).body.access, ['money', 'payouts', 'telegram'])

// Процент задаёт только владелец
assert.equal((await admin('makers/percent', { nick: 'Modeler', percent: 25 }, acc)).status, 403)
assert.equal((await admin('makers/percent', { nick: 'Modeler', percent: 25 }, mod)).status, 403)
assert.equal((await admin('makers/percent', { nick: 'Modeler', percent: 120 })).status, 400)
assert.equal((await admin('makers/percent', { nick: 'Modeler', percent: 25 })).status, 200)

// Автор опубликованной модели — для долей; черновики не считаются
await SKINS.put('models:index', JSON.stringify([
  { id: 'u_modeler_hat', name: 'Шляпа', slot: 'head', price: 100, parts: [], rev: 1, files: [], by: 'modeler', at: 1, author: 'modeler' },
  { id: 'u_modeler_wip', name: 'Черновик', slot: 'head', price: 50, parts: [], rev: 1, files: [], by: 'modeler', at: 1, author: 'modeler', status: 'draft' },
]))
const { authors, prices } = await C.modelAuthors(env)
assert.deepEqual(authors, { u_modeler_hat: 'modeler' })
assert.equal(prices.u_modeler_hat, 100)

// Оплата: 25% от 100 ₽ = 25 ₽ (2500 коп.), повтор того же счёта не начисляет второй раз
const sale = (orderId, sum) =>
  hub.fetch(new Request('https://hub/internal/admin/sale', { method: 'POST', body: JSON.stringify({ items: ['u_modeler_hat'], sum, nick: 'player', orderId, makers: M.makerShares(['u_modeler_hat'], sum, authors, prices) }) }))
await sale('o1', 100)
await sale('o1', 100)
let me = (await admin('makers/me', {}, mod)).body.maker
assert.equal(me.earned, 2500)
assert.equal(me.sales, 1)

// Возврат денег снимает начисление
await sale('o2', 100)
await hub.fetch(new Request('https://hub/internal/admin/refund', { method: 'POST', body: JSON.stringify({ orderId: 'o2', sum: 100 }) }))
me = (await admin('makers/me', {}, mod)).body.maker
assert.equal(me.earned, 2500)

// Выплаты: бухгалтер и владелец, не больше начисленного; модельер сам — нет
assert.equal((await admin('makers/payout', { nick: 'Modeler', sum: 30 }, acc)).status, 400)
assert.equal((await admin('makers/payout', { nick: 'Modeler', sum: 10 }, mod)).status, 403)
assert.equal((await admin('makers/payout', { nick: 'Modeler', sum: 10, note: 'карта' }, acc)).status, 200)
const list = (await admin('makers', {}, acc)).body.makers
assert.equal(list[0].paid, 1000)
assert.equal(list[0].payouts[0].note, 'карта')
// Чужие начисления модельеру не видны
assert.equal((await admin('makers', {}, mod)).status, 403)

globalThis.fetch = realFetch
console.log('makers: все проверки пройдены')
