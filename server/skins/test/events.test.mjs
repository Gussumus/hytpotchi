// События, объявления по расписанию, подарок всем (ROADMAP 37, 6, 25)
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const E = await import(new URL('../src/events.ts', import.meta.url).href)
const { CATALOG } = await import(new URL('../src/cosmetics.ts', import.meta.url).href)
const TOKEN = '123456:test-token'

// ---------- Очередь объявлений и напоминания — на подменённом времени ----------
{
  const st = new Map()
  let now = Date.UTC(2026, 11, 8, 12)
  const ev = new E.Events({ get: async (k) => structuredClone(st.get(k)), put: async (k, v) => void st.set(k, structuredClone(v)), delete: async (k) => st.delete(k) }, () => now)
  const a1 = await ev.addAnnouncement('Сейчас', 'boss')
  assert.equal(a1.sent, true)
  const a2 = await ev.addAnnouncement('В пятницу турнир', 'boss', now + 3_600_000, now + 7_200_000)
  assert.equal(a2.sent, false)
  assert.equal((await ev.current()).text, 'Сейчас')
  assert.deepEqual(await ev.dueAnnouncements(), [])
  now += 3_600_000 + 1
  assert.equal((await ev.current()).text, 'В пятницу турнир', 'начавшееся позже — поверх')
  assert.deepEqual((await ev.dueAnnouncements()).map((a) => a.text), ['В пятницу турнир'])
  assert.deepEqual(await ev.dueAnnouncements(), [], 'второй раз не сообщаем')
  now += 3_600_000
  assert.equal((await ev.current()).text, 'Сейчас', 'закончилось — снова прежнее')
  await assert.rejects(ev.addAnnouncement('x', 'b', now, now - 1), E.EventError)

  // Напоминание за час
  const e = await ev.save({ title: 'Турнир', description: 'PvP-турнир на арене', start: now + 2 * 3_600_000, end: now + 3 * 3_600_000 }, { nick: 'org', name: 'Org', staff: false }, [])
  await ev.submit(e.id, true, 'boss')
  await ev.going(e.id, 'Alex', true)
  assert.deepEqual(await ev.dueReminders(), [])
  now += 61 * 60_000
  assert.deepEqual((await ev.dueReminders()).map((x) => x.going), [['alex']])
  assert.deepEqual(await ev.dueReminders(), [])
}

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
  if (url.startsWith('https://api.telegram.org/file/')) return new Response(JPEG)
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
const org = await register('Org')
const alex = await register('Alex')
const steve = await register('Steve')
const admin = (op, body = {}, token = boss) => call('POST', `/api/admin/${op}`, { token, body })
const notices = async (token) => (await call('POST', '/api/account/notices', { token })).body.items
assert.equal((await admin('admins', { add: 'Org', role: 'organizer' })).status, 200)
assert.deepEqual((await admin('me', {}, org)).body.access, ['events', 'telegram'])

// ---------- Объявления через воркер ----------
let r = await admin('announce/add', { text: 'Сервер обновлён' }, org)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal((await call('GET', '/api/announcement')).body.announcement.text, 'Сервер обновлён')
r = await admin('announce/add', { text: 'Турнир в пятницу', start: Date.now() + 86_400_000 }, org)
assert.equal((await call('GET', '/api/announcement')).body.announcement.text, 'Сервер обновлён', 'будущее — ещё не видно')
assert.equal(r.body.queue.length, 2)
await admin('announce/remove', { id: r.body.announcement.id }, org)
assert.equal((await admin('announce/queue', {}, org)).body.queue.length, 1)
// Старая кнопка «Объявление» заменяет текущее
await admin('announce', { text: 'Новое' })
assert.equal((await call('GET', '/api/announcement')).body.announcement.text, 'Новое')
await admin('announce', { text: '' })
assert.equal((await call('GET', '/api/announcement')).body.announcement, null)

