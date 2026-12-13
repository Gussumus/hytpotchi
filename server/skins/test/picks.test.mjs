// «Рекомендуем» (ROADMAP 12): подборка модпаков — правят владелец и админы, читают все
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)

const store = new Map()
let kvPuts = 0
const SKINS = {
  async get(k) {
    return store.get(k) ?? null
  },
  async put(k, v) {
    kvPuts++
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
    },
  },
  {},
)
const env = { SKINS, FRIENDS: { idFromName: (n) => n, get: () => hub }, ADMIN_NICKS: 'Boss' }

const call = async (method, path, { body, token } = {}) => {
  const r = await worker.fetch(
    new Request(`https://skins.test${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'cf-connecting-ip': '5.6.7.8' },
    }),
    env,
  )
  return { status: r.status, body: await r.json() }
}
const register = async (nick) => (await call('POST', '/api/account/register', { body: { nick, password: 'correct horse 42' } })).body.token
const boss = await register('Boss')
const helper = await register('Helper')
const support = await register('Support')
const player = await register('Player')
const admin = (op, body = {}, token = boss) => call('POST', `/api/admin/${op}`, { token, body })
assert.equal((await admin('admins', { add: 'Helper', role: 'admin' })).status, 200)
assert.equal((await admin('admins', { add: 'Support', role: 'support' })).status, 200)

const pack = (n, extra = {}) => ({ projectId: `AAAAAAA${n}`, title: `Сборка ${n}`, description: 'Описание', icon: '', ...extra })

// Пусто по умолчанию, раздел открыт всем
assert.deepEqual((await call('GET', '/cosmetics/picks/list.json')).body, { picks: [] })

// Права: админ — да, поддержка и игрок — нет
assert.ok((await admin('me', {}, helper)).body.access.includes('picks'))
assert.ok(!(await admin('me', {}, support)).body.access.includes('picks'))
for (const token of [support, player]) {
  assert.equal((await admin('picks', {}, token)).status, 403)
  assert.equal((await admin('picks/save', { picks: [pack(1)] }, token)).status, 403)
}

// Сохранить и прочитать; порядок сохраняется, чужой адрес значка отбрасывается
const icon = 'https://cdn.modrinth.com/data/AAAAAAA2/icon.png'
let r = await admin('picks/save', { picks: [pack(2, { icon }), pack(1, { icon: 'https://evil.example/x.png' })] }, helper)
assert.equal(r.status, 200, JSON.stringify(r.body))
r = await call('GET', '/cosmetics/picks/list.json')
assert.deepEqual(r.body.picks.map((p) => [p.projectId, p.icon]), [['AAAAAAA2', icon], ['AAAAAAA1', '']])

// Ограничения: не больше 6, без повторов, верный id, есть название
const six = [1, 2, 3, 4, 5, 6].map((n) => pack(n))
assert.equal((await admin('picks/save', { picks: six })).status, 200)
for (const [bad, why] of [
  [[...six, pack(7)], 'семь сборок'],
  [[pack(1), pack(1)], 'повтор'],
  [[pack(1, { projectId: '../x' })], 'id'],
  [[pack(1, { title: '  ' })], 'без названия'],
  ['нет', 'не список'],
]) {
  assert.equal((await admin('picks/save', { picks: bad })).status, 400, why)
}
assert.equal((await call('GET', '/cosmetics/picks/list.json')).body.picks.length, 6, 'ошибка не меняет список')

// Изменение попадает в журнал; в KV подборка ничего не пишет
const journal = (await admin('journal')).body
assert.ok(JSON.stringify(journal).includes('picks/save'))
const before = kvPuts
await admin('picks/save', { picks: [] })
assert.equal(kvPuts, before, 'без записей в KV')

console.log('picks: все проверки пройдены')
