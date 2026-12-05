// Тест релея в Node: пропуски от хаба, настоящая логика пересылки TunnelCore, поддельные сокеты
import assert from 'node:assert/strict'

const { RelayHub, TunnelError } = await import(new URL('../core.ts', import.meta.url).href)
const { signRelay } = await import(new URL('../../skins/src/relaytoken.ts', import.meta.url).href)

function socket(name) {
  return {
    name,
    sent: [],
    closed: null,
    send(d) {
      this.sent.push(d)
    },
    close(code, reason) {
      this.closed = [code, reason]
    },
  }
}

const key = 'k'.repeat(40)
let clock = 1_000_000
const relay = new RelayHub(key, () => clock)
const hostId = 'a'.repeat(24)
const path = (kind) => `/api/tunnel/${hostId}/${kind}`
const status = async (p) => {
  try {
    await p
    return 200
  } catch (e) {
    assert.ok(e instanceof TunnelError, String(e))
    return e.status
  }
}

assert.throws(() => new RelayHub('short'))

const hostPass = await signRelay(key, 'h', hostId, clock + 60_000)
const guestPass = await signRelay(key, 'j', hostId, clock + 60_000)

// Без пропуска, с чужим ключом, с пропуском гостя вместо хозяина — нельзя
assert.equal(await status(relay.accept(path('control'), null, null)), 403)
assert.equal(await status(relay.accept(path('control'), await signRelay('x'.repeat(40), 'h', hostId, clock + 60_000), null)), 403)
assert.equal(await status(relay.accept(path('control'), guestPass, null)), 403)
assert.equal(await status(relay.accept('/api/tunnel/zz/control', hostPass, null)), 404)
// Гость раньше хозяина — мира ещё нет
assert.equal(await status(relay.accept(path('join'), guestPass, null)), 409)

// Хозяин подключился
const ctl = socket('control')
const a = await relay.accept(path('control'), hostPass, null)
a.tunnel.attach(ctl, a.role)
assert.equal(relay.stats().hosts, 1)

// Пропуск хозяина вместо гостя и истёкший пропуск гостя — нельзя
assert.equal(await status(relay.accept(path('join'), hostPass, null)), 403)
assert.equal(await status(relay.accept(path('join'), await signRelay(key, 'j', hostId, clock - 1), null)), 403)

// Гость: хозяин получает open, байты до data копятся, потом идут насквозь
const guest = socket('join')
const g = await relay.accept(path('join'), guestPass, null)
g.tunnel.attach(guest, g.role)
const open = JSON.parse(ctl.sent.at(-1))
assert.equal(open.t, 'open')
g.tunnel.message(guest, new Uint8Array([1, 2, 3]))

// data — только с пропуском хозяина (в том числе продлённым)
assert.equal(await status(relay.accept(`${path('data')}`, guestPass, open.c)), 403)
const renewed = await signRelay(key, 'h', hostId, clock + 120_000)
const data = socket('data')
const d = await relay.accept(path('data'), renewed, open.c)
d.tunnel.attach(data, d.role)
assert.deepEqual([...data.sent[0]], [1, 2, 3])
d.tunnel.message(data, new Uint8Array([9]))
assert.deepEqual([...guest.sent.at(-1)], [9])
g.tunnel.message(guest, new Uint8Array([4]))
assert.deepEqual([...data.sent.at(-1)], [4])

// Хозяин отключился — гость тоже
a.tunnel.closed(ctl)
assert.ok(guest.closed)

// Пустой туннель забывается через 10 минут
relay.sweep()
assert.equal(relay.stats().tunnels, 1)
clock += 11 * 60_000
relay.sweep()
assert.equal(relay.stats().tunnels, 0)