// ---------- События ----------
const [p1, p2, p3, p4] = CATALOG.filter((c) => !c.draft).slice(0, 4).map((c) => c.id)
assert.equal((await admin('events/prizes/set', { items: [p1, p2] }, org)).status, 403, 'призовой список — админы')
assert.equal((await admin('events/prizes/set', { items: [p1, p2, p3] })).status, 200)
const base = { title: 'Строительный конкурс', description: 'Строим замки, лучший получит приз', start: Date.now() + 2 * 86_400_000, end: Date.now() + 3 * 86_400_000, where: { kind: 'any' } }
assert.equal((await admin('events/save', { event: { ...base, prizes: [p4] } }, org)).status, 400, 'приз не из списка')
assert.equal((await admin('events/save', { event: { ...base, prizes: [p1, p2, p3, p4] } }, org)).status, 400, 'больше трёх')
r = await admin('events/save', { event: { ...base, prizes: [p1, p2] } }, org)
assert.equal(r.status, 200, JSON.stringify(r.body))
const ev1 = r.body.event
r = await admin('events/submit', { id: ev1.id }, org)
assert.equal(r.body.event.status, 'review', 'не доверенный — на одобрение')
assert.equal((await call('GET', '/cosmetics/events/list.json')).body.events.length, 0)
assert.equal((await admin('events/publish', { id: ev1.id }, org)).status, 403)
r = await admin('events/publish', { id: ev1.id })
assert.equal(r.body.event.status, 'published')
assert.match((await notices(org))[0].text, /опубликовано/)
// Картинка события: автор или админ; JPEG/PNG/WebP до 300 КБ; игрокам — по пути релея
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64')
assert.equal((await admin('events/image', { id: ev1.id, data: Buffer.from('not an image').toString('base64') }, org)).status, 400)
assert.equal((await admin('events/image', { id: ev1.id, data: Buffer.alloc(301 * 1024, 0xff).toString('base64') }, org)).status, 400)
assert.equal((await admin('events/image', { id: ev1.id, data: jpeg }, alex)).status, 403)
assert.equal((await admin('events/image', { id: ev1.id, data: jpeg }, org)).status, 200)
assert.deepEqual((await call('GET', `/cosmetics/evimg/${ev1.id}.json`)).body, { type: 'image/jpeg', data: jpeg })
let list = (await call('GET', '/cosmetics/events/list.json')).body.events
assert.equal(list[0].image, true)
assert.deepEqual(list.map((e) => [e.title, e.going, e.author]), [['Строительный конкурс', 0, 'Org']])
// «Пойду»
assert.equal((await call('POST', '/api/events/going', { body: { id: ev1.id, going: true } })).status, 401)
assert.deepEqual((await call('POST', '/api/events/going', { token: alex, body: { id: ev1.id, going: true } })).body, { going: 1, me: true })
await call('POST', '/api/events/going', { token: alex, body: { id: ev1.id, going: true } })
assert.equal((await call('GET', '/cosmetics/events/list.json')).body.events[0].going, 1, 'повтор не удваивает')
// Победителей — только после начала
assert.equal((await admin('events/winners', { id: ev1.id, winners: [{ nick: 'Alex', item: p1 }] }, org)).status, 409)

// Доверенный организатор — сразу; уже идущее событие
assert.equal((await admin('events/trust', { nick: 'Org', trusted: true }, org)).status, 403)
await admin('events/trust', { nick: 'Org', trusted: true })
r = await admin('events/save', { event: { ...base, title: 'Прятки', start: Date.now() - 60_000, end: Date.now() + 3_600_000, prizes: [p1, p3] } }, org)
const ev2 = r.body.event
assert.equal((await admin('events/submit', { id: ev2.id }, org)).body.event.status, 'published')
assert.equal((await admin('events/winners', { id: ev2.id, winners: [{ nick: 'Org', item: p1 }] }, org)).status, 403, 'себе нельзя')
assert.equal((await admin('events/winners', { id: ev2.id, winners: [{ nick: 'Alex', item: p2 }] }, org)).status, 400, 'приз не этого события')
assert.equal((await admin('events/winners', { id: ev2.id, winners: [{ nick: 'Alex', item: p1 }, { nick: 'Steve', item: p1 }] }, org)).status, 400, 'один приз — одному')
r = await admin('events/winners', { id: ev2.id, winners: [{ nick: 'Alex', item: p1 }, { nick: 'Steve', item: p3 }] }, org)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.event.status, 'done')
assert.ok((await call('GET', '/api/cosmetics/Alex')).body.owned.includes(p1))
assert.ok((await call('GET', '/api/cosmetics/Steve')).body.owned.includes(p3))
assert.match((await notices(alex))[0].text, /Приз за «Прятки»/)
assert.equal((await admin('events/winners', { id: ev2.id, winners: [{ nick: 'Alex', item: p3 }] }, org)).status, 409, 'второй раз — нет')
const journal = JSON.stringify((await admin('journal')).body)
assert.ok(journal.includes('events/winners') && journal.includes('Steve'), 'в журнале — кто кому что')
// Чужое опубликованное организатор не удаляет; админ — может
assert.equal((await admin('events/remove', { id: ev1.id }, org)).status, 403)
assert.equal((await admin('events/remove', { id: ev1.id })).status, 200)

// ---------- Подарок всем (ROADMAP 25) ----------
assert.equal((await admin('gift/run', { item: p4, nicks: ['Alex'] }, org)).status, 403, 'организатор — только призы событий')
r = await admin('gift/targets', { target: 'all' })
assert.deepEqual(r.body.nicks.sort(), ['Alex', 'Boss', 'Org', 'Steve'])
r = await admin('gift/targets', { target: 'nicks', nicks: 'Alex, Steve bad-nick!' })
assert.deepEqual(r.body.nicks, ['Alex', 'Steve'])
r = await admin('gift/run', { item: p4, nicks: ['Alex', 'Steve'], text: '' })
assert.deepEqual(r.body, { granted: 2, notified: 2, count: 2 })
assert.match((await notices(steve))[0].text, /Подарок от Hytpotchi/)
r = await admin('gift/run', { item: p4, nicks: ['Alex'] })
assert.equal(r.body.granted, 0, 'уже есть — не дублируем')
assert.equal(r.body.notified, 0, 'у кого уже был — без уведомления «подарок»')

globalThis.fetch = realFetch
console.log('events: все проверки пройдены')
