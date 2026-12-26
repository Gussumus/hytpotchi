// SMM и блогеры (ROADMAP 31): роли, посты с одобрением, отправка в каналы, код блогера и процент с покупок
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { LAVA_API } = await import(new URL('../src/shop.ts', import.meta.url).href)
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const { postText, publishPost } = await import(new URL('../src/smm-publish.ts', import.meta.url).href)

// ---------- Отправка в каналы (без сети) ----------
assert.equal(postText({ text: 'Привет', link: 'https://youtu.be/x' }, 100), 'Привет\n\nhttps://youtu.be/x')
assert.equal(postText({ text: 'a'.repeat(50), link: '' }, 10), `${'a'.repeat(9)}…`)
{
  const sent = []
  const fake = async (url, init) => {
    sent.push({ url, body: init.body })
    if (url.includes('api.telegram.org')) return Response.json({ ok: true, result: { message_id: 7 } })
    if (url.includes('discord.com')) return Response.json({ id: '1' })
    if (url.includes('api.vk.com')) return Response.json({ error: { error_msg: 'Access denied' } })
    throw new Error('нет такого адреса')
  }
  const post = { id: 'p1', text: 'Новое видео!', link: 'https://youtu.be/abc', channels: ['telegram', 'discord', 'vk'] }
  const config = { telegram: { chat: '@hytpotchi' }, discord: { webhook: 'https://discord.com/api/webhooks/1/abc' }, vk: { group: '123', token: 't'.repeat(30) } }
  const r = await publishPost(post, ['telegram', 'discord', 'vk'], config, 'bot-token', fake)
  assert.deepEqual(r.telegram, { ok: true, url: 'https://t.me/hytpotchi/7' })
  assert.deepEqual(r.discord, { ok: true })
  assert.equal(r.vk.ok, false)
  assert.match(r.vk.error, /Access denied/)
  assert.ok(sent[0].url.includes('botbot-token/sendMessage'))
  assert.equal(JSON.parse(sent[1].body).allowed_mentions.parse.length, 0, 'без @everyone')
  assert.ok(new URLSearchParams(sent[2].body).get('owner_id') === '-123')
  // VK не принял превью ссылки — второй раз без вложения, ссылка в тексте
  const vkCalls = []
  const vkFake = async (url, init) => {
    const p = new URLSearchParams(init.body)
    vkCalls.push(p)
    if (p.get('attachments')) return Response.json({ error: { error_msg: 'One of the parameters specified was missing or invalid: Violated: link_photo_sizing_rule. No photo given' } })
    return Response.json({ response: { post_id: 42 } })
  }
  const rv = await publishPost(post, ['vk'], config, undefined, vkFake)
  assert.deepEqual(rv.vk, { ok: true, url: 'https://vk.com/wall-123_42' })
  assert.equal(vkCalls.length, 2)
  assert.equal(vkCalls[1].get('attachments'), null)
  assert.ok(vkCalls[1].get('message').endsWith('https://youtu.be/abc'), 'ссылка в тексте')
  // Другая ошибка VK — без повтора
  vkCalls.length = 0
  await publishPost(post, ['vk'], config, undefined, async (u, init) => (vkCalls.push(init), Response.json({ error: { error_msg: 'Access denied' } })))
  assert.equal(vkCalls.length, 1)
  // Канал не настроен и нет сети — ошибка только у него
  const r2 = await publishPost(post, ['telegram', 'discord'], { discord: config.discord }, 'bot', async () => {
    throw new Error('offline')
  })
  assert.equal(r2.telegram.error, 'Канал Telegram не настроен')
  assert.match(r2.discord.error, /Нет связи: offline/)
}

