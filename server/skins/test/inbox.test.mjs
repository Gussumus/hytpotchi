// Тест уведомлений (ROADMAP 32): заявки в друзья, ответ поддержки, объявления, подарок; прочитано / непрочитано
import assert from 'node:assert/strict'

const { Hub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const { MAX_ITEMS } = await import(new URL('../src/inbox.ts', import.meta.url).href)

function memoryStorage() {
  const map = new Map()
  return {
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

let clock = 1_000_000
const hub = new Hub(memoryStorage(), null, () => clock)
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
const fr = (a, b, t) => call(`/api/friends/${a}`, b, t)
const admin = (op, b) => call(`/internal/admin/${op}`, b)
const tick = () => (clock += 1000)

// Объявление до регистрации — новичку не показываем
await admin('announce/set', { text: 'Старое объявление', by: 'boss' })
tick()
const A = (await acc('register', { nick: 'Alice', password: 'password-1' })).body.token
const B = (await acc('register', { nick: 'Bob', password: 'password-1' })).body.token
const C = (await acc('register', { nick: 'Carol', password: 'password-1' })).body.token
const notices = async (t) => (await acc('notices', {}, t)).body

assert.equal((await acc('notices', {})).status, 401, 'без входа — нельзя')
let n = await notices(A)
assert.deepEqual([n.items.length, n.unread], [0, 0], 'новичку старое объявление не показываем')

// Заявка в друзья → уведомление получателю; принял → уведомление отправителю
tick()
await fr('request', { nick: 'Bob' }, A)
n = await notices(B)
assert.deepEqual(n.items.map((x) => [x.kind, x.from]), [['friend_request', 'Alice']])
assert.equal(n.unread, 1)
assert.match(n.items[0].text, /Alice хочет добавить вас в друзья/)
tick()
const reqId = (await fr('sync', {}, B)).body.requests[0].id
await fr('respond', { id: reqId, accept: true }, B)
n = await notices(A)
assert.deepEqual(n.items.map((x) => x.kind), ['friend_accept'])
assert.match(n.items[0].text, /Bob/)

// Встречная заявка — сразу дружба, тому, кто звал первым, — «теперь ваш друг»
tick()
await fr('request', { nick: 'Carol' }, B)
tick()
await fr('request', { nick: 'Bob' }, C)
assert.deepEqual((await notices(B)).items.map((x) => x.kind).slice(0, 1), ['friend_accept'])

// Синхронизация друзей несёт счётчик — лаунчер подгружает список, только когда пришло новое
let s = (await fr('sync', {}, A)).body
assert.deepEqual(s.inbox, { unread: 1, last: n.items[0].at })

// Прочитано: всё до «сейчас»; время из будущего не принимаем
tick()
let r = (await acc('notices/read', { at: clock }, A)).body
assert.equal(r.unread, 0)
assert.equal((await fr('sync', {}, A)).body.inbox.unread, 0)
tick()
await admin('announce/set', { text: 'Турнир в пятницу в 18:00', by: 'boss' })
n = await notices(A)
assert.deepEqual([n.items[0].kind, n.items[0].text, n.unread], ['announce', 'Турнир в пятницу в 18:00', 1], 'объявление — всем')
assert.equal((await notices(C)).items[0].kind, 'announce')
r = (await acc('notices/read', { at: clock + 10 * 86_400_000 }, A)).body
assert.equal(r.readAt, clock, 'не позже «сейчас»')
tick()
await admin('announce/set', { text: '', by: 'boss' })
assert.equal((await notices(A)).unread, 0, 'снятое объявление — без уведомления')

// Ответ поддержки — игроку; лицензии без аккаунта (ms-…) — нет
tick()
const aliceId = (await acc('me', {}, A)).body.user.id
await call('/internal/admin/support/send', { text: 'Не запускается' }, A)
r = await admin('support/reply', { userId: aliceId, by: 'boss', text: 'Обновите Java' })
assert.equal(r.status, 200, JSON.stringify(r.body))
n = await notices(A)
assert.deepEqual([n.items[0].kind, n.items[0].text], ['support', 'Поддержка ответила: Обновите Java'])

// Прошлые обращения (ROADMAP 37): после «решено» — у игрока в истории, чужие не видны
tick()
await admin('support/close', { userId: aliceId, status: 'resolved', by: 'boss' })
const h = (await call('/internal/admin/support/history', {}, A)).body
assert.equal(h.tickets.length, 1, JSON.stringify(h))
assert.equal(h.tickets[0].status, 'resolved')
assert.deepEqual(h.tickets[0].messages.map((m) => m.text), ['Не запускается', 'Обновите Java'])
assert.deepEqual((await call('/internal/admin/support/history', {}, B)).body.tickets, [], 'чужие обращения не видны')
assert.equal((await call('/internal/admin/support/history', {})).status, 401, 'без входа — нельзя')

// Подарок из магазина (воркер → хаб) — по нику; неизвестный ник и вид — пропускаем
tick()
assert.deepEqual((await admin('notify', { nick: 'alice', kind: 'gift', text: 'Bob подарил(а) вам «Корона»', from: 'Bob' })).body, { ok: true })
assert.deepEqual((await admin('notify', { nick: 'Nobody', kind: 'gift', text: 'x' })).body, { ok: false })
await admin('notify', { nick: 'Alice', kind: 'hack', text: 'x' })
n = await notices(A)
assert.deepEqual([n.items[0].kind, n.items[0].from], ['gift', 'Bob'])
assert.ok(!n.items.some((x) => x.kind === 'hack'))

// Не больше MAX_ITEMS, новые первыми
for (let i = 0; i < MAX_ITEMS + 5; i++) {
  tick()
  await admin('notify', { nick: 'Carol', kind: 'gift', text: `Подарок ${i}` })
}
n = await notices(C)
assert.equal(n.items.length, MAX_ITEMS)
assert.equal(n.items[0].text, `Подарок ${MAX_ITEMS + 4}`)

// Кнопка в уведомлении (напоминание о конце Plus): куда ведёт — только из списка, надпись короткая
tick()
await admin('notify', { nick: 'Bob', kind: 'gift', text: '⭐ Plus заканчивается сегодня', action: { go: 'plus', label: 'Продлить' } })
tick()
await admin('notify', { nick: 'Bob', kind: 'gift', text: 'Куда-то', action: { go: 'admin', label: 'Взломать' } })
tick()
await admin('notify', { nick: 'Bob', kind: 'gift', text: 'Длинно', action: { go: 'plus', label: 'x'.repeat(100) } })
const acts = (await notices(B)).items.slice(0, 3).map((x) => x.action ?? null)
assert.deepEqual(acts[2], { go: 'plus', label: 'Продлить' })
assert.equal(acts[1], null, 'неизвестный переход отброшен')
assert.equal(acts[0].label.length, 24)

console.log('inbox: все проверки пройдены')
