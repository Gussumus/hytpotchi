// Чат с друзьями и опросы (ROADMAP 8, 49) в хабе: хранилище Durable Object в памяти
import assert from 'node:assert/strict'

const { Hub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const { MAX_MESSAGES, MAX_TEXT, KEEP_MS } = await import(new URL('../src/chat.ts', import.meta.url).href)

const map = new Map()
const storage = {
  get: async (k) => (map.has(k) ? structuredClone(map.get(k)) : undefined),
  put: async (k, v) => void map.set(k, structuredClone(v)),
  delete: async (k) => map.delete(k),
  list: async ({ prefix = '' } = {}) => new Map([...map].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
}
let clock = 1_800_000_000_000
const hub = new Hub(storage, null, () => clock)
const post = async (path, body = {}, token) => {
  const res = await hub.handle(new Request(`https://srv.test${path}`, { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }))
  return { status: res.status, body: await res.json() }
}
const admin = (op, body) => post(`/internal/admin/${op}`, body)
const chat = (op, body, t) => post(`/api/friends/chat/${op}`, body, t)
const reg = async (nick) => (await post('/api/account/register', { nick, password: 'password-1' })).body
const [a, b, c] = [await reg('Alice'), await reg('Bob_2'), await reg('Carol')]
const [A, B, C] = [a.token, b.token, c.token]
const [aid, bid] = [a.user.id, b.user.id]
const befriend = async () => {
  await post('/api/friends/request', { nick: 'Bob_2' }, A)
  await post('/api/friends/respond', { id: aid, accept: true }, B)
}

// ---------- Чат ----------
assert.equal((await chat('list', { id: bid })).status, 401, 'без входа нельзя')
assert.equal((await chat('send', { id: bid, text: 'привет' }, A)).status, 403, 'не друзьям писать нельзя')
await befriend()
assert.equal((await chat('send', { id: bid, text: '  ' }, A)).status, 400)
assert.equal((await chat('send', { id: bid, text: 'я'.repeat(MAX_TEXT + 1) }, A)).status, 400, 'длинное не режем молча')
let r = await chat('send', { id: bid, text: ' Привет! ' }, A)
assert.equal(r.status, 200)
assert.deepEqual(r.body.messages.map((m) => [m.from, m.text]), [[aid, 'Привет!']])
const first = r.body.messages[0].id
await chat('send', { id: bid, text: 'Идёшь?' }, A)
assert.deepEqual((await post('/api/friends/sync', {}, B)).body.chat, { unread: { [aid]: 2 } })
assert.deepEqual((await post('/api/friends/sync', {}, A)).body.chat, { unread: {} }, 'своё — не непрочитанное')
// Третий чужую переписку не видит и счётчик не сбивает
assert.equal((await chat('list', { id: bid }, C)).status, 403)
assert.equal((await chat('list', { id: aid, after: first }, B)).body.messages.length, 1, 'только новое')
assert.deepEqual((await post('/api/friends/sync', {}, B)).body.chat, { unread: {} }, 'открыл — прочитал')

// Не принимаю сообщения
assert.equal((await chat('block', { id: aid, on: true }, B)).body.blocked, true)
assert.equal((await chat('send', { id: bid, text: 'эй' }, A)).status, 403)
assert.equal((await chat('send', { id: aid, text: 'эй' }, B)).status, 409)
assert.equal((await chat('block', { id: aid, on: false }, B)).body.blocked, false)

// Жалоба: обращение в поддержку от пожаловавшегося, с концом переписки
assert.equal((await chat('report', { id: bid, reason: 'спам' }, A)).status, 400, 'от Bob_2 сообщений нет')
assert.equal((await chat('report', { id: aid, reason: '' }, B)).status, 400)
r = await chat('report', { id: aid, reason: 'Ругается' }, B)
assert.equal(r.status, 200)
const thread = (await admin('support/thread', { userId: bid })).body.thread
assert.match(thread.messages.at(-1).text, /Alice: Ругается[\s\S]*Alice: Идёшь\?/)

// Частота и предел
clock += 60_000
for (let i = 0; i < 20; i++) assert.equal((await chat('send', { id: aid, text: `n${i}` }, B)).status, 200)
assert.equal((await chat('send', { id: aid, text: 'лишнее' }, B)).status, 429)
for (let k = 0; k < 5; k++) {
  clock += 60_000
  for (let i = 0; i < 20; i++) await chat('send', { id: aid, text: 'я'.repeat(MAX_TEXT) }, B)
}
r = await chat('list', { id: bid }, A)
assert.equal(r.body.messages.length, MAX_MESSAGES)
const key = [...map.keys()].find((k) => k.startsWith('chat:'))
assert.ok(JSON.stringify(map.get(key)).length * 2 < 128 * 1024, 'помещается в одно значение Durable Object')

// В копию сервера переписка не попадает
const dump = (await admin('backup/dump')).body.entries
assert.ok(!Object.keys(dump).some((k) => k.startsWith('chat:')) && dump[`acc:${aid}`])

// Старое стирается, даже если никто не открывает
clock += KEEP_MS + 1
assert.equal((await admin('chat/purge')).body.removed, MAX_MESSAGES)
assert.ok(!map.has(key))

// Удалил из друзей — переписки и счётчика нет, и после новой дружбы тоже
const relog = async (nick) => (await post('/api/account/login', { nick, password: 'password-1' })).body.token
const [A2, B2] = [await relog('Alice'), await relog('Bob_2')]
await chat('send', { id: bid, text: 'секрет' }, A2)
await post('/api/friends/remove', { id: aid }, B2)
assert.ok(!JSON.stringify([...map]).includes('секрет'))
assert.deepEqual((await post('/api/friends/sync', {}, B2)).body.chat, { unread: {} })
assert.equal((await chat('list', { id: bid }, A2)).status, 403)

// ---------- Опросы ----------
assert.deepEqual((await post('/api/polls/current', {}, A2)).body, { poll: null })
assert.equal((await post('/api/polls/current', {})).status, 401)
for (const bad of [
  { question: 'Да?', options: ['1', '2'] },
  { question: 'Что добавить?', options: ['Одно'] },
  { question: 'Что добавить?', options: ['Мини-игры', 'мини-игры'] },
  { question: 'Что добавить?', options: ['a', 'b'], end: clock - 1 },
]) assert.equal((await admin('polls/save', bad)).status, 400)
r = await admin('polls/save', { question: 'Что добавить?', options: ['Мини-игры', 'Карты', ''], end: clock + 1000, by: 'Boss' })
const poll = r.body.polls[0]
assert.deepEqual(poll.options, ['Мини-игры', 'Карты'])
assert.equal((await post('/api/polls/current', {}, A2)).body.poll.votes, null, 'до голоса итогов не видно')
for (const option of [2, -1, '0', null, 0.5]) assert.equal((await post('/api/polls/vote', { id: poll.id, option }, A2)).status, 400)
assert.deepEqual((await post('/api/polls/vote', { id: poll.id, option: 0 }, A2)).body.poll.votes, [1, 0])
assert.deepEqual((await post('/api/polls/vote', { id: poll.id, option: 0 }, A2)).body.poll.votes, [1, 0], 'повтор не добавляет')
assert.deepEqual((await post('/api/polls/vote', { id: poll.id, option: 1 }, A2)).body.poll.votes, [0, 1], 'передумал')
assert.deepEqual((await post('/api/polls/vote', { id: poll.id, option: 1 }, B2)).body.poll.votes, [0, 2])
assert.equal((await post('/api/polls/current', {}, A2)).body.poll.mine, 1)
clock += 2000
assert.equal((await post('/api/polls/current', {}, A2)).body.poll, null, 'срок вышел')
assert.equal((await post('/api/polls/vote', { id: poll.id, option: 0 }, A2)).status, 409)
assert.equal((await admin('polls')).body.polls[0].closed, true)
// Новый опрос закрывает прежний; удалённый забирает с собой голоса
await admin('polls/save', { question: 'Первый вопрос', options: ['a', 'b'] })
r = await admin('polls/save', { question: 'Второй вопрос', options: ['a', 'b'] })
assert.deepEqual(r.body.polls.map((p) => p.closed), [false, true, true])
await admin('polls/remove', { id: poll.id })
assert.ok(![...map.keys()].some((k) => k.startsWith(`pollv:${poll.id}`)))
await admin('polls/close', { id: r.body.polls[0].id })
assert.equal((await post('/api/polls/current', {}, A2)).body.poll, null)

console.log('chat, polls: все проверки пройдены')
