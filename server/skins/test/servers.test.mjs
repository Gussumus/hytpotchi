// Партнёрские серверы (ROADMAP 16, 34, 38): заявка через бота, админ серверов, партнёр, проверка серверов
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const tg = await import(new URL('../src/tgadmin.ts', import.meta.url).href)
const S = await import(new URL('../src/servers.ts', import.meta.url).href)
const P = await import(new URL('../src/partners.ts', import.meta.url).href)

const TOKEN = '123456:test-token'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6])

// ---------- Проверка адресов ----------
assert.equal(S.cleanAddress('Play.Example.ru'), 'play.example.ru')
assert.equal(S.cleanAddress('mc.example.ru:25570'), 'mc.example.ru:25570')
for (const bad of ['localhost', '127.0.0.1', '192.168.1.5:25565', 'http://x.ru', 'a b.ru', 'x.ru:99999']) {
  assert.throws(() => S.cleanAddress(bad), S.ServerError, bad)
}
assert.equal(S.cleanLoader('Fabric'), 'fabric')
assert.throws(() => S.cleanVersion('1.20.1-pre'), S.ServerError)
assert.equal(S.cleanDiscord('discord.gg/abc'), 'https://discord.gg/abc')
assert.equal(S.cleanDiscord('-'), '')

// ---------- Пинг Minecraft на подменённом сокете ----------
function varint(n) {
  const out = []
  do {
    let b = n & 0x7f
    n >>>= 7
    if (n) b |= 0x80
    out.push(b)
  } while (n)
  return out
}
function statusReply(obj) {
  const js = [...new TextEncoder().encode(JSON.stringify(obj))]
  const body = [0, ...varint(js.length), ...js]
  return new Uint8Array([...varint(body.length), ...body])
}
function fakeConnect(reply, seen = []) {
  return ({ hostname, port }) => {
    seen.push(`${hostname}:${port}`)
    const chunks = reply ? [reply.slice(0, 3), reply.slice(3)] : []
    return {
      writable: new WritableStream({ write() {} }),
      readable: new ReadableStream({
        pull(c) {
          if (chunks.length) c.enqueue(chunks.shift())
          else if (reply === null) c.close()
          // reply === undefined — молчит (таймаут)
        },
      }),
      async close() {},
    }
  }
}
const seen = []
let ping = await S.pingMinecraft(fakeConnect(statusReply({ version: { name: 'Paper 1.20.1' }, players: { online: 12, max: 100 } }), seen), 'mc.example.ru')
assert.deepEqual(ping, { players: 12, max: 100, version: 'Paper 1.20.1' })
assert.deepEqual(seen, ['mc.example.ru:25565'], 'порт по умолчанию')
assert.equal(await S.pingMinecraft(fakeConnect(null), 'x.ru'), null, 'закрыл соединение')
assert.equal(await S.pingMinecraft(fakeConnect(undefined), 'x.ru', 50), null, 'молчит — таймаут')
// Рукопожатие: протокол −1 (5 байт VarInt), адрес, порт, «статус»
const req = S.statusRequest('ab.ru', 25565)
assert.deepEqual(Array.from(req.slice(1, 7)), [0, 0xff, 0xff, 0xff, 0xff, 0x0f])

// ---------- Падение и возвращение: сутки молчания — скрыть ----------
{
  const st = new Map()
  let now = Date.UTC(2026, 11, 8, 12)
  const servers = new S.Servers({ get: async (k) => structuredClone(st.get(k)), put: async (k, v) => void st.set(k, structuredClone(v)), delete: async (k) => st.delete(k) }, () => now)
  const app = await servers.applyNew({ name: 'Тест', address: 'a.ru', version: '1.20.1', loader: 'fabric', description: 'Описание сервера' }, { id: 1, name: '@a' })
  await servers.approve(app.id, 'admin')
  assert.equal((await servers.visible()).length, 1)
  assert.deepEqual(await servers.applyChecks({ [app.id]: null }), [])
  assert.equal((await servers.visible())[0].down, true, 'пометка «не отвечает»')
  now += 23 * 3_600_000
  assert.deepEqual(await servers.applyChecks({ [app.id]: null }), [])
  now += 2 * 3_600_000
  assert.deepEqual((await servers.applyChecks({ [app.id]: null })).map((e) => e.kind), ['hidden'])
  assert.equal((await servers.visible()).length, 0, 'больше суток — скрыт')
  assert.deepEqual((await servers.applyChecks({ [app.id]: null })).length, 0, 'второй раз не сообщаем')
  assert.deepEqual((await servers.applyChecks({ [app.id]: { players: 3, max: 20, version: '1.20.1' } })).map((e) => e.kind), ['back'])
  assert.equal((await servers.visible())[0].players, 3)
  // «Играть»: по дням
  await servers.play(app.id)
  await servers.play(app.id)
  assert.deepEqual(servers.playStats(await servers.get(app.id)), { day: 2, week: 2 })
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
    },
  },
  {},
)
const env = { SKINS, FRIENDS: { idFromName: (n) => n, get: () => hub }, ADMIN_NICKS: 'Boss', TELEGRAM_TOKEN: TOKEN }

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
const sadmin = await register('SrvAdmin')
const partner = await register('Partner')
const player = await register('Player')
const admin = (op, body = {}, token = boss) => call('POST', `/api/admin/${op}`, { token, body })
assert.equal((await admin('admins', { add: 'SrvAdmin', role: 'serveradmin' })).status, 200)
assert.equal((await admin('admins', { add: 'Partner', role: 'partner' })).status, 200)
assert.deepEqual((await admin('me', {}, sadmin)).body.access, ['servers', 'telegram'])

