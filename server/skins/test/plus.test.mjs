// Тест подписки Plus (ROADMAP 26): покупка, подарок, скидка, предмет месяца, возврат, пробник, голосование, плащ
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { CATALOG } = await import(new URL('../src/cosmetics.ts', import.meta.url).href)
const { LAVA_API, lavaSign } = await import(new URL('../src/shop.ts', import.meta.url).href)

// KV и хаб аккаунтов в памяти — как в worker.test.mjs
const store = new Map()
const SKINS = {
  async get(key) {
    return store.get(key) ?? null
  },
  async put(key, value) {
    store.set(key, value)
  },
  async delete(key) {
    store.delete(key)
  },
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort()
    const from = cursor ? Number(cursor) : 0
    const keys = all.slice(from, from + limit).map((name) => ({ name }))
    const done = from + limit >= all.length
    return { keys, list_complete: done, cursor: done ? undefined : String(from + limit) }
  },
}
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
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
const base = { SKINS, FRIENDS: { idFromName: (n) => n, get: () => hub } }
const SHOP = '1b6e9f2d-8c4a-4b7e-9d3f-2a5c8e1b4f7d'
const env = { ...base, LAVA_SHOP_ID: SHOP, LAVA_SECRET_KEY: 'test_secret', LAVA_ADDITIONAL_KEY: 'test_extra', ADMIN_NICKS: 'Boss' }
const call = (method, path, { body, token, e = env } = {}) =>
  worker.fetch(
    new Request(`https://skins.test${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    e,
  )

async function register(nick) {
  const r = await call('POST', '/api/account/register', { body: { nick, password: 'correct horse 42' } })
  assert.equal(r.status, 200, `регистрация ${nick}`)
  return (await r.json()).token
}
const steve = await register('Steve')
const alex = await register('Alex')
{
  const photo = 'UklGRqoAAABXRUJQVlA4IJ4AAADwEACdASoAAQABPm02mUmkIyKhICgAgA2JaW7hdrEbQAnsA99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk4UAA/v/WAAAAAAAAAAAAAA=='
  const save = (token, photo) => call('POST','/api/plus/avatar',{token,body:{nick:'Steve',photo}})
  assert.equal((await save(null,photo)).status,401)
  assert.equal((await save(alex,'bad')).status,400)
  assert.equal((await save(alex,photo)).status,200)
  assert.equal((await call('GET','/api/avatar/Steve')).status,404)
  const image = await call('GET','/api/avatar/ALEX')
  assert.equal(image.headers.get('content-type'),'image/webp')
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),photo)
  assert.equal((await (await call('GET','/api/profile/Alex')).json()).avatar,photo)
  const chrome = (await import('node:fs')).readFileSync(new URL('./avatar-chrome.webp',import.meta.url))
  assert.equal((await save(alex,chrome.toString('base64'))).status,200)
  const stored = Buffer.from(await (await call('GET','/api/avatar/Alex')).arrayBuffer())
  assert.equal(stored.toString('ascii',8,16),'WEBPVP8 ')
  assert.equal(stored.readUInt32LE(4),stored.length-8)
  assert.equal(stored.readUInt16LE(26),1024)
  assert.equal(stored.readUInt16LE(28),1024)
  assert.deepEqual(stored.subarray(12),chrome.subarray(chrome.indexOf('VP8 ')))
  assert.equal((await save(alex,null)).status,200)
  assert.equal((await call('GET','/api/avatar/Alex')).status,404)
}
const boss = await register('Boss')
const newbie = await register('Newbie')

{
  const owner=await register('ProfileTest')
  const buddy=await register('BuddyTest')
  const post=(path,token,body)=>call('POST','/api/'+path,{token,body})
  const avatar='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const design={nickGlow:'iris',effect:'fireflies',signature:'Staff',emblem:'bad',staffDisplay:true,displayBadge:'plus',status:'Привет!',frame:'orbit',bio:'Тест',pins:[],packs:[],banner:'north'}
  const change=async visibility=>(await post('plus/design',owner,{visibility,design})).json()

  const read=async token=>(await (await post('plus/portrait',token,{nick:'ProfileTest'})).json()).photo
  assert.equal((await post('plus/avatar',owner,{photo:avatar})).status,200)
  assert.equal((await call('GET','/api/avatar/ProfileTest')).headers.get('content-type'),'image/gif')
  assert.equal((await change('friends')).design.frame,'none')
  const regular=(await (await post('plus/design',owner,{})).json()).design
  assert.equal(regular.staffDisplay,undefined)
  assert.equal(regular.signature,undefined)
  assert.equal(regular.nickGlow,'')
  assert.equal(regular.effect,'none')
  assert.equal(regular.emblem,undefined)
  assert.equal((await (await call('GET','/api/profile/ProfileTest')).json()).design.displayBadge,undefined)
  assert.equal((await call('GET','/api/avatar/ProfileTest')).status,403)
  assert.equal((await (await call('GET','/api/profile/ProfileTest')).json()).avatar,undefined)
  assert.equal(await read(buddy),null)
  assert.equal(await read(owner),avatar)
  const {user}=await (await post('account/me',owner,{})).json()
  await post('friends/request',owner,{nick:'BuddyTest'})
  await post('friends/respond',buddy,{id:user.id,accept:true})
  assert.equal(await read(buddy),avatar)
  await change('self')
  assert.equal(await read(buddy),null)
  assert.equal(await read(owner),avatar)
  await change('all')
  assert.equal(await read(steve),avatar)
  const wall=(token,action,extra={})=>post('plus/social',token,{nick:'ProfileTest',action,...extra})
  assert.equal((await wall(null,'list')).status,401)
  assert.equal((await wall(steve,'post',{text:'no'})).status,403)
  const entry=(await (await wall(buddy,'post',{text:'Привет!',nick:'ProfileTest'})).json()).posts[0]
  assert.equal(entry.nick,'BuddyTest')
  assert.equal((await wall(buddy,'post',{text:'repeat'})).status,429)
  for(const liked of [true,true,false]){
    const data=await (await wall(owner,'like',{id:entry.id,liked})).json()
    assert.equal(data.posts[0].likes,Number(liked))
  }
  assert.equal((await wall(steve,'remove',{id:entry.id})).status,403)
  assert.equal((await (await wall(owner,'remove',{id:entry.id})).json()).posts.length,0)
  const {recordGame}=await import('../src/profile-social.ts')
  const storage={get:async k=>hubStore.get(k),put:async(k,v)=>hubStore.set(k,v)}
  const game={instance:'Север',mc:'1.21',since:1000,server:'private.example'}
  for(const end of [61000,61000,121000])await recordGame(storage,user.id,game,end)
  const self=await (await wall(owner,'list')).json()
  assert.equal(self.xp,2)
  assert.equal(self.games.length,1)
  assert.equal(self.games[0].server,undefined)
  assert.equal((await (await wall(buddy,'list')).json()).games.length,0)
  assert.equal((await wall(buddy,'settings',{share:true})).status,403)
  await wall(owner,'settings',{share:true,closed:true})
  assert.equal((await (await wall(buddy,'list')).json()).games.length,1)
  assert.equal((await (await wall(steve,'list')).json()).games.length,0)
  assert.equal((await wall(buddy,'post',{text:'closed'})).status,403)
  assert.equal((await post('plus/design',owner,{visibility:'all',design:{...design,showcase:['unknown']}})).status,403)
}

// Подменённая LAVA: счета в памяти, статус меняем вручную; подпись каждого запроса проверяем
const lavaInv = new Map()

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (!url.startsWith(LAVA_API)) return realFetch(input, init)

  assert.equal(init.headers.signature, await lavaSign(init.body, 'test_secret'), 'подпись секретным ключом')
  const body = JSON.parse(init.body)
  assert.equal(body.shopId, SHOP)
  if (url === `${LAVA_API}/invoice/create`) {
    const id = `inv-${lavaInv.size}`
    lavaInv.set(body.orderId, { id, order_id: body.orderId, shop_id: SHOP, amount: body.sum, status: 'created', sent: body })
    return Response.json({ data: { id, url: `https://pay.lava.test/${id}`, status: 'created' }, status: 200, status_check: true })
  }
  if (url === `${LAVA_API}/invoice/status` && lavaInv.has(body.orderId)) {
    const { sent: _sent, ...inv } = lavaInv.get(body.orderId)
    return Response.json({ data: inv, status: 200, status_check: true })
  }
  return Response.json({ error: 'not found', data: null, status: null, status_check: null }, { status: 404 })
}
const setInv = (orderId, patch) => lavaInv.set(orderId, { ...lavaInv.get(orderId), ...patch })


