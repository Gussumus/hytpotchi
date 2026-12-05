// Тест привязки лицензии Minecraft (Microsoft) к аккаунтам Hytpotchi. Mojang подменяем.
import assert from 'node:assert/strict'

const { Hub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const { moveNickData } = await import(new URL('../src/admin-routes.ts', import.meta.url).href)

function memoryStorage() {
  const map = new Map()
  return {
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
}

// Лицензии: токен → профиль. Ник у Mojang ищется без учёта регистра
const uuid = (n) => n.toString(16).padStart(32, '0')
const licenses = new Map([
  ['mc-token-steve-0000000000', { id: uuid(1), name: 'Steve' }],
  ['mc-token-alex-00000000000', { id: uuid(2), name: 'Alex' }],
  ['mc-token-taken-0000000000', { id: uuid(3), name: 'Taken' }],
  ['mc-token-bob-000000000000', { id: uuid(4), name: 'BobLicense' }],
])
const mojang = {
  async profile(token) {
    return licenses.get(token) ?? null
  },
  async byName(nick) {
    return [...licenses.values()].find((p) => p.name.toLowerCase() === nick.toLowerCase()) ?? null
  },
}

const storage = memoryStorage()
const hub = new Hub(storage, null, () => 1_000_000, null, null, mojang)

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
const acc = (a, b, t) => call(`/api/account/${a}`, b, t)
const admin = (op, b, t) => call(`/internal/admin/${op}`, b, t)
const fr = (a, b, t) => call(`/api/friends/${a}`, b, t)

// ---------- Токену Minecraft без проверки не верим ----------
assert.equal((await acc('microsoft', {})).status, 400)
assert.equal((await acc('microsoft', { mcToken: 'fake-token-000000000000' })).status, 401)

// ---------- Автоматический вход: ник свободен → новый аккаунт без пароля ----------
let r = await acc('microsoft', { mcToken: 'mc-token-steve-0000000000' })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.created, true)
assert.deepEqual(r.body.user, { id: r.body.user.id, nick: 'Steve', microsoft: true, password: false, aliases: [] })
const steveId = r.body.user.id
const S1 = r.body.token
// Повторный вход — тот же аккаунт
r = await acc('microsoft', { mcToken: 'mc-token-steve-0000000000' })
assert.equal(r.body.created, false)
assert.equal(r.body.user.id, steveId)
// Ник лицензии занят — зарегистрироваться под ним нельзя
assert.equal((await acc('register', { nick: 'steve', password: 'password-1' })).status, 409)
// Без пароля войти паролем нельзя (и пустым тоже)
assert.equal((await acc('login', { nick: 'Steve', password: '' })).status, 401)
assert.equal((await acc('recover', { nick: 'Steve', recovery: '', password: 'password-1' })).status, 401)
// Пароль можно задать без старого — потом входить и паролем
assert.equal((await acc('password', { password: 'steve-pass-1' }, S1)).status, 200)
assert.equal((await acc('login', { nick: 'Steve', password: 'steve-pass-1' })).status, 200)
assert.equal((await acc('me', {}, S1)).body.user.password, true)
// Теперь пароль есть — для смены нужен старый
assert.equal((await acc('password', { password: 'steve-pass-2' }, S1)).status, 403)

// ---------- Ник лицензии занят чужим аккаунтом → 409, решает админ ----------
const taken = await acc('register', { nick: 'Taken', password: 'password-1' })
r = await acc('microsoft', { mcToken: 'mc-token-taken-0000000000' })
assert.equal(r.status, 409)
assert.match(r.body.error, /занят/)
// Такой игрок может написать в поддержку по токену Minecraft
r = await admin('support/send', { text: 'Мой ник занят', mcToken: 'mc-token-taken-0000000000' })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.thread.userId, `ms-${uuid(3)}`)
assert.equal(r.body.thread.nick, 'Taken')
r = await admin('support/status', { admins: [], mcToken: 'mc-token-taken-0000000000' })
assert.equal(r.body.thread.messages.length, 1)
assert.equal((await admin('support/send', { text: 'x', mcToken: 'fake-token-000000000000' })).status, 401)
assert.equal((await admin('support/send', { text: 'x' })).status, 401)

// Админ, вариант 1: аккаунт чужой — переименовать его, ник освобождается для лицензии
assert.equal((await admin('player/rename', { nick: 'Taken', to: 'Steve' })).status, 409, 'новый ник занят')
r = await admin('player/rename', { nick: 'Taken', to: 'Taken_old' })
assert.deepEqual(r.body, { from: 'Taken', to: 'Taken_old' })
assert.equal((await acc('login', { nick: 'Taken_old', password: 'password-1' })).body.user.id, taken.body.user.id)
assert.equal((await acc('login', { nick: 'Taken', password: 'password-1' })).status, 401)
r = await acc('microsoft', { mcToken: 'mc-token-taken-0000000000' })
assert.equal(r.status, 200)
assert.equal(r.body.created, true)
assert.notEqual(r.body.user.id, taken.body.user.id)

