// Тест админки в Telegram: подпись входа, привязка по коду, вебхук, права ролей, журнал, уведомления команде
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const tg = await import(new URL('../src/tgadmin.ts', import.meta.url).href)

const TOKEN = '123456:test-token'

/** initData так, как его подписывает Telegram */
function initData(user, authDate = Math.floor(Date.now() / 1000), token = TOKEN) {
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: 'AAE', user: JSON.stringify(user) })
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'))
  return params.toString()
}

// ---------- Подпись initData ----------
const owner = { id: 111, username: 'boss_tg', first_name: 'Boss' }
assert.deepEqual(await tg.verifyInitData(TOKEN, initData(owner)), { id: 111, name: '@boss_tg' })
assert.equal(await tg.verifyInitData(TOKEN, initData(owner, undefined, '999:other')), null, 'подпись чужого бота')
assert.equal(await tg.verifyInitData(TOKEN, initData(owner).replace('boss_tg', 'evil')), null, 'подменённые данные')
assert.equal(await tg.verifyInitData(TOKEN, initData(owner, Math.floor(Date.now() / 1000) - 2 * 86_400)), null, 'старше суток')
assert.equal(await tg.verifyInitData(TOKEN, ''), null)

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

// Подменённый Telegram: запоминаем, что бот отправил
const sent = []
const calls = []
let webhookUrl = ''
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (!url.startsWith('https://api.telegram.org/')) return realFetch(input, init)
  const method = url.split('/').pop().split('?')[0]
  const body = init.body ? JSON.parse(init.body) : {}
  calls.push({ method, body })
  if (method === 'sendMessage') sent.push(body)
  if (method === 'getMe') return Response.json({ ok: true, result: { username: 'hyt_bot' } })
  if (method === 'setWebhook') webhookUrl = body.url
  if (method === 'getWebhookInfo') return Response.json({ ok: true, result: { url: webhookUrl } })
  if (method === 'getUpdates') return Response.json({ ok: true, result: [] })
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
const supp = await register('Helper')
const maker = await register('Maker')
const player = await register('Player')
await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Helper', role: 'support' } })
await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Maker', role: 'modeler' } })

// Включить бота: только владелец; вебхук с секретом и кнопка меню
assert.equal((await call('POST', '/api/admin/server/telegram', { token: supp, body: {} })).status, 403)
let r = await call('POST', '/api/admin/server/telegram', { token: boss, body: {} })
assert.equal(r.status, 200, JSON.stringify(r.body))
const hook = calls.find((c) => c.method === 'setWebhook').body
assert.equal(hook.url, 'https://skins.test/api/telegram/hook')
assert.equal(hook.secret_token, await tg.hookSecret(TOKEN))
assert.equal(calls.find((c) => c.method === 'setChatMenuButton' && !c.body.chat_id).body.menu_button.web_app.url, 'https://skins.test/tg/app?player')
assert.ok(calls.find((c) => c.method === 'setMyCommands'), 'меню команд бота')

// Страница мини-приложения
r = await call('GET', '/tg/app')
assert.equal(r.status, 200)
assert.match(r.body, /telegram-web-app\.js/)

// Привязка: код в лаунчере → /start <код> боту
assert.equal((await call('POST', '/api/admin/telegram', { token: maker, body: {} })).status, 200)
r = await call('POST', '/api/admin/telegram/code', { token: boss, body: {} })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.match(r.body.link, /^https:\/\/t\.me\/hyt_bot\?start=[a-z2-9]{9}$/)
const code = r.body.code
const update = (text, from) => ({ update_id: 1, message: { text, chat: { id: from.id, type: 'private' }, from } })
const hookCall = (u, secret) => call('POST', '/api/telegram/hook', { body: u, headers: { 'x-telegram-bot-api-secret-token': secret } })
assert.equal((await hookCall(update(`/start ${code}`, owner), 'wrong')).status, 403, 'вебхук без секрета не принимаем')
const secret = await tg.hookSecret(TOKEN)
await hookCall(update(`/start ${code}`, owner), secret)
assert.match(sent.at(-1).text, /привязан к аккаунту Boss/)
assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].web_app.url, 'https://skins.test/tg/app')
await hookCall(update(`/start ${code}`, { id: 999, first_name: 'Чужой' }), secret)
assert.match(sent.at(-1).text, /не подошёл/, 'код одноразовый')
assert.doesNotMatch(sent.at(-1).text, /Админ|админк/i, 'чужому про админку не пишем')
assert.equal(sent.at(-1).reply_markup, undefined, 'чужому — без кнопки «Админка»')
const menuOf = (id) => calls.filter((c) => c.method === 'setChatMenuButton' && c.body.chat_id === id).at(-1)?.body.menu_button
assert.equal(menuOf(111).web_app.url, 'https://skins.test/tg/app', 'привязавшему — кнопка «Админка»')
assert.equal(menuOf(999), undefined)
await hookCall(update('привет', { id: 999, first_name: 'Чужой' }), secret)
assert.doesNotMatch(sent.at(-1).text, /Админ|админк|Для команды/i)
r = await call('POST', '/api/admin/telegram', { token: boss, body: {} })
assert.deepEqual(r.body.linked, { id: 111, name: '@boss_tg' })
// Владелец стал чатом оповещений
r = await call('POST', '/api/admin/server', { token: boss, body: {} })
assert.equal(r.body.monitor.chat, '@boss_tg')