const P = await import(new URL('../src/plus.ts', import.meta.url).href)
const admin = (op, b = {}) => call('POST', `/api/admin/${op}`, { token: boss, body: b })
const plus = async (op, token, b = {}) => {
  const r = await call('POST', `/api/plus/${op}`, { token, body: b })
  return { status: r.status, body: await r.json() }
}
const DAY = 86_400_000
const paid = CATALOG.filter((c) => c.price > 0 && !c.draft)
const [itemA, itemB, itemC] = paid
const now = Date.now()
const month = P.monthOf(now)

// Без подписки
let r = await plus('me', steve)
assert.equal(r.status, 200)
assert.equal(r.body.active, false)
assert.equal(r.body.price, 499)
assert.equal((await plus('me', null)).status, 401)

// Админ: цена, предмет месяца, плащ
r = await admin('plus/config', { price: 499, discount: 20, month, item: itemC.id })
assert.equal(r.status, 200, JSON.stringify(await r.clone().json()))
assert.equal((await admin('plus/config', { price: 5 })).status, 400, 'слишком дешёво')
assert.equal((await admin('plus/config', { month: '2020-01', item: itemC.id })).status, 400, 'прошлый месяц нельзя')
const capePng = new Uint8Array(64)
capePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
new DataView(capePng.buffer).setUint32(16, 64)
new DataView(capePng.buffer).setUint32(20, 32)
r = await admin('plus/cape', { data: btoa(String.fromCharCode(...capePng)) })
assert.equal(r.status, 200)
assert.ok((await r.json()).config.cape, 'плащ Plus загружен')