// ---------- Заявка через бота ----------
const secret = await tg.hookSecret(TOKEN)
const from = { id: 777, username: 'mc_owner', first_name: 'Owner' }
const say = (text, extra = {}) =>
  call('POST', '/api/telegram/hook', { body: { update_id: 1, message: { text, ...extra, chat: { id: from.id, type: 'private' }, from } }, headers: { 'x-telegram-bot-api-secret-token': secret } })
const last = () => sent.filter((m) => m.chat_id === from.id).at(-1).text
await say('/start server')
assert.match(last(), /1\/7/)
await say('Ку')
assert.match(last(), /Название/, 'короткое название — переспрашивает')
await say('Крафт Лэнд')
await say('localhost')
assert.match(last(), /внешний адрес/)
await say('play.craftland.ru')
await say('1.20.1')
await say('Fabric')
await say('Выживание с друзьями и экономикой')
assert.match(last(), /6\/7/)
await say(undefined, { photo: [{ file_id: 'small', width: 90, height: 51, file_size: 2000 }, { file_id: 'big', width: 800, height: 450, file_size: 60_000 }] })
await say('discord.gg/craftland')
assert.match(last(), /Проверьте заявку[\s\S]*Картинка: есть/)
await say('отправить')
assert.match(last(), /Заявка отправлена/)
// Админу серверов — в колокольчик
let bell = (await call('POST', '/api/account/notices', { token: sadmin })).body
assert.match(bell.items[0].text, /Крафт Лэнд/)

// ---------- Админ серверов: одобрить ----------
assert.equal((await admin('servers', {}, player)).status, 403)
assert.equal((await admin('servers', {}, partner)).status, 403, 'партнёру — только своя карточка')
let r = await admin('servers', {}, sadmin)
assert.equal(r.status, 200)
const app = r.body.apps[0]
assert.deepEqual([app.status, app.data.loader, app.photo], ['open', 'fabric', 'big'])
r = await admin('servers/approve', { id: app.id, patch: { description: 'Выживание с друзьями, экономикой и кланами' } }, sadmin)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.server.image, true, 'картинка скачана из Telegram')
assert.match(last(), /добавлен в лаунчер/)
assert.equal((await admin('servers/approve', { id: app.id }, sadmin)).status, 409, 'дважды не одобрить')
const srvId = r.body.server.id

// Список для лаунчера — по пути, который пропускает релей
r = await call('GET', '/cosmetics/servers/list.json')
assert.equal(r.status, 200)
assert.equal(r.body.bot, 'hyt_bot')
assert.deepEqual(r.body.servers.map((s) => [s.name, s.address, s.image]), [['Крафт Лэнд', 'play.craftland.ru', true]])
r = await call('GET', `/cosmetics/srvimg/${srvId}.json`)
assert.equal(r.body.type, 'image/jpeg')
assert.equal(atob(r.body.data).charCodeAt(0), 0xff)

// Отклонить — с причиной, автору в Telegram
await say('/server')
for (const t of ['Второй', 'two.example.ru', '1.21', 'vanilla', 'Просто ванильный сервер', '-', '-', 'отправить']) await say(t)
const app2 = (await admin('servers', {}, sadmin)).body.apps.find((a) => a.status === 'open')
assert.equal((await admin('servers/reject', { id: app2.id }, sadmin)).status, 400, 'без причины нельзя')
assert.equal((await admin('servers/reject', { id: app2.id, note: 'Сервер не отвечает' }, sadmin)).status, 200)
assert.match(last(), /отклонена: Сервер не отвечает/)