// Вход в мини-приложение
assert.equal((await call('POST', '/api/tg/session', { body: { initData: 'hash=bad' } })).status, 401)
assert.equal((await call('POST', '/api/tg/session', { body: { initData: initData({ id: 222, first_name: 'Кто-то' }) } })).status, 403, 'не привязан')
r = await call('POST', '/api/tg/session', { body: { initData: initData(owner) } })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.role, 'owner')
assert.deepEqual(r.body.access, ['support', 'servers', 'review', 'models', 'money'])
const ses = { 'x-tg-session': r.body.session }

// Игрок пишет в поддержку — уведомление в Telegram с кнопкой
sent.length = 0
await call('POST', '/api/support/send', { token: player, body: { text: 'Не запускается игра' } })
assert.equal(sent.length, 1, 'владельцу — одно сообщение')
assert.match(sent[0].text, /Новое обращение от Player/)

// Действия из Telegram
r = await call('POST', '/api/tg/admin/support', { headers: ses, body: {} })
assert.equal(r.status, 200)
const thread = r.body.threads.find((t) => t.nick === 'Player')
r = await call('POST', '/api/tg/admin/support/reply', { headers: ses, body: { userId: thread.userId, text: 'Обновите Java' } })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal((await call('POST', '/api/tg/admin/server', { headers: ses, body: {} })).status, 403, 'сервер — только в лаунчере')
assert.equal((await call('POST', '/api/tg/admin/journal', { headers: ses, body: {} })).status, 403)
assert.equal((await call('POST', '/api/tg/admin/support', { headers: { 'x-tg-session': 'f'.repeat(48) }, body: {} })).status, 401)
// В журнале — с источником telegram
r = await call('POST', '/api/admin/journal', { token: boss, body: {} })
const reply = r.body.entries.find((e) => e.op === 'support/reply')
assert.equal(reply.source, 'telegram')
assert.equal(reply.by, 'Boss')

// «Поддержка»: обращения да, модели нет; модельер — не войдёт
r = await call('POST', '/api/admin/telegram/code', { token: supp, body: {} })
const helperTg = { id: 333, username: 'helper_tg' }
await hookCall(update(`/start ${r.body.code}`, helperTg), secret)
r = await call('POST', '/api/tg/session', { body: { initData: initData(helperTg) } })
assert.deepEqual(r.body.access, ['support'])
const hs = { 'x-tg-session': r.body.session }
assert.equal((await call('POST', '/api/tg/admin/support', { headers: hs, body: {} })).status, 200)
assert.equal((await call('POST', '/api/tg/admin/models/approve', { headers: hs, body: { id: 'x' } })).status, 403)
// Бухгалтер и админ серверов: в Telegram — только свои разделы
for (const [nick, roleKey, tgUser, access, okOp, noOp] of [
  ['Counter', 'accountant', { id: 444, username: 'counter_tg' }, ['money'], 'money', 'servers'],
  ['SrvAdmin', 'serveradmin', { id: 555, username: 'srv_tg' }, ['servers'], 'servers', 'money'],
]) {
  const token = await register(nick)
  assert.equal((await call('POST', '/api/admin/admins', { token: boss, body: { add: nick, role: roleKey } })).status, 200)
  const c = await call('POST', '/api/admin/telegram/code', { token, body: {} })
  assert.equal(c.status, 200, JSON.stringify(c.body))
  await hookCall(update(`/start ${c.body.code}`, tgUser), secret)
  const sr = await call('POST', '/api/tg/session', { body: { initData: initData(tgUser) } })
  assert.equal(sr.status, 200, `${nick}: ${JSON.stringify(sr.body)}`)
  assert.deepEqual(sr.body.access, access)
  const h = { 'x-tg-session': sr.body.session }
  assert.equal((await call('POST', `/api/tg/admin/${okOp}`, { headers: h, body: {} })).status, 200, `${nick}: ${okOp}`)
  assert.equal((await call('POST', `/api/tg/admin/${noOp}`, { headers: h, body: {} })).status, 403, `${nick}: ${noOp}`)
  assert.equal((await call('POST', '/api/tg/admin/support', { headers: h, body: {} })).status, 403)
  assert.equal((await call('POST', '/api/tg/admin/events/publish', { headers: h, body: { id: 'x' } })).status, 403)
}
// Владелец: новые разделы открываются
for (const op of ['servers', 'events', 'smm/posts', 'money']) {
  const x = await call('POST', `/api/tg/admin/${op}`, { headers: ses, body: {} })
  assert.equal(x.status, 200, `${op}: ${JSON.stringify(x.body)}`)
}
// Новое обращение — и «Поддержке» тоже
sent.length = 0
await call('POST', '/api/support/send', { token: await register('Second'), body: { text: 'Помогите' } })
assert.deepEqual(sent.map((s) => s.chat_id).sort(), [111, 333])