// Предмет месяца в магазине не продаётся, в каталоге — «только Plus»
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: itemC.id } })
assert.equal(r.status, 403)
const cat = await (await call('GET', '/api/cosmetics/catalog')).json()
assert.equal(cat.items.find((i) => i.id === itemC.id).plusOnly, true)
assert.equal(cat.plusPrice, 499)

// Покупка Plus: счёт 499 ₽, после оплаты — 30 дней и предмет месяца
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: 'plus_30d' } })
assert.equal(r.status, 200, JSON.stringify(await r.clone().json()))
const order1 = (await r.json()).paymentId
assert.equal(lavaInv.get(order1).amount, 499)
setInv(order1, { status: 'success' })
r = await call('GET', `/api/shop/payment/${order1}`, { token: steve })
assert.equal((await r.json()).status, 'succeeded')
r = await plus('me', steve)
assert.equal(r.body.active, true)
assert.ok(Math.abs(r.body.until - (now + 30 * DAY)) < 60_000, '30 дней')
assert.equal(r.body.monthItem, itemC.id)
let own = JSON.parse(store.get('own:steve') ?? '[]')
assert.ok(own.includes(itemC.id), 'предмет месяца выдан')
// Повторная проверка счёта не продлевает второй раз
await call('GET', `/api/shop/payment/${order1}`, { token: steve })
assert.ok(Math.abs((await plus('me', steve)).body.until - (now + 30 * DAY)) < 60_000)

// Продление раньше срока не сгорает: +30 к сроку
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: 'plus_30d' } })
const order2 = (await r.json()).paymentId
setInv(order2, { status: 'success' })
await call('GET', `/api/shop/payment/${order2}`, { token: steve })
assert.ok(Math.abs((await plus('me', steve)).body.until - (now + 60 * DAY)) < 60_000, '60 дней')

// Скидка подписчика: −20% (акций нет)
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: itemA.id } })
const orderA = (await r.json()).paymentId
assert.equal(lavaInv.get(orderA).amount, Math.max(1, Math.round(itemA.price * 0.8)))
r = await call('POST', '/api/shop/buy', { token: alex, body: { nick: 'Alex', item: itemA.id } })
assert.equal(lavaInv.get((await r.json()).paymentId).amount, itemA.price, 'без Plus — полная цена')

// Значок и золотой ник
r = await call('POST', '/api/badges/of', { token: alex, body: { nicks: ['Steve', 'Alex'] } })
assert.deepEqual((await r.json()).plus, ['Steve'])