// ---------- Партнёр ----------
assert.equal((await admin('servers/partner', { id: srvId, nick: 'Player' }, sadmin)).status, 400, 'без роли не привязать')
assert.equal((await admin('servers/partner', { id: srvId, nick: 'Partner' }, sadmin)).status, 200)
r = await admin('partner', {}, partner)
assert.equal(r.body.server.id, srvId)
r = await admin('partner/save', { patch: { news: 'Вайп в субботу!', address: 'evil.ru' } }, partner)
assert.equal(r.status, 200)
assert.deepEqual([r.body.server.news, r.body.server.address], ['Вайп в субботу!', 'play.craftland.ru'], 'адрес через «сохранить» не меняется')
// Смена адреса — заявкой
r = await admin('partner/address', { address: 'new.craftland.ru' }, partner)
assert.equal(r.status, 200)
assert.equal((await call('GET', '/cosmetics/servers/list.json')).body.servers[0].address, 'play.craftland.ru', 'до проверки — прежний')
const app3 = (await admin('servers', {}, sadmin)).body.apps.find((a) => a.kind === 'address' && a.status === 'open')
await admin('servers/approve', { id: app3.id }, sadmin)
assert.equal((await call('GET', '/cosmetics/servers/list.json')).body.servers[0].address, 'new.craftland.ru')
bell = (await call('POST', '/api/account/notices', { token: partner })).body
assert.match(bell.items[0].text, /Адрес сервера/)
// Картинка от партнёра
assert.equal((await admin('partner/image', { data: btoa('not an image') }, partner)).status, 400)
assert.equal((await admin('partner/image', { data: btoa(String.fromCharCode(...JPEG)) }, partner)).status, 200)
// Чужое — нельзя
assert.equal((await admin('servers/hide', { id: srvId, hidden: true }, partner)).status, 403)
assert.equal((await admin('money', {}, sadmin)).status, 403)

// «Играть» и статистика партнёра
await call('POST', '/api/servers/play', { body: { id: srvId } })
assert.deepEqual((await admin('partner', {}, partner)).body.stats, { day: 1, week: 1 })

// «Пожаловаться»: только с аккаунтом, с причиной, раз в сутки; уходит админу серверов
assert.equal((await call('POST', '/api/servers/report', { body: { id: srvId, reason: 'Гриферы' } })).status, 401)
assert.equal((await call('POST', '/api/servers/report', { token: player, body: { id: srvId, reason: '' } })).status, 400)
assert.equal((await call('POST', '/api/servers/report', { token: player, body: { id: 'nope', reason: 'Гриферы' } })).status, 404)
r = await call('POST', '/api/servers/report', { token: player, body: { id: srvId, reason: 'Гриферы' + String.fromCharCode(10) + 'и читеры' } })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.deepEqual(r.body, { ok: true })
assert.equal((await call('POST', '/api/servers/report', { token: player, body: { id: srvId, reason: 'ещё раз' } })).status, 429)
bell = (await call('POST', '/api/account/notices', { token: sadmin })).body
assert.match(bell.items[0].text, /Жалоба на сервер .* от Player: Гриферы и читеры/)

// Скрыть / вернуть / удалить
await admin('servers/hide', { id: srvId, hidden: true }, sadmin)
assert.equal((await call('GET', '/cosmetics/servers/list.json')).body.servers.length, 0)
await admin('servers/hide', { id: srvId, hidden: false }, sadmin)

// ---------- Проверка по крону ----------
let res = await P.checkServers(env, fakeConnect(statusReply({ version: { name: '1.20.1' }, players: { online: 5, max: 50 } })))
assert.equal(res.checked, 1)
assert.equal((await call('GET', '/cosmetics/servers/list.json')).body.servers[0].players, 5)

// ---------- «Состояние Hytpotchi» ----------
r = await admin('servers/health', {}, sadmin)
assert.equal(r.status, 200)
const byKey = Object.fromEntries(r.body.items.map((i) => [i.key, i]))
assert.equal(byKey.telegram.ok, true)
assert.equal(byKey.lava.ok, false)
assert.ok(byKey.site.lastError, 'красная проверка запомнена как последняя ошибка')

await admin('servers/remove', { id: srvId }, sadmin)
assert.equal(store.has(`srvimg:${srvId}`), false, 'картинка удалена вместе с сервером')

globalThis.fetch = realFetch
console.log('servers: все проверки пройдены')
