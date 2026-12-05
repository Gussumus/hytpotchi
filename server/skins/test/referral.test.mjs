// «Пригласи друга» (ROADMAP 22): коды, награды после первого запуска игры, защита от накрутки
import assert from 'node:assert/strict'

const { Hub } = await import(new URL('../src/hub.ts', import.meta.url).href)

const map = new Map()
const storage = {
  map,
  async get(k) {
    const v = map.get(k)
    return v === undefined ? undefined : structuredClone(v)
  },
  async put(k, v) {
    map.set(k, structuredClone(v))
  },
  async delete(k) {
    return map.delete(k)
  },
}
const DAY = 86_400_000
let clock = 10 * DAY
const hub = new Hub(storage, null, () => clock)

const call = async (path, body, token) => {
  const res = await hub.handle(
    new Request(`https://srv.test${path}`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  )
  return { status: res.status, body: await res.json() }
}
const reg = async (nick) => (await call('/api/account/register', { nick, password: 'password-1' })).body.token
const ref = (a, b, t) => call(`/api/referral/${a}`, b, t)
const dev = (n) => n.toString(16).padStart(32, '0')

const alice = await reg('Alice')

// Награды не выбраны — раздел выключен, кода нет
let me = (await ref('me', {}, alice)).body
assert.equal(me.enabled, false)
assert.equal(me.code, null)
assert.equal((await ref('enter', { code: 'ABCDEF' }, alice)).status, 409)

// Админ выбрал награды
const admin = (op, body) => call(`/internal/admin/${op}`, body)
assert.equal((await admin('referral/set', { config: { friend: 'cat_ears', three: 'crown', junk: 1 } })).status, 200)
assert.deepEqual((await admin('referral', {})).body.config, { friend: 'cat_ears', three: 'crown' })

me = (await ref('me', {}, alice)).body
assert.equal(me.enabled, true)
assert.match(me.code, /^[A-HJ-NP-Z2-9]{6}$/)
assert.equal((await ref('me', {}, alice)).body.code, me.code, 'код постоянный')
const code = me.code

// Alice на своём компьютере
await ref('device', { device: dev(1), played: false }, alice)

// Свой код нельзя
assert.equal((await ref('enter', { code }, alice)).status, 400)

// Bob вводит код (с пробелами и строчными), дружба появляется сразу
const bob = await reg('Bob')
assert.equal((await ref('enter', { code: 'zzzzzz' }, bob)).status, 404)
const entered = await ref('enter', { code: ` ${code.slice(0, 3).toLowerCase()}-${code.slice(3)} ` }, bob)
assert.equal(entered.status, 200, JSON.stringify(entered.body))
assert.equal(entered.body.inviter, 'Alice')
assert.equal(entered.body.mine, 'waiting')
assert.equal(entered.body.canEnter, false)
assert.equal((await ref('enter', { code }, bob)).status, 409, 'второй раз нельзя')
const friends = (await call('/api/friends/sync', {}, alice)).body.friends
assert.deepEqual(friends.map((f) => f.nick), ['Bob'])

// Метка без запуска игры — награды нет
let r = (await ref('device', { device: dev(2), played: false }, bob)).body
assert.deepEqual(r, { pending: true, rewarded: false, blocked: false, grants: [] })
// Запустил игру — награда обоим
r = (await ref('device', { device: dev(2), played: true }, bob)).body
assert.equal(r.rewarded, true)
assert.deepEqual(r.grants, [
  { nick: 'Bob', items: ['cat_ears'] },
  { nick: 'Alice', items: ['cat_ears'] },
])
// Повтор ничего не даёт
r = (await ref('device', { device: dev(2), played: true }, bob)).body
assert.equal(r.rewarded, false)
assert.equal(r.pending, false)
assert.equal((await ref('me', {}, bob)).body.mine, 'done')

// Carol — на компьютере Alice: награды нет
const carol = await reg('Carol')
assert.equal((await ref('enter', { code }, carol)).status, 200)
r = (await ref('device', { device: dev(1), played: true }, carol)).body
assert.equal(r.blocked, true)
assert.equal(r.grants.length, 0)
assert.equal((await ref('me', {}, carol)).body.mine, 'blocked')

// Ещё двое на своих компьютерах — у Alice 3 друга, вторая награда
for (const [nick, n] of [['Dave', 4], ['Erin', 5]]) {
  const t = await reg(nick)
  assert.equal((await ref('enter', { code }, t)).status, 200)
  r = (await ref('device', { device: dev(n), played: true }, t)).body
  assert.equal(r.rewarded, true)
}
assert.deepEqual(r.grants[1], { nick: 'Alice', items: ['cat_ears', 'crown'] })
me = (await ref('me', {}, alice)).body
assert.equal(me.done, 3)
assert.deepEqual(
  me.invited.map((i) => [i.nick, !!i.done, i.blocked]),
  [
    ['Bob', true, false],
    ['Carol', false, true],
    ['Dave', true, false],
    ['Erin', true, false],
  ],
)
const notices = (await call('/api/account/notices', {}, alice)).body.items
assert.ok(notices.some((n) => n.text.includes('3-й друг')), JSON.stringify(notices))
const stats = (await admin('referral', {})).body.stats
assert.deepEqual(stats, { entered: 4, rewarded: 3, blocked: 1 })

// Старый аккаунт (больше 7 дней) код не вводит
const old = await reg('Oldie')
clock += 8 * DAY
assert.equal((await ref('enter', { code }, old)).status, 409)
assert.equal((await ref('me', {}, old)).body.canEnter, false)

// Мусор
assert.equal((await ref('device', { device: 'nope', played: true }, old)).status, 400)
assert.equal((await ref('me', {}, null)).status, 401)

console.log('referral: все проверки пройдены')