// Плащ Plus — в профиле для игры и на сайте; «мой плащ» — свой (его нет)
store.set('profile:steve', JSON.stringify({ username: 'Steve', model: 'default', hash: 'a'.repeat(64) }))
let prof = await (await call('GET', '/Steve.json')).json()
assert.ok(prof.cape, 'плащ Plus в игре')
assert.equal((await plus('cape', steve, { mode: 'own' })).status, 200)
prof = await (await call('GET', '/Steve.json')).json()
assert.equal(prof.cape, undefined, 'выбрал свой плащ — его нет')
await plus('cape', steve, { mode: 'plus' })

// Анимированный плащ Plus: кадры-плащи друг под другом; мод получает хеш вместе с косметикой
{
  const png = (w, h) => {
    const b = new Uint8Array(64)
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    new DataView(b.buffer).setUint32(16, w)
    new DataView(b.buffer).setUint32(20, h)
    return b
  }
  assert.equal(P.validAnimatedCape(png(64, 128)), true, '4 кадра 64×32')
  assert.equal(P.validAnimatedCape(png(256, 128 * 64)), true, '64 кадра 256×128')
  assert.equal(P.validAnimatedCape(png(64, 32)), false, 'один кадр — не анимация')
  assert.equal(P.validAnimatedCape(png(64, 100)), false, 'кадры не целые')
  assert.equal(P.validAnimatedCape(png(128, 256)), true)
  assert.equal(P.validAnimatedCape(png(96, 96)), false, 'ширина не как у плаща')
  assert.equal(P.validAnimatedCape(png(512, 256 * 64)), false, 'выше 8192 — видеокарта не примет')
  assert.equal((await admin('plus/animated-cape', { data: btoa(String.fromCharCode(...png(64, 32))) })).status, 400)

  const mod = (nick) =>
    worker.fetch(new Request(`https://skins.test/api/cosmetics/${nick}`, { headers: { 'user-agent': 'HytpotchiCosmetics/4' } }), env).then((x) => x.json())
  r = await admin('plus/animated-cape', { data: btoa(String.fromCharCode(...png(64, 128))) })
  assert.equal(r.status, 200)
  const anim = (await r.json()).config.animatedCape
  assert.match(anim, /^[0-9a-f]{64}$/)
  assert.ok(store.has(`tex:${anim}`), 'текстура сохранена')
  assert.equal((await plus('me', steve)).body.animatedCape, true)
  assert.equal((await mod('Steve')).animatedCape, anim, 'подписчику — анимированный плащ')
  assert.equal((await mod('Alex')).animatedCape, undefined, 'без Plus — нет')
  assert.equal((await (await call('GET', '/api/cosmetics/Steve')).json()).animatedCape, undefined, 'лаунчеру и сайту не нужен')
  await plus('cape', steve, { mode: 'own' })
  assert.equal(await P.animatedCapeFor(env, 'Steve'), null, 'выбрал свой плащ — без анимации')
  await plus('cape', steve, { mode: 'plus' })
  assert.equal(await P.animatedCapeFor(env, 'Steve'), anim)
  // Убрали в админке — у всех обычный плащ Plus
  assert.equal((await (await admin('plus/animated-cape', { data: null })).json()).config.animatedCape, null)
  assert.equal(await P.animatedCapeFor(env, 'Steve'), null)
  assert.ok((await (await call('GET', '/Steve.json')).json()).cape, 'обычный плащ Plus остался')
}

// Красивый профиль на сайте
assert.equal((await plus('profile', steve, { bg: 'aurora', caption: 'Строю <замки>' })).status, 200)
const site = await (await call('GET', '/api/profile/Steve')).json()
assert.deepEqual(site.plus, { bg: 'aurora', caption: 'Строю замки' })
assert.equal((await plus('profile', alex, { bg: 'aurora', caption: '' })).status, 403, 'без Plus — нельзя')
assert.equal((await plus('profile', steve, { bg: 'nope' })).status, 400)