// Админ, вариант 2: аккаунт его — привязать лицензию к нему
const alexAcc = await acc('register', { nick: 'Alex', password: 'password-1' })
assert.equal((await acc('microsoft', { mcToken: 'mc-token-alex-00000000000' })).status, 409)
r = await admin('player/link-microsoft', { nick: 'Alex' })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.microsoft, true)
r = await acc('microsoft', { mcToken: 'mc-token-alex-00000000000' })
assert.equal(r.status, 200)
assert.equal(r.body.user.id, alexAcc.body.user.id, 'вход лицензией — в его старый аккаунт')
assert.equal((await admin('player/link-microsoft', { nick: 'Nobody' })).status, 404)

// ---------- Ручная привязка лицензии к своему аккаунту с другим ником ----------
const bob = await acc('register', { nick: 'Bob', password: 'password-1' })
const B = bob.body.token
// Сначала лаунчер уже успел создать автоаккаунт лицензии
const auto = await acc('microsoft', { mcToken: 'mc-token-bob-000000000000' })
assert.equal(auto.body.created, true)
// У автоаккаунта уже есть друг Carol и входящая заявка от Dave
const C = (await acc('register', { nick: 'Carol', password: 'password-1' })).body.token
const D = (await acc('register', { nick: 'Dave', password: 'password-1' })).body.token
const autoId = auto.body.user.id
await fr('request', { nick: 'BobLicense' }, C)
assert.equal((await fr('request', { nick: 'Carol' }, auto.body.token)).body.accepted, true)
await fr('request', { nick: 'BobLicense' }, D)
assert.equal((await fr('sync', {}, D)).body.outgoing.length, 1)
r = await acc('link-microsoft', { mcToken: 'mc-token-bob-000000000000' }, B)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.user.microsoft, true)
// Автоаккаунт переехал: его сеанс вышел, ник лицензии закреплён за Bob, вход лицензией — в Bob
assert.equal((await acc('me', {}, auto.body.token)).status, 401)
// Друзья автоаккаунта перешли к Bob, ссылок на удалённый id не осталось
const carolView = (await fr('sync', {}, C)).body
assert.deepEqual(carolView.friends.map((f) => f.nick), ['Bob'])
assert.deepEqual((await fr('sync', {}, B)).body.friends.map((f) => f.nick), ['Carol'])
assert.equal((await fr('sync', {}, D)).body.outgoing.length, 0, 'заявка удалённому аккаунту убрана')
for (const key of [`f:${autoId}`, `req:${autoId}`, `out:${autoId}`, `p:${autoId}`]) assert.ok(!storage.map.has(key), key)
assert.equal((await acc('register', { nick: 'BobLicense', password: 'password-1' })).status, 409)
r = await acc('microsoft', { mcToken: 'mc-token-bob-000000000000' })
assert.equal(r.body.user.id, bob.body.user.id)
assert.equal((await admin('player', { nick: 'BobLicense' })).body.nick, 'Bob')
assert.deepEqual(r.body.user.aliases, ['BobLicense'], 'ник лицензии закреплён за Bob')
// Чужую (с паролем) лицензию к себе не забрать
r = await acc('link-microsoft', { mcToken: 'mc-token-steve-0000000000' }, B)
assert.equal(r.status, 409)
// Повторная привязка той же лицензии — без ошибок
assert.equal((await acc('link-microsoft', { mcToken: 'mc-token-bob-000000000000' }, B)).status, 200)

// ---------- Переименование админа: права и переписка переезжают на новый ник ----------
const moder = await acc('register', { nick: 'Moder', password: 'password-1' })
await admin('admins/set', { admins: ['moder', 'someone'] })
await admin('support/send', { text: 'Привет' }, moder.body.token)
r = await admin('player/rename', { nick: 'Moder', to: 'Moder2' })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.deepEqual((await admin('admins')).body.admins.sort(), ['moder2', 'someone'])
const t = (await admin('support/thread', { userId: moder.body.user.id })).body.thread
assert.equal(t.nick, 'Moder2')

// ---------- Перенос данных под ником при переименовании ----------
const kv = new Map([
  ['cos:taken', '["crown"]'],
  ['own:taken', '["crown"]'],
  ['pays:taken', '["p1"]'],
  ['profile:taken', '{"skin":"x"}'],
  ['cos:other', '["cap"]'],
])
const env = {
  SKINS: {
    async get(k) {
      return kv.has(k) ? kv.get(k) : null
    },
    async put(k, v) {
      kv.set(k, v)
    },
    async delete(k) {
      kv.delete(k)
    },
  },
}
await moveNickData(env, 'Taken', 'Taken_old')
assert.equal(kv.get('cos:taken_old'), '["crown"]')
assert.equal(kv.get('own:taken_old'), '["crown"]')
assert.equal(kv.get('pays:taken_old'), '["p1"]')
assert.equal(kv.get('profile:taken_old'), '{"skin":"x"}')
assert.ok(!kv.has('cos:taken') && !kv.has('own:taken') && !kv.has('pays:taken'))
assert.equal(kv.get('cos:other'), '["cap"]')

