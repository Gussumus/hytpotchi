// Платные темы лаунчера и дизайнер тем (ROADMAP 20, 36)
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const T = await import(new URL('../src/themes.ts', import.meta.url).href)
const TOKEN = '123456:test-token'

// ---------- Контраст ----------
assert.equal(Math.round(T.contrast('#ffffff', '#000000')), 21)
const good = { accent: '#3ddc84', bg: '#0a0c10', surface: '#161a22', text: '#eef1f6' }
assert.deepEqual(T.cleanColors(good), good)
assert.throws(() => T.cleanColors({ ...good, text: '#202020' }), /сливается с фоном/)
assert.throws(() => T.cleanColors({ ...good, surface: '#d0d0d0' }), /сливается с карточками/)
assert.throws(() => T.cleanColors({ ...good, accent: '#101418' }), /Акцент/)
assert.throws(() => T.cleanColors({ ...good, bg: 'red' }), /#rrggbb/)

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
const des = await register('Designer')
const acc = await register('Counter')
const player = await register('Player')
const admin = (op, body = {}, token = boss) => call('POST', `/api/admin/${op}`, { token, body })
assert.equal((await admin('admins', { add: 'Designer', role: 'designer' })).status, 200)
assert.equal((await admin('admins', { add: 'Counter', role: 'accountant' })).status, 200)
assert.deepEqual((await admin('me', {}, des)).body.access, ['themes', 'telegram'])

// Черновик: контраст проверяет сервер
assert.equal((await admin('themes/save', { theme: { name: 'Ночь', colors: { ...good, text: '#111111' } } }, des)).status, 400)
let r = await admin('themes/save', { theme: { name: 'Северное сияние', colors: good, dim: 40, blur: 6 } }, des)
assert.equal(r.status, 200, JSON.stringify(r.body))
const theme = r.body.theme
assert.match(theme.id, /^theme_[a-f0-9]{10}$/)
assert.equal(theme.status, 'draft')

// Фон кусками
const bytes = new Uint8Array(700 * 1024).map((_, i) => i % 251)
bytes[0] = 0xff
bytes[1] = 0xd8
const b64 = (u) => Buffer.from(u).toString('base64')
const parts = Math.ceil(bytes.length / T.BG_PART)
assert.equal(parts, 2)
assert.equal((await admin('themes/bg', { id: theme.id, mime: 'text/html', parts, n: 0, size: bytes.length, data: 'AA==' }, des)).status, 400)
assert.equal((await admin('themes/bg', { id: theme.id, mime: 'image/jpeg', parts, n: 0, size: 6 * 1024 * 1024, data: 'AA==' }, des)).status, 400, 'больше 5 МБ')
for (let n = 0; n < parts; n++) {
  r = await admin('themes/bg', { id: theme.id, mime: 'image/jpeg', parts, n, size: bytes.length, data: b64(bytes.subarray(n * T.BG_PART, (n + 1) * T.BG_PART)) }, des)
  assert.equal(r.status, 200, JSON.stringify(r.body))
}
assert.deepEqual(r.body.theme.bg, { mime: 'image/jpeg', parts: 2, size: bytes.length })

// На рассмотрение; цену и публикацию дизайнер не ставит
assert.equal((await admin('themes/submit', { id: theme.id }, des)).body.theme.status, 'review')
assert.equal((await admin('themes/publish', { id: theme.id, price: 99 }, des)).status, 403)
assert.equal((await admin('themes/reject', { id: theme.id }, boss)).status, 400, 'без причины нельзя')
assert.equal((await admin('themes/publish', { id: theme.id, price: 0 })).status, 400)
r = await admin('themes/publish', { id: theme.id, price: 149 })
assert.equal(r.body.theme.status, 'published')
assert.equal((await admin('themes/save', { theme: { id: theme.id, name: 'Другое', colors: good } }, des)).status, 409, 'в магазине — не менять')
assert.match((await call('POST', '/api/account/notices', { token: des })).body.items[0].text, /в магазине за 149/)

// Витрина и фон — по путям, которые пропускает релей
r = await call('GET', '/cosmetics/themes/list.json')
assert.deepEqual(r.body.themes.map((t) => [t.id, t.name, t.price, t.author]), [[theme.id, 'Северное сияние', 149, 'Designer']])
let got = ''
for (let n = 0; n < parts; n++) got += (await call('GET', `/cosmetics/themebg/${theme.id}-${n}.json`)).body.data
assert.equal(Buffer.from(got.match(/.{1,4}/g).join(''), 'base64').length > 0, true)
assert.deepEqual(Buffer.concat([0, 1].map((n) => Buffer.from(store.get(`themebg:${theme.id}:${n}`), 'base64'))).equals(Buffer.from(bytes)), true)
assert.deepEqual(JSON.parse(store.get('themes:prices')), { [theme.id]: { price: 149, name: 'Северное сияние' } })

// Процент дизайнеру: задаёт владелец; продажа и возврат
assert.equal((await admin('themes/percent', { nick: 'Designer', percent: 30 }, acc)).status, 403)
await admin('themes/percent', { nick: 'Designer', percent: 30 })
const sale = (path, body) => hub.fetch(new Request(`https://hub/internal/admin/${path}`, { method: 'POST', body: JSON.stringify(body) }))
await sale('sale', { items: [theme.id], sum: 149, nick: 'player', orderId: 'ord-1' })
await sale('sale', { items: [theme.id], sum: 149, nick: 'player', orderId: 'ord-1' })
let ds = (await admin('themes/designers', {}, acc)).body.designers
assert.deepEqual([ds[0].earned, ds[0].sales], [149 * 30, 1], '30 % от 149 ₽ = 44,70 ₽, повтор не считается')
await sale('refund', { sum: 149, orderId: 'ord-1' })
ds = (await admin('themes/designers', {}, acc)).body.designers
assert.equal(ds[0].earned, 0)
await sale('sale', { items: [theme.id], sum: 149, nick: 'player', orderId: 'ord-2' })
// Выплату отмечает бухгалтер; больше начисленного — нельзя
assert.equal((await admin('themes/payout', { nick: 'Designer', sum: 100, note: 'x' }, acc)).status, 400)
r = await admin('themes/payout', { nick: 'Designer', sum: 40, note: 'перевод на карту' }, acc)
assert.equal(r.body.designer.paid, 4000)
assert.equal((await admin('themes/payout', { nick: 'Designer', sum: 1 }, des)).status, 403)

// Купленную тему не удалить; снять с продажи — цена пропадает
assert.equal((await admin('themes/remove', { id: theme.id }, des)).status, 409)
await admin('themes/unpublish', { id: theme.id })
assert.deepEqual(JSON.parse(store.get('themes:prices')), {})
assert.equal((await call('GET', '/cosmetics/themes/list.json')).body.themes.length, 0)

// Чужие темы дизайнер не видит
const other = await register('Other')
await admin('admins', { add: 'Other', role: 'designer' })
assert.equal((await admin('themes', {}, other)).body.themes.length, 0)
assert.equal((await admin('themes', {}, boss)).body.themes.length, 1)

globalThis.fetch = realFetch
console.log('themes: все проверки пройдены')