// Подарок Plus другу
r = await call('POST', '/api/shop/buy', { token: steve, body: { nick: 'Steve', item: 'plus_30d', to: 'Alex' } })
assert.equal(r.status, 200, JSON.stringify(await r.clone().json()))
const giftOrder = (await r.json()).paymentId
setInv(giftOrder, { status: 'success' })
await call('GET', `/api/shop/payment/${giftOrder}`, { token: steve })
r = await plus('me', alex)
assert.equal(r.body.active, true, 'получателю — подписка')
assert.ok(Math.abs((await plus('me', steve)).body.until - (now + 60 * DAY)) < 60_000, 'дарителю не продлили')

// Возврат за подарок: подписка получателя укорачивается, предмет месяца остаётся
assert.equal((await admin('payment/refund', { id: giftOrder, reason: 'ошибся' })).status, 200)
assert.equal((await admin('payment/refund/done', { id: giftOrder })).status, 200)
r = await plus('me', alex)
assert.equal(r.body.active, false, 'после возврата Plus у Alex закончился')
assert.ok(JSON.parse(store.get('own:alex') ?? '[]').includes(itemC.id), 'предмет месяца остался')

// Пробник: подписчик дарит раз в месяц тем, у кого Plus не было; принимают с меткой компьютера
r = await plus('trial', steve, { to: 'Alex' })
assert.equal(r.status, 409, 'у Alex уже был Plus')
r = await plus('trial', steve, { to: 'Newbie' })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.trial.canGive, false)
assert.equal((await plus('trial', steve, { to: 'Boss' })).status, 409, 'второй в месяце — нельзя')
assert.equal((await plus('trial', alex, { to: 'Boss' })).status, 403, 'без оплаченного Plus — нельзя')
r = await plus('me', newbie)
assert.equal(r.body.trial.pending.from, 'Steve')
assert.equal((await plus('claim', newbie, {})).status, 400, 'без метки компьютера')
const device = 'ab'.repeat(16)
r = await plus('claim', newbie, { device })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.active, true)
assert.equal(r.body.trialOnly, true, 'пробник — без предмета месяца')
assert.ok(!JSON.parse(store.get('own:newbie') ?? '[]').includes(itemC.id))
// Тот же компьютер — второй пробник нельзя
await P.giveTrial(env, 'Steve', 'Boss', now + 40 * DAY)
r = await plus('claim', boss, { device })
assert.equal(r.status, 409)

// Голосование за предмет следующего месяца: последние 14 дней месяца, только подписчики
const next = P.nextMonth(month)
assert.equal((await admin('plus/config', { month: next, options: [itemA.id, itemB.id] })).status, 200)
const d = new Date(now + 3 * 3_600_000)
const lastDay = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 9) - 3 * 3_600_000
const early = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 2, 9) - 3 * 3_600_000
await assert.rejects(P.votePlus(env, 'Steve', itemA.id, early), /две недели/)
if (P.monthOf(lastDay) === month) {
  await P.votePlus(env, 'Steve', itemB.id, lastDay)
  await assert.rejects(P.votePlus(env, 'Alex', itemB.id, lastDay), /подписчики/)
  assert.equal(P.monthItemFor(await P.plusConfig(env), next), itemB.id, 'победитель голосования — предмет месяца')
}

// Напоминание за 3 дня и в последний день — один раз
const notes = []
const sendTo = async (n, t, a) => { notes.push([n, t, a]) }
const steveUntil = (await P.plusRecord(env, 'Steve')).until
await P.plusReminders(env, sendTo, steveUntil - 2 * DAY)
await P.plusReminders(env, sendTo, steveUntil - 2 * DAY + 3_600_000)
assert.equal(notes.filter(([n]) => n === 'steve').length, 1)
await P.plusReminders(env, sendTo, steveUntil - 3_600_000)
assert.equal(notes.filter(([n]) => n === 'steve').length, 2)
assert.deepEqual(notes.find(([n]) => n === 'steve')[2], { go: 'plus', label: 'Продлить' }, 'кнопка «Продлить» во вкладку «Plus»')

// Админка: список, выдача дней
r = await admin('plus/grant', { nick: 'Alex', days: 7 })
assert.equal(r.status, 200)
r = await (await admin('plus')).json()
assert.ok(r.subs.some((s) => s.nick === 'alex' && s.active))
assert.ok(r.stats.active >= 2)
assert.ok(r.income.month >= 499)
assert.equal((await call('POST', '/api/admin/plus', { token: alex, body: {} })).status, 403)