// ---------- Косметика в игре по нику лицензии ----------
const { saveAliases, cosmeticsNick } = await import(new URL('../src/admin-routes.ts', import.meta.url).href)
await saveAliases(env, 'Bob', ['BobLicense', 'Bob', 'bad nick!'])
assert.equal(kv.get('alias:boblicense'), 'Bob')
assert.ok(!kv.has('alias:bob'), 'свой ник — не псевдоним')
assert.equal(await cosmeticsNick(env, 'BOBLICENSE'), 'Bob')
assert.equal(await cosmeticsNick(env, 'Stranger'), 'Stranger')

// ---------- Подтверждение лицензии от релея (Mojang не отвечает Cloudflare) ----------
{
  const { signProof, verifyProof, sha256Hex, PROOF_TTL } = await import(new URL('../src/mojangproof.ts', import.meta.url).href)
  const KEY = 'r'.repeat(40)
  let clock = 5_000_000
  // Mojang «блокирует» сервер: на любой токен — нет ответа
  const blocked = { profile: async () => null, byName: async () => null }
  const hub2 = new Hub(memoryStorage(), null, () => clock, { url: 'ws://relay.test:8443', key: KEY }, null, blocked)
  const call2 = async (path, body) => {
    const res = await hub2.handle(new Request(`https://srv.test${path}`, { method: 'POST', body: JSON.stringify(body) }))
    return { status: res.status, body: await res.json() }
  }
  const secret = 's'.repeat(48)
  const hash = await sha256Hex(secret)
  const proof = await signProof(KEY, { id: uuid(9), name: 'Proved' }, hash, clock)
  const mc = 'x'.repeat(30)
  let p = await call2('/api/account/microsoft', { mcToken: mc, proof, secret })
  assert.equal(p.status, 200, JSON.stringify(p.body))
  assert.equal(p.body.user.nick, 'Proved', 'вход по подтверждению от релея')
  // Подделка: без секрета или с чужим (перехватили подтверждение), чужой ключ, подменённый ник, истёкшее
  assert.equal((await call2('/api/account/microsoft', { mcToken: mc, proof })).status, 401, 'без секрета')
  assert.equal((await call2('/api/account/microsoft', { mcToken: mc, proof, secret: 't'.repeat(48) })).status, 401, 'чужой секрет')
  assert.equal((await call2('/api/account/microsoft', { mcToken: mc, secret, proof: await signProof('w'.repeat(40), { id: uuid(9), name: 'Proved' }, hash, clock) })).status, 401)
  assert.equal((await call2('/api/account/microsoft', { mcToken: mc, secret, proof: { ...proof, name: 'Hacker' } })).status, 401)
  clock += PROOF_TTL + 1
  assert.equal((await call2('/api/account/microsoft', { mcToken: mc, proof, secret })).status, 401, 'истекло')
  assert.equal(await verifyProof(KEY, null, secret), null)
  assert.equal(await verifyProof(KEY, { ...proof, exp: Date.now() + 10 * PROOF_TTL }, secret), null, 'слишком долгий срок')

  // Админка «Аккаунт его — привязать лицензию» (ROADMAP 39): лицензию по нику нашёл релей
  const { signNameProof } = await import(new URL('../src/mojangproof.ts', import.meta.url).href)
  const reg = await call2('/api/account/register', { nick: 'Linked', password: 'password-1' })
  assert.equal(reg.status, 200, JSON.stringify(reg.body))
  const lic = { id: uuid(11), name: 'Linked' }
  const np = await signNameProof(KEY, lic, clock)
  const link = (proof, nick = 'Linked') => call2('/internal/admin/player/link-microsoft', { nick, proof })
  assert.equal((await link(undefined)).status, 404, 'без релея Mojang (заблокирован) — лицензии не найти')
  assert.equal((await link(null)).status, 404, 'релей сказал: такой лицензии нет')
  assert.equal((await link(await signNameProof('w'.repeat(40), lic, clock))).status, 400, 'чужой ключ')
  assert.equal((await link({ ...np, name: 'Other' })).status, 400, 'подменённый ник')
  assert.equal((await link('junk')).status, 400, 'мусор вместо подтверждения')
  assert.equal((await link(proof)).status, 400, 'подтверждение входа не годится для поиска по нику')
  const other = await call2('/api/account/register', { nick: 'Another', password: 'password-1' })
  assert.equal(other.status, 200)
  assert.equal((await link(np, 'Another')).status, 400, 'лицензия другого ника')
  const ok = await link(np)
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.equal(ok.body.microsoft, true)
  // Вход этой лицензией попадает в тот же аккаунт
  const lsecret = 'l'.repeat(48)
  const lproof = await signProof(KEY, lic, await sha256Hex(lsecret), clock)
  const login = await call2('/api/account/microsoft', { mcToken: mc, proof: lproof, secret: lsecret })
  assert.equal(login.status, 200, JSON.stringify(login.body))
  assert.equal(login.body.user.id, reg.body.user.id)
  clock += PROOF_TTL + 1
  assert.equal((await link(np)).status, 400, 'истекло')
}

console.log('microsoft: все проверки пройдены')