// ---------- Проверка лицензии для сервера (mojang.ts) ----------
{
  const { MojangCheck, PER_MINUTE } = await import(new URL('../mojang.ts', import.meta.url).href)
  const { verifyProof, sha256Hex } = await import(new URL('../../skins/src/mojangproof.ts', import.meta.url).href)
  // Mojang: «вошёл» только Notch с serverId из нашего hash; Down — сервис лежит
  const secret = 'q'.repeat(48)
  const hash = await sha256Hex(secret)
  const fetcher = async (url) => {
    const u = new URL(url)
    assert.equal(u.origin + u.pathname, 'https://sessionserver.mojang.com/session/minecraft/hasJoined')
    if (u.searchParams.get('username') === 'Down') return new Response('', { status: 503 })
    if (u.searchParams.get('username') === 'Notch' && u.searchParams.get('serverId') === hash.slice(0, 40)) {
      return new Response(JSON.stringify({ id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' }), { status: 200 })
    }
    return new Response(null, { status: 204 })
  }
  let now = 1_000_000
  const check = new MojangCheck(key, fetcher, () => now)
  let [st, body] = await check.handle({ username: 'Notch', hash }, '1.1.1.1')
  assert.equal(st, 200)
  assert.deepEqual(body.profile, { id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' })
  assert.deepEqual(await verifyProof(key, body.proof, secret, now), body.profile, 'подпись сходится с ключом сервера')
  assert.equal(await verifyProof(key, body.proof, 'z'.repeat(48), now), null, 'без настоящего секрета — бесполезно')
  // Посредник подставил свой hash — Mojang не подтвердит (serverId другой)
  ;[st, body] = await check.handle({ username: 'Notch', hash: await sha256Hex('m'.repeat(48)) }, '1.1.1.1')
  assert.deepEqual([st, body.profile, body.reason], [200, null, 'not-joined'])
  ;[st] = await check.handle({ username: 'Down', hash }, '1.1.1.1')
  assert.equal(st, 502)
  assert.equal((await check.handle({ mcToken: 'x' }, '1.1.1.1'))[0], 400, 'токен релею не нужен')
  for (let i = 0; i < PER_MINUTE; i++) await check.handle({ username: 'Steve', hash }, '2.2.2.2')
  assert.equal((await check.handle({ username: 'Steve', hash }, '2.2.2.2'))[0], 429, 'не чаще 20 в минуту')
  now += 60_000
  assert.equal((await check.handle({ username: 'Steve', hash }, '2.2.2.2'))[0], 200)
}

// ---------- Лицензия по нику для админки (mojang.ts, byName) ----------
{
  const { MojangCheck, PER_MINUTE } = await import(new URL('../mojang.ts', import.meta.url).href)
  const { verifyNameProof, verifyProof } = await import(new URL('../../skins/src/mojangproof.ts', import.meta.url).href)
  const fetcher = async (url) => {
    const u = new URL(url)
    assert.equal(u.origin, 'https://api.mojang.com')
    const nick = u.pathname.split('/').pop()
    if (nick === 'Down') return new Response('', { status: 503 })
    if (nick.toLowerCase() === 'notch') return new Response(JSON.stringify({ id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' }))
    return new Response('', { status: 404 })
  }
  let now = 2_000_000
  const check = new MojangCheck(key, fetcher, () => now)
  let [st, body] = await check.byName({ nick: 'notch' }, '3.3.3.3')
  assert.equal(st, 200)
  assert.deepEqual(body.profile, { id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' }, 'ник — как у Mojang')
  assert.deepEqual(await verifyNameProof(key, body.proof, now), body.profile, 'подпись сходится')
  assert.equal(await verifyProof(key, body.proof, 'q'.repeat(48), now), null, 'для входа не годится')
  ;[st, body] = await check.byName({ nick: 'Nobody' }, '3.3.3.3')
  assert.deepEqual([st, body], [200, { profile: null }])
  assert.equal((await check.byName({ nick: 'Down' }, '3.3.3.3'))[0], 502)
  assert.equal((await check.byName({ nick: 'bad nick!' }, '3.3.3.3'))[0], 400)
  for (let i = 0; i < PER_MINUTE; i++) await check.byName({ nick: 'Nobody' }, '4.4.4.4')
  assert.equal((await check.byName({ nick: 'Nobody' }, '4.4.4.4'))[0], 429)
}

console.log('relay: все проверки пройдены')