{
  const nick = 'PlusTest'
  const { until: expected } = await (await admin('plus/grant', { nick, days: 30 })).json()
  const adjust = days => admin('plus/adjust', { nick, expected, days })
  assert.equal((await adjust(-1)).status, 400)
  const { until } = await (await adjust(3)).json()
  assert.ok(until < expected)
  assert.equal((await adjust(0)).status, 409)
  assert.equal((await admin('plus/adjust', { nick, expected: until, days: 0 })).status, 200)
  const sub = (await (await admin('plus')).json()).subs.find(x => x.nick === 'plustest')
  assert.ok(!sub.active && sub.paidUntil <= Date.now() && sub.periods === 1)
}

// Оплачено наперёд: игрок не заходил весь следующий месяц — предмет того месяца всё равно положен
{
  const { owned } = await import(new URL('../src/shop.ts', import.meta.url).href)
  const t0 = Date.UTC(2031, 0, 25, 12) // 25 января (МСК)
  const [ja, fe] = ['2031-01', '2031-02']
  const free = paid.filter((c) => !(r.months ?? []).some((m) => m.item === c.id)).slice(-2)
  const cfg = JSON.parse((await env.SKINS.get('plus:config')) ?? '{}')
  cfg.monthItems = { ...cfg.monthItems, [ja]: free[0].id, [fe]: free[1].id }
  await env.SKINS.put('plus:config', JSON.stringify(cfg))
  await P.extendPlus(env, 'Latecomer', 30, { kind: 'paid', orderId: 'late-1' }, t0)
  assert.ok((await owned(env, 'Latecomer')).includes(free[0].id), 'январский предмет — сразу')
  assert.ok(!(await owned(env, 'Latecomer')).includes(free[1].id), 'февральский — ещё рано')
  // Вошёл только в марте, когда подписка уже кончилась
  const rec = await P.ensureMonth(env, 'Latecomer', Date.UTC(2031, 2, 10))
  assert.deepEqual(rec.months, [ja, fe])
  assert.ok((await owned(env, 'Latecomer')).includes(free[1].id), 'февральский предмет выдан задним числом')
  // Возврат сразу после покупки: февраль не засчитывается
  await P.extendPlus(env, 'Refunded', 30, { kind: 'paid', orderId: 'ref-1' }, t0)
  await P.shortenPlus(env, 'Refunded', 30, 'ref-1', t0 + 3_600_000)
  assert.deepEqual((await P.ensureMonth(env, 'Refunded', Date.UTC(2031, 2, 10))).months, [ja])
  // Пробник месяцев не даёт
  await P.extendPlus(env, 'Trialist', 3, { kind: 'trial' }, t0)
  assert.deepEqual((await P.ensureMonth(env, 'Trialist', Date.UTC(2031, 2, 10))).months, [])
}