// ---------- Сервер целиком ----------
const kvMock = (map) => ({
  async get(k) {
    const v = map.get(k)
    return v === undefined ? null : v
  },
  async put(k, v) {
    map.set(k, v)
  },
  async delete(k) {
    map.delete(k)
  },
  async list({ prefix = '' } = {}) {
    return { keys: [...map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }
  },
})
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
      async list({ prefix }) {
        return new Map([...hubStore].filter(([k]) => k.startsWith(prefix)))
      },
    },
  },
  {},
)
const SHOP = '1b6e9f2d-8c4a-4b7e-9d3f-2a5c8e1b4f7d'
const env = {
  SKINS: kvMock(new Map()),
  FRIENDS: { idFromName: (n) => n, get: () => hub },
  ADMIN_NICKS: 'Boss',
  LAVA_SHOP_ID: SHOP,
  LAVA_SECRET_KEY: 'test_secret',
  TELEGRAM_TOKEN: 'bot-token',
}
const call = async (path, body, token) => {
  const r = await worker.fetch(
    new Request(`https://skins.test${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'cf-connecting-ip': '1.2.3.4' },
    }),
    env,
  )
  return { status: r.status, body: await r.json().catch(() => null) }
}
const admin = (op, body, token) => call(`/api/admin/${op}`, body ?? {}, token)
const register = async (nick) => (await call('/api/account/register', { nick, password: 'correct horse 42' })).body.token

// Подменённые LAVA (счёт сразу оплачен) и каналы
const invoices = new Map()
const outbox = []
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (url.startsWith(LAVA_API)) {
    const body = JSON.parse(init.body)
    if (url.endsWith('/invoice/create')) {
      invoices.set(body.orderId, { id: 'inv', order_id: body.orderId, shop_id: SHOP, amount: body.sum, status: 'success' })
      return Response.json({ data: { id: 'inv', url: 'https://pay.lava.test/x' }, status: 200, status_check: true })
    }
    return Response.json({ data: invoices.get(body.orderId), status: 200, status_check: true })
  }
  if (url.includes('api.telegram.org')) {
    outbox.push({ url, body: init.body })
    return Response.json({ ok: true, result: { message_id: 42 } })
  }
  if (url.includes('discord.com/api/webhooks')) {
    outbox.push({ url, body: init.body })
    return Response.json({ id: '1' })
  }
  return realFetch(input, init)
}

const boss = await register('Boss')
const helper = await register('Helper')
const smm = await register('Smmer')
const blogger = await register('Streamer')
const viewer = await register('Viewer')
const other = await register('Other')

assert.equal((await admin('admins', { add: 'Helper' }, boss)).status, 200)

// Роли: SMM назначают владелец и админ; SMM сам — только блогеров
assert.equal((await admin('admins', { add: 'Smmer', role: 'smm' }, helper)).status, 200)
let me = (await admin('me', {}, smm)).body
assert.equal(me.role, 'smm')
assert.deepEqual(me.access, ['smm', 'telegram'])
assert.equal((await admin('admins', { add: 'Other', role: 'support' }, smm)).status, 403, 'SMM не раздаёт другие роли')
assert.equal((await admin('admins', {}, smm)).status, 403, 'и не видит команду')
let r = await admin('admins', { add: 'Streamer', role: 'promoter' }, smm)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.deepEqual(r.body, { promoters: ['streamer'] })
me = (await admin('me', {}, blogger)).body
assert.equal(me.role, 'promoter')
assert.deepEqual(me.access, ['promo', 'telegram'])

// Блогер видит только себя
for (const op of ['smm/posts', 'smm/bloggers', 'stats', 'admins']) assert.equal((await admin(op, {}, blogger)).status, 403, `блогеру нельзя ${op}`)
r = await admin('smm/me', {}, blogger)
assert.equal(r.body.blogger.code, 'STREAMER', 'код по умолчанию — ник')
assert.equal(r.body.blogger.percent, 10)
assert.equal(r.body.blogger.active, true)

// SMM не может публиковать, возвращать, менять каналы и деньги
for (const op of ['smm/publish', 'smm/reject', 'smm/channels/set', 'smm/payout', 'smm/blogger/set', 'stats']) {
  assert.equal((await admin(op, { id: 'x', nick: 'Streamer' }, smm)).status, 403, `SMM нельзя ${op}`)
}

// Каналы — только владелец; секреты наружу не отдаются
assert.equal((await admin('smm/channels/set', { channels: { telegram: { chat: '@hytpotchi' } } }, helper)).status, 403)
assert.equal((await admin('smm/channels/set', { channels: { telegram: { chat: 'not a chat' } } }, boss)).status, 400)
assert.equal((await admin('smm/channels/set', { channels: { discord: { webhook: 'https://evil.test/hook' } } }, boss)).status, 400)
r = await admin(
  'smm/channels/set',
  { channels: { telegram: { chat: '@hytpotchi' }, discord: { webhook: 'https://discord.com/api/webhooks/123/secretpart-ABCD' } } },
  boss,
)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.deepEqual(r.body.channels, { telegram: { chat: '@hytpotchi' }, discord: { webhook: '…ABCD' }, vk: null })
assert.ok(!JSON.stringify((await admin('smm/channels', {}, helper)).body).includes('secretpart'))
// Вебхук не прислали заново — остаётся прежний
r = await admin('smm/channels/set', { channels: { discord: { webhook: '' } } }, boss)
assert.equal(r.body.channels.discord.webhook, '…ABCD')
// В журнал секрет не попал
const journal = JSON.stringify((await admin('journal', {}, boss)).body)
assert.ok(!journal.includes('secretpart'), 'вебхук не пишется в журнал')

// Пост: проверка ввода
assert.equal((await admin('smm/save', { post: { text: '', channels: ['telegram'] } }, smm)).status, 400)
assert.equal((await admin('smm/save', { post: { text: 'x', channels: [] } }, smm)).status, 400)
assert.equal((await admin('smm/save', { post: { text: 'x', link: 'javascript:alert(1)', channels: ['telegram'] } }, smm)).status, 400)
r = await admin('smm/save', { post: { text: 'Новое видео про Hytpotchi!', link: 'https://youtu.be/abc', channels: ['telegram', 'discord', 'nope'] } }, smm)
assert.equal(r.status, 200, JSON.stringify(r.body))
const post = r.body.post
assert.deepEqual(post.channels, ['telegram', 'discord'])
assert.equal(post.status, 'draft')
assert.equal(post.author, 'smmer')

// Публиковать черновик нельзя — сначала на одобрение
assert.equal((await admin('smm/publish', { id: post.id }, helper)).status, 409)
assert.equal((await admin('smm/submit', { id: post.id }, smm)).status, 200)
assert.equal((await admin('me', {}, boss)).body.smmReview, 1, 'владелец видит пост на одобрении')
assert.equal((await admin('smm/save', { post: { id: post.id, text: 'правка', channels: ['telegram'] } }, smm)).status, 409, 'отправленный не правят')

// Вернуть на доработку → автор правит и отправляет снова
assert.equal((await admin('smm/reject', { id: post.id, note: 'Добавь ссылку на сайт' }, helper)).status, 200)
r = (await admin('smm/posts', {}, smm)).body.posts[0]
assert.equal(r.status, 'rejected')
assert.equal(r.note, 'Добавь ссылку на сайт')
assert.equal((await admin('smm/save', { post: { id: post.id, text: 'Новое видео! Сайт: hytpotchi', link: 'https://youtu.be/abc', channels: ['telegram', 'discord'] } }, smm)).status, 200)
assert.equal((await admin('smm/submit', { id: post.id }, smm)).status, 200)

// Публикация админом
outbox.length = 0
r = await admin('smm/publish', { id: post.id }, helper)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.post.status, 'published')
assert.equal(r.body.post.results.telegram.url, 'https://t.me/hytpotchi/42')
assert.equal(r.body.post.publishedBy, 'Helper')
assert.equal(outbox.length, 2)
assert.equal(JSON.parse(outbox[0].body).chat_id, '@hytpotchi')
assert.ok(JSON.parse(outbox[0].body).text.includes('https://youtu.be/abc'))
assert.equal((await admin('smm/publish', { id: post.id }, helper)).status, 409, 'второй раз не публикуется')
assert.equal((await admin('smm/delete', { id: post.id }, smm)).status, 409, 'опубликованный SMM не удаляет')

// Канал не настроен — пост «не всё ушло», повтор отправляет только туда, куда не дошло
r = await admin('smm/save', { post: { text: 'Второй пост', channels: ['telegram', 'vk'] } }, smm)
const second = r.body.post.id
await admin('smm/submit', { id: second }, smm)
outbox.length = 0
r = await admin('smm/publish', { id: second }, boss)
assert.equal(r.body.post.status, 'failed')
assert.equal(r.body.post.results.vk.error, 'VK не настроен')
assert.equal(outbox.length, 1)
outbox.length = 0
r = await admin('smm/publish', { id: second }, boss)
assert.equal(outbox.length, 0, 'в Telegram второй раз не шлём')
assert.equal(r.body.post.status, 'failed')

// ---------- Блогер: код и процент ----------
assert.deepEqual((await call('/api/promo/me', {}, viewer)).body, { canEnter: true, enterUntil: (await call('/api/promo/me', {}, viewer)).body.enterUntil, blogger: null })
assert.equal((await call('/api/promo/enter', { code: 'NOPE1' }, viewer)).status, 404)
assert.equal((await call('/api/promo/enter', { code: 'streamer' }, blogger)).status, 400, 'свой код нельзя')
r = await call('/api/promo/enter', { code: ' streamer ' }, viewer)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.blogger, 'Streamer')
assert.equal(r.body.canEnter, false)
assert.equal((await call('/api/promo/enter', { code: 'STREAMER' }, viewer)).status, 409, 'второй раз нельзя')
assert.equal((await call('/api/promo/enter', { code: 'STREAMER' })).status, 401, 'без входа нельзя')

// Владелец ставит 15%
assert.equal((await admin('smm/blogger/set', { nick: 'Streamer', percent: 99 }, boss)).status, 400)
assert.equal((await admin('smm/blogger/set', { nick: 'Streamer', percent: 15 }, helper)).status, 403, 'деньги — только владелец')
assert.equal((await admin('smm/blogger/set', { nick: 'Streamer', percent: 15 }, boss)).status, 200)

// Покупка приведённого игрока → начисление; покупка другого — нет
const buy = async (token, nick, item) => {
  const b = await call('/api/shop/buy', { nick, item }, token)
  assert.equal(b.status, 200, JSON.stringify(b.body))
  const p = await call(`/api/shop/payment/${b.body.paymentId}`, undefined, token)
  assert.equal(p.body.status, 'succeeded')
  return b.body.paymentId
}
const paid = await buy(viewer, 'Viewer', 'crown')
await buy(other, 'Other', 'crown')
// Повторная проверка того же счёта не начисляет второй раз
await call(`/api/shop/payment/${paid}`, undefined, viewer)
let stat = (await admin('smm/me', {}, blogger)).body.blogger
assert.equal(stat.players, 1)
assert.equal(stat.sales, 1)
assert.ok(stat.revenue > 0)
assert.equal(stat.earned, Math.floor(stat.revenue * 15), 'копейки: 15% от суммы')
assert.equal(stat.owed, stat.earned)
assert.equal(stat.lastSales[0].nick, 'Viewer')
assert.deepEqual(stat.recent.map((x) => x.nick), ['Viewer'])

// SMM видит всех блогеров
r = await admin('smm/bloggers', {}, smm)
assert.equal(r.body.bloggers.length, 1)
assert.equal(r.body.bloggers[0].nick, 'Streamer')

// Выплата: не больше долга, отмечает владелец
assert.equal((await admin('smm/payout', { nick: 'Streamer', sum: 999999 }, boss)).status, 409)
assert.equal((await admin('smm/payout', { nick: 'Streamer', sum: -1 }, boss)).status, 400)
r = await admin('smm/payout', { nick: 'Streamer', sum: stat.earned / 100, note: 'перевод на карту' }, boss)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.blogger.owed, 0)
assert.equal(r.body.blogger.payouts[0].note, 'перевод на карту')

// Смена кода: старый перестаёт работать
assert.equal((await admin('smm/blogger/set', { nick: 'Streamer', code: 'stream-2' }, boss)).status, 200)
const late = await register('Late')
assert.equal((await call('/api/promo/enter', { code: 'STREAMER' }, late)).status, 404)
assert.equal((await call('/api/promo/enter', { code: 'STREAM2' }, late)).status, 200)

// Блогера убрали из роли — код не работает, статистика остаётся
assert.equal((await admin('admins', { remove: 'streamer', role: 'promoter' }, smm)).status, 200)
const late2 = await register('Late2')
assert.equal((await call('/api/promo/enter', { code: 'STREAM2' }, late2)).status, 404)
assert.equal((await admin('me', {}, blogger)).status, 403)
// Вернули — код снова работает
assert.equal((await admin('admins', { add: 'Streamer', role: 'promoter' }, smm)).status, 200)
assert.equal((await call('/api/promo/enter', { code: 'STREAM2' }, late2)).status, 200)
stat = (await admin('smm/me', {}, blogger)).body.blogger
assert.equal(stat.players, 3)
assert.equal(stat.code, 'STREAM2')

// Через 30 дней после регистрации код не ввести
const oldUser = await register('OldOne')
const acc = [...hubStore.entries()].find(([k, v]) => k.startsWith('acc:') && v.nick === 'OldOne')
acc[1].created -= 31 * 86_400_000
hubStore.set(acc[0], acc[1])
assert.equal((await call('/api/promo/enter', { code: 'STREAM2' }, oldUser)).status, 409)

// STARLOCS is the only promotional bundle; use a test-only catalog item, never a production grant.
{
  const { owned } = await import('../src/shop.ts')
  const { plusRecord, extendPlus } = await import('../src/plus.ts')
  const paidUser = await register('PromoPaid')
  const firstUser = await register('PromoFirst')
  const invalidUser = await register('PromoInvalid')
  const foreignUser = await register('PromoForeign')
  const retryUser = await register('PromoRetry')
  const day = 86_400_000
  assert.equal((await admin('smm/blogger/set', { nick: 'Streamer', code: 'STARLOCS' }, boss)).status, 200)
  // Missing cosmetic config must not consume the code.
  assert.equal((await call('/api/promo/enter', { code: 'STARLOCS' }, firstUser)).status, 503)
  assert.equal((await call('/api/promo/me', {}, firstUser)).body.canEnter, true)
  const originalCatalog = await env.SKINS.get('models:index')
  await env.SKINS.put('models:index', JSON.stringify([{ id: 'end_hatt', name: 'Dragon head test model', slot: 'head', price: 99, rev: 1, meshes: [], files: [], by: 'test', at: Date.now() }]))
  assert.equal((await call('/api/promo/enter', { code: 'STARLOCS' })).status, 401)
  assert.equal((await call('/api/promo/enter', { code: 'NOPE', rewardItem: 'horns' }, invalidUser)).status, 404)
  assert.equal((await call('/api/promo/enter', { code: 'STARLOCS' }, blogger)).status, 400)
  assert.equal((await call('/api/promo/enter', { code: 'STARLOCS' }, oldUser)).status, 409)
  const before = Date.now()
  assert.equal((await call('/api/promo/enter', { code: ' starlocs ', rewardItem: 'crown' }, firstUser)).status, 200)
  assert.deepEqual(await owned(env, 'PromoFirst'), ['end_hatt'])
  const first = await plusRecord(env, 'PromoFirst')
  assert.ok(first.until >= before + day && first.until <= Date.now() + day)
  assert.equal(first.paidUntil, 0)
  assert.equal(first.history.length, 1)
  assert.equal(first.history[0].days, 1)
  assert.equal(first.history[0].by, 'STARLOCS')
  assert.equal((await call('/api/promo/enter', { code: 'STARLOCS' }, firstUser)).status, 409)
  await Promise.all([call('/api/promo/me', {}, firstUser), call('/api/promo/me', {}, firstUser)])
  assert.equal((await plusRecord(env, 'PromoFirst')).until, first.until)
  assert.deepEqual(await owned(env, 'PromoFirst'), ['end_hatt'])
  // Active subscribers keep their paid time; promotional day extends existing active access.
  const paid = await extendPlus(env, 'PromoPaid', 5, { kind:'admin', by:'test' })
  assert.equal((await call('/api/promo/enter', { code: 'STARLOCS' }, paidUser)).status, 200)
  const after = await plusRecord(env, 'PromoPaid')
  assert.equal(after.until, paid.until + day)
  assert.equal(after.paidUntil, paid.paidUntil)
  // Simulate transient failure after valid promo attribution but before the Plus write.
  const put = env.SKINS.put
  env.SKINS.put = async (key, val) => { if (key === 'plus:promoretry') throw new Error('test-only write failure'); return put(key, val) }
  assert.equal((await call('/api/promo/enter', { code: 'STARLOCS' }, retryUser)).status, 200)
  assert.deepEqual(await owned(env, 'PromoRetry'), ['end_hatt'])
  assert.equal((await plusRecord(env, 'PromoRetry')).until, 0)
  env.SKINS.put = put
  const account = [...hubStore.values()].find((v) => v?.nick === 'PromoRetry' && v.promoReward)
  const leaseKey = `smm:prize:${account.id}`
  assert.ok(hubStore.get(leaseKey)?.lease)
  hubStore.set(leaseKey, { ...hubStore.get(leaseKey), until: 0 })
  await call('/api/promo/me', {}, retryUser)
  assert.equal((await plusRecord(env, 'PromoRetry')).history.length, 1)
  assert.equal(hubStore.get(leaseKey).done, true)
  // Existing activations aren't backfilled, and ordinary codes cannot be supplied a reward item.
  await call('/api/promo/me', {}, viewer)
  assert.equal((await plusRecord(env, 'Viewer')).history.length, 0)
  assert.equal((await admin('smm/blogger/set', { nick: 'Streamer', code: 'STREAM2' }, boss)).status, 200)
  assert.equal((await call('/api/promo/enter', { code: 'STREAM2', rewardItem: 'horns' }, foreignUser)).status, 200)
  assert.deepEqual(await owned(env, 'PromoForeign'), [])
  assert.equal((await plusRecord(env, 'PromoForeign')).history.length, 0)
  if (originalCatalog === null) await env.SKINS.delete('models:index')
  else await env.SKINS.put('models:index', originalCatalog)
  await (await import('../src/cosmetics-custom.ts')).exclusiveIds(env)
  console.log('STARLOCS: verified reward, active Plus, retries and ordinary codes')
}

// ---------- Оценка обновления (ROADMAP 30) ----------
assert.equal((await call('/api/rate/vote', { version: '2.9.0', vote: 'up' })).status, 401, 'только с аккаунтом')
assert.equal((await call('/api/rate/vote', { version: 'x', vote: 'up' }, viewer)).status, 400)
assert.equal((await call('/api/rate/vote', { version: '2.9.0', vote: 'meh' }, viewer)).status, 400)
assert.deepEqual((await call('/api/rate/me', { version: '2.9.0' }, viewer)).body, { vote: null, text: '' })
assert.deepEqual((await call('/api/rate/vote', { version: '2.9.0', vote: 'down', text: ' лагает ' }, viewer)).body, { vote: 'down', text: 'лагает' })
await call('/api/rate/vote', { version: '2.9.0', vote: 'up' }, other)
await call('/api/rate/vote', { version: '2.8.0', vote: 'up', text: 'класс' }, other)
// Передумал — голос меняется, комментарий заменяется
await call('/api/rate/vote', { version: '2.9.0', vote: 'up', text: 'починили' }, viewer)
assert.deepEqual((await call('/api/rate/me', { version: '2.9.0' }, viewer)).body, { vote: 'up', text: 'починили' })
r = await admin('ratings', {}, boss)
assert.deepEqual(r.body.versions.map((v) => [v.version, v.up, v.down]), [['2.9.0', 2, 0], ['2.8.0', 1, 0]])
assert.equal(r.body.versions[0].comments.length, 1)
assert.equal(r.body.versions[0].comments[0].text, 'починили')
assert.equal(r.body.versions[0].comments[0].user, undefined, 'id аккаунта наружу не отдаём')
assert.equal((await admin('ratings', {}, smm)).status, 403, 'итоги — только команде со статистикой')
// Значки: «Критик» за оценку, «Зритель» за код блогера
{
  const achOf = async (nick) => (await call(`/api/achievements/${nick}`)).body.achievements.map((x) => x.id)
  assert.ok((await achOf('Viewer')).includes('critic'))
  assert.ok((await achOf('Viewer')).includes('viewer'), 'Viewer вводил код блогера')
  assert.ok(!(await achOf('Helper')).includes('critic'))
}

// ---------- Автопосты (ROADMAP 15) ----------
{
  const { autoCron, releaseNotes } = await import(new URL('../src/smm-auto.ts', import.meta.url).href)
  // «Что нового» из latest.json: только изменения, без инструкции по установке
  const body = '## Что нового\n**Косметика крутится**\n- 🎩 Предметы в каталоге видно сразу\n- 🐞 Исправления\n---\nСкачайте установщик ниже.'
  assert.equal(releaseNotes(body), 'Косметика крутится\n• 🎩 Предметы в каталоге видно сразу\n• 🐞 Исправления')
  assert.equal(releaseNotes('Скачайте установщик ниже.'), '', 'старый релиз без «Что нового»')
  assert.equal(releaseNotes(undefined), '')
  const posts = async () => (await admin('smm/posts', {}, boss)).body.posts
  // Объявление уходит в каналы сразу
  let n = outbox.length
  r = await admin('announce', { text: 'Сегодня турнир в 18:00' }, boss)
  assert.equal(r.status, 200)
  assert.equal(r.body.shared, 'published')
  assert.ok(outbox.length > n && outbox.at(-1).body.includes('Сегодня турнир'))
  let p = (await posts())[0]
  assert.equal(p.author, '@auto')
  assert.equal(p.status, 'published')
  // Пустое объявление (снять) — никуда не уходит
  n = outbox.length
  await admin('announce', { text: '' }, boss)
  assert.equal(outbox.length, n)

  // Выключили объявления — не уходят; настройку меняет только владелец
  assert.equal((await admin('smm/auto/set', { auto: { announce: false } }, helper)).status, 403)
  assert.equal((await admin('smm/auto/set', { auto: { announce: false, link: 'https://hytpotchi.test' } }, boss)).body.auto.announce, false)
  n = outbox.length
  await admin('announce', { text: 'Тихое объявление' }, boss)
  assert.equal(outbox.length, n)

  // Крон: акция — один раз; новая версия — первую только запоминаем, следующую постим один раз
  let latest = '2.8.0'
  const sent = []
  const fake = async (url, init = {}) => {
    if (url.includes('latest.json')) return Response.json({ version: latest, notes: latest === '2.9.0' ? body : 'Скачайте установщик ниже.' })
    sent.push(String(init.body ?? ''))
    if (url.includes('api.telegram.org')) return Response.json({ ok: true, result: { message_id: 1 } })
    return Response.json({ id: '1' })
  }
  const newYear = Date.UTC(2026, 11, 21, 12)
  await autoCron(env, fake, newYear)
  assert.ok(sent.some((b) => b.includes('Акция «Новый год»') && b.includes('10 января')), 'акция ушла')
  assert.ok(!sent.some((b) => b.includes('Вышла')), 'первую увиденную версию не постим')
  const count = sent.length
  await autoCron(env, fake, newYear + 300_000)
  assert.equal(sent.length, count, 'повторно — ничего')
  latest = '2.9.0'
  await autoCron(env, fake, newYear + 600_000)
  assert.ok(sent.some((b) => b.includes('Вышла Hytpotchi 2.9.0') && b.includes('hytpotchi.test')))
  assert.ok(sent.some((b) => b.includes('Предметы в каталоге видно сразу') && !b.includes('Скачайте')), 'в посте — что нового')
  const after = sent.length
  await autoCron(env, fake, newYear + 900_000)
  assert.equal(sent.length, after)
}

globalThis.fetch = realFetch
console.log('smm: все проверки пройдены')