// Сняли роль — сеанс перестаёт работать сразу
await call('POST', '/api/admin/admins', { token: boss, body: { remove: 'helper', role: 'support' } })
assert.equal((await call('POST', '/api/tg/admin/support', { headers: hs, body: {} })).status, 401)

// Отвязать
await call('POST', '/api/admin/telegram/unlink', { token: boss, body: {} })
assert.deepEqual(menuOf(111), { type: 'commands' }, 'отвязал — кнопка «Админка» пропала')
assert.equal((await call('POST', '/api/tg/session', { body: { initData: initData(owner) } })).status, 403)

// Аудит С4: после выкладки сервера меню бота обновляется само — один раз на версию, вебхук не трогаем
{
  const before = calls.length
  assert.equal(await tg.refreshBotAfterDeploy(env, 'v1'), true)
  const made = calls.slice(before).map((c) => c.method)
  assert.ok(made.includes('setMyCommands') && made.includes('setChatMenuButton'), made.join(','))
  assert.ok(!made.includes('setWebhook'), 'вебхук не трогаем')
  const again = calls.length
  assert.equal(await tg.refreshBotAfterDeploy(env, 'v1'), false, 'та же версия — Telegram не спрашиваем')
  assert.equal(calls.length, again)
  assert.equal(await tg.refreshBotAfterDeploy(env, 'v2'), true, 'новая выкладка')
  // Бот не включён — до следующей выкладки Telegram не спрашиваем
  webhookUrl = ''
  assert.equal(await tg.refreshBotAfterDeploy(env, 'v3'), false)
  const n = calls.length
  assert.equal(await tg.refreshBotAfterDeploy(env, 'v3'), false)
  assert.equal(calls.length, n)
  assert.equal(await tg.refreshBotAfterDeploy({ ...env, TELEGRAM_TOKEN: undefined }, 'v4'), false)
}


const applicant = {id: 998, first_name:'Игрок'}
await hookCall(update('/app',applicant),secret)
assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].web_app.url,'https://skins.test/tg/app?player')
assert.equal(sent.at(-1).reply_markup.inline_keyboard.length,1)
assert.match((await call('GET','/tg/app?player')).body,/Отправить на проверку/)
const requestPlayer = (who, data) => call('POST', '/api/tg/player'+(data?'/apply':''), {body:{initData:initData(who),data,tg:owner}})
const fields = {name:'Тестовый мир',address:'play.craftland.ru',version:'1.20.1',loader:'vanilla',description:'Добро пожаловать в новый мир'}
assert.equal((await call('POST','/api/tg/player/apply',{body:{data:fields}})).status,401)
assert.equal((await requestPlayer(applicant,fields)).status,200)
assert.equal((await requestPlayer(applicant,fields)).status,409)
assert.equal((await requestPlayer(applicant)).body.apps[0].status,'open')
assert.deepEqual((await requestPlayer(owner)).body.apps,[])
assert.equal((await call('POST','/api/tg/team',{body:{initData:initData(applicant)}})).status,403)
for(const [i,roleKey] of ['admin','moderator','modeler','designer','organizer','partner','promoter','smm','accountant','serveradmin','support'].entries()){
  const nick='Mobile'+i
  const token=await register(nick)
  const who={id:800+i,first_name:nick}
  const admin=(op,body={})=>call('POST','/api/admin/'+op,{token,body})
  assert.equal((await call('POST','/api/admin/admins',{token:boss,body:{add:nick,role:roleKey}})).status,200,roleKey)
  const link=await admin('telegram/code')
  await hookCall(update('/start '+link.body.code,who),secret)
  const login=await call('POST','/api/tg/team',{body:{initData:initData(who)}})
  assert.equal(login.status,200,roleKey)
  const mobile=op=>call('POST','/api/admin/'+op,{headers:{'x-hyt-team':login.body.session},body:{}})
  assert.deepEqual((await mobile('me')).body,(await admin('me')).body)
  assert.equal((await mobile('server')).status,403)
  if(roleKey==='serveradmin'){
    const app=(await mobile('servers')).body.apps.find(a=>a.data.address===fields.address)
    assert.equal((await call('POST','/api/admin/servers/approve',{headers:{'x-hyt-team':login.body.session},body:{id:app.id}})).status,200)
    assert.equal((await requestPlayer(applicant)).body.apps[0].status,'approved')
    assert.equal((await requestPlayer(applicant)).body.servers[0].address,fields.address)
  }
  await admin('telegram/unlink')
  assert.equal((await mobile('me')).status,403)
}
globalThis.fetch = realFetch
console.log('telegram: все проверки пройдены')