// Ф1: набор акции подписчику — по каждому предмету бо́льшая из скидок (акция или Plus), предмет месяца в набор не входит
{
  const fan = await register('BundleFan')
  const plain = await register('BundlePlain')
  await P.extendPlus(env, 'BundleFan', 30, { kind: 'admin', by: 'boss' })
  const disc = (await P.plusConfig(env)).discount
  const month = P.exclusiveItems(await P.plusConfig(env))
  assert.ok(month.has(itemC.id), 'предмет месяца задан выше')
  const extra = paid.filter((c) => !month.has(c.id)).slice(5, 7)
  const ids = [extra[0].id, extra[1].id, itemC.id]
  // Акция −10% (меньше скидки Plus) — и −60% (больше)
  for (const pct of [10, 60]) {
    const sr = await call('POST', '/api/admin/sales/save', {
      token: boss,
      body: { sale: { name: `Набор ${pct}`, discount: pct, items: ids, from: Date.now() - 1000, to: Date.now() + DAY } },
    })
    assert.equal(sr.status, 200)
    const sale = (await sr.json()).custom.find((x) => x.name === `Набор ${pct}`)
    const cat = await (await call('GET', '/api/cosmetics/catalog')).json()
    const priceOf = (id) => cat.items.find((c) => c.id === id)
    const buyFor = async (tok, nick) => {
      const b = await call('POST', '/api/shop/buy', { token: tok, body: { nick, item: `bundle_${sale.id}` } })
      assert.equal(b.status, 200, await b.clone().text())
      return lavaInv.get((await b.json()).paymentId)
    }
    const fanInv = await buyFor(fan, 'BundleFan')
    const want = extra.reduce((sum, c) => sum + P.plusPrice(priceOf(c.id).basePrice ?? priceOf(c.id).price, priceOf(c.id).price, disc), 0)
    assert.equal(fanInv.amount, want, `подписчик, акция −${pct}%`)
    if (pct === 10) assert.ok(want < extra.reduce((sum, c) => sum + priceOf(c.id).price, 0), 'скидка Plus больше скидки акции')
    const plainInv = await buyFor(plain, 'BundlePlain')
    assert.equal(plainInv.amount, extra.reduce((sum, c) => sum + priceOf(c.id).price, 0), `без Plus — по цене акции, −${pct}%`)
    await call('POST', '/api/admin/sales/delete', { token: boss, body: { id: sale.id } })
  }
  // В наборе остался только предмет месяца — купить нечего
  const sr = await call('POST', '/api/admin/sales/save', {
    token: boss,
    body: { sale: { name: 'Только месяц', discount: 30, items: [itemC.id], from: Date.now() - 1000, to: Date.now() + DAY } },
  })
  const only = (await sr.json()).custom.find((x) => x.name === 'Только месяц')
  const bad = await call('POST', '/api/shop/buy', { token: plain, body: { nick: 'BundlePlain', item: `bundle_${only.id}` } })
  assert.equal(bad.status, 409)
  await call('POST', '/api/admin/sales/delete', { token: boss, body: { id: only.id } })
}

// Ф3: Plus в карточке игрока в админке — статус и история; у кого не было — null
{
  const card = async (nick) => (await (await admin('player', { nick })).json()).plus
  const fan = await card('BundleFan')
  assert.equal(fan.active, true)
  assert.equal(fan.trial, false)
  assert.ok(fan.until > Date.now())
  assert.equal(fan.history[0].kind, 'admin', 'новые сверху')
  assert.equal(fan.history[0].by, 'boss')
  assert.equal(await card('BundlePlain'), null, 'Plus не было')
}

// Аудит 1.3: повреждённая запись подписки — не роняет ни друзей, ни магазин, ни игру;
// исходник откладывается перед первой перезаписью, а в лог не попадает ник
{
  const logged = []
  const realError = console.error
  console.error = (...a) => logged.push(a.map(String).join(' '))
  try {
    for (const bad of ['{не json', '[1,2]', 'null', '{"until":"скоро","paidUntil":0,"months":[],"history":[]}', '{"until":1,"paidUntil":0,"months":[],"history":[null]}', '{"until":1,"paidUntil":0,"months":{},"history":[]}']) {
      store.set('plus:brokenone', bad)
      const rec = await P.plusRecord(env, 'BrokenOne')
      assert.equal(rec.until, 0, bad)
      assert.deepEqual(rec.history, [])
    }
    const tok = await register('BrokenTwo')
    store.set('plus:brokentwo', '{не json')
    const me = await plus('me', tok)
    assert.equal(me.status, 200)
    assert.equal(me.body.active, false)
    assert.equal((await call('POST', '/api/badges/of', { token: tok, body: { nicks: ['BrokenTwo', 'Steve'] } })).status, 200, 'золотые ники в друзьях')
    assert.equal((await call('GET', '/api/cosmetics/BrokenTwo')).status, 200)
    assert.ok([200, 404].includes((await call('GET', '/api/profile/BrokenTwo')).status), 'профиль на сайте')
    // Оплатил Plus поверх повреждённой записи: подписка работает, исходник отложен
    await P.extendPlus(env, 'BrokenTwo', 30, { kind: 'paid', orderId: 'broken-1' })
    assert.equal(store.get('plus:broken:brokentwo'), '{не json')
    assert.ok(JSON.parse(store.get('plus:brokentwo')).until > Date.now())
    assert.equal((await plus('me', tok)).body.active, true)
    // Сломалась снова — первая отложенная копия остаётся
    store.set('plus:brokentwo', '{снова')
    await P.extendPlus(env, 'BrokenTwo', 30, { kind: 'paid', orderId: 'broken-2' })
    assert.equal(store.get('plus:broken:brokentwo'), '{не json')
    // Повреждены настройки: цена по умолчанию, магазин работает; при сохранении исходник отложен
    const cfgRaw = store.get('plus:config')
    store.set('plus:config', '{битые настройки')
    assert.equal((await P.plusConfig(env)).price, 499)
    assert.equal((await call('GET', '/api/cosmetics/catalog')).status, 200)
    assert.equal((await admin('plus/config', { price: 599 })).status, 200)
    assert.equal(store.get('plus:config:broken'), '{битые настройки')
    assert.equal(JSON.parse(store.get('plus:config')).price, 599)
    store.set('plus:config', cfgRaw)
  } finally {
    console.error = realError
  }
  assert.ok(logged.some((l) => l.includes('повреждённая запись')), 'в лог написано')
  assert.ok(!logged.some((l) => /brokenone|brokentwo/i.test(l)), 'ника в логе нет')
}

// Аудит 1.2: список подписчиков — в хабе, по записи на ник; крон читает только тех, кому пора
{
  // Одновременные покупки — никто не теряется (раньше список переписывался целиком)
  const nicks = ['ParA', 'ParB', 'ParC', 'ParD', 'ParE']
  await Promise.all(nicks.map((n, i) => P.extendPlus(env, n, 30, { kind: 'paid', orderId: `par-${i}` })))
  const idx = await P.plusIndex(env)
  for (const n of nicks) assert.ok(idx.includes(n.toLowerCase()), n)
  assert.equal(store.get('plus:index'), undefined, 'старый список в KV больше не пишется')
  assert.ok((await (await admin('plus')).json()).subs.some((x) => x.nick === 'pare'))

  // Обычный час: хаб отдаёт только тех, у кого Plus кончается в ближайшие 3 дня
  const read = new Set()
  const renv = { ...env, SKINS: { ...SKINS, async get(k) { read.add(k); return SKINS.get(k) } } }
  const until = (await P.plusRecord(env, 'ParA')).until
  let t = until - 2 * DAY
  if (new Date(t).getUTCHours() === 0) t += 3_600_000
  const sent = []
  await P.plusReminders(renv, async (n) => { sent.push(n) }, t)
  for (const n of nicks) assert.ok(sent.includes(n.toLowerCase()), `напоминание ${n}`)
  assert.ok(!read.has('plus:steve') || (await P.plusRecord(env, 'Steve')).until - t <= 3 * DAY, 'кому не пора — не читаем')
  read.clear()
  const far = until - 20 * DAY + (new Date(until - 20 * DAY).getUTCHours() === 0 ? 3_600_000 : 0)
  await P.plusReminders(renv, async () => {}, far)
  for (const n of nicks) assert.ok(!read.has(`plus:${n.toLowerCase()}`), `${n} не читали`)

  // Перенос старого plus:index: хаб ещё не знает о нём — переносится один раз, свежие записи не затираются
  const fresh = hubStore.get('plusidx:para')
  hubStore.delete('plusidx-migrated')
  hubStore.delete('plusidx:parb')
  store.set('plus:index', JSON.stringify(['legacyone', 'para', 'parb', 'не ник!']))
  store.set('plus:legacyone', JSON.stringify({ until: Date.now() + 5 * DAY, paidUntil: Date.now() + 5 * DAY, months: [], history: [{ from: 0, to: 1, days: 30, kind: 'paid' }] }))
  hubStore.set('plusidx:para', { until: 1, paidUntil: 1 })
  const after = await P.plusIndex(env)
  assert.ok(after.includes('legacyone') && after.includes('parb'))
  assert.deepEqual(hubStore.get('plusidx:para'), { until: 1, paidUntil: 1 }, 'уже записанное не затёрто')
  assert.equal(hubStore.get('plusidx:parb').until, (await P.plusRecord(env, 'ParB')).until)
  hubStore.set('plusidx:para', fresh)
  store.set('plus:index', JSON.stringify(['legacytwo']))
  assert.ok(!(await P.plusIndex(env)).includes('legacytwo'), 'второй раз не переносится')
  // Повреждённый старый список — переносить нечего, но и падать нечему
  hubStore.delete('plusidx-migrated')
  store.set('plus:index', '{битый')
  assert.ok((await P.plusIndex(env)).includes('legacyone'))
}

globalThis.fetch = realFetch
console.log('plus: все проверки пройдены')
