// Тест админки: доступ, админы, роли «Поддержка» и 3D-модельер, акции и наборы, отчёты о вылетах, объявление, статистика
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { CATALOG } = await import(new URL('../src/cosmetics.ts', import.meta.url).href)
const sales = await import(new URL('../src/sales.ts', import.meta.url).href)
const { LAVA_API } = await import(new URL('../src/shop.ts', import.meta.url).href)
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)

// ---------- Акции без сети: даты праздников и цены ----------
const msk = (y, m, d, h = 12) => Date.UTC(y, m - 1, d, h - 3)
const at = (t) => sales.activeSales(sales.EMPTY_SALES, t).map((s) => s.id)
assert.deepEqual(at(msk(2026, 12, 19, 23)), [], 'до Нового года')
assert.deepEqual(at(msk(2026, 12, 20, 0)), ['newyear'], 'первый день Нового года')
assert.deepEqual(at(msk(2027, 1, 10, 23)), ['newyear'], 'последний день Нового года')
assert.deepEqual(at(msk(2027, 1, 11, 0)), [])
assert.deepEqual(at(msk(2026, 10, 31)), ['halloween'])
assert.deepEqual(at(msk(2026, 3, 8)), ['mar8'])
assert.deepEqual(at(msk(2026, 2, 23)), ['feb23'])
assert.deepEqual(at(msk(2026, 6, 10)), ['summer'])
assert.deepEqual(at(msk(2026, 9, 1)), ['sep1'])
assert.deepEqual(at(msk(2026, 7, 15)), [], 'летом посередине — без акций')
// Конец Нового года, если сейчас декабрь, — в следующем году
const ny = sales.activeSales(sales.EMPTY_SALES, msk(2026, 12, 25))[0]
assert.equal(ny.until, msk(2027, 1, 11, 0))
assert.equal(ny.discount, 20)
// Цена со скидкой: только предметы акции
const santa = CATALOG.find((c) => c.id === 'santa_hat')
const nySales = sales.activeSales(sales.EMPTY_SALES, msk(2026, 12, 25))
assert.equal(sales.salePrice('santa_hat', nySales), Math.round(santa.price * 0.8))
assert.equal(sales.salePrice('horns', nySales), CATALOG.find((c) => c.id === 'horns').price, 'рожки не в новогодней акции')
assert.equal(sales.salePrice('cap', nySales), 0, 'бесплатное остаётся бесплатным')
// Отключённый праздник не действует
assert.deepEqual(sales.activeSales({ custom: [], disabled: ['newyear'] }, msk(2026, 12, 25)), [])
// Набор: только то, чего нет
const b = sales.bundleFor('newyear', ['santa_hat'], nySales)
assert.ok(!b.items.includes('santa_hat') && b.items.length > 0)
assert.equal(b.price, b.items.reduce((s, id) => s + sales.salePrice(id, nySales), 0))
// Своя акция: проверка ввода
assert.throws(() => sales.cleanCustomSale({ name: '', discount: 10, items: ['crown'], from: 0, to: Date.now() + 1e6 }, 'x'), /название/)
assert.throws(() => sales.cleanCustomSale({ name: 'А', discount: 95, items: ['crown'], from: 0, to: Date.now() + 1e6 }, 'x'), /Скидка/)
assert.throws(() => sales.cleanCustomSale({ name: 'А', discount: 10, items: ['cap'], from: 0, to: Date.now() + 1e6 }, 'x'), /платный/)
assert.throws(() => sales.cleanCustomSale({ name: 'А', discount: 10, items: ['crown'], from: 10, to: 5 }, 'x'), /позже/)
// При нескольких акциях — самая большая скидка
const two = [
  { id: 'a', name: 'A', discount: 10, items: ['crown'], until: 0 },
  { id: 'b', name: 'B', discount: 40, items: ['crown'], until: 0 },
]
assert.equal(sales.salePrice('crown', two), Math.round(CATALOG.find((c) => c.id === 'crown').price * 0.6))

// ---------- Сервер целиком ----------
/** KV в памяти: get/put/delete/list (как у Cloudflare) */
const kvMock = (map) => ({
  async get(k, type) {
    const v = map.get(k)
    if (v === undefined) return null
    if (type === 'arrayBuffer') return typeof v === 'string' ? new TextEncoder().encode(v).buffer : v
    return typeof v === 'string' ? v : new TextDecoder().decode(v)
  },
  async put(k, v) {
    map.set(k, v)
  },
  async delete(k) {
    map.delete(k)
  },
  async list({ prefix = '' } = {}) {
    return { keys: [...map.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }
  },
})
const store = new Map()
const SKINS = kvMock(store)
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
  SKINS,
  FRIENDS: { idFromName: (n) => n, get: () => hub },
  ADMIN_NICKS: 'Boss',
  LAVA_SHOP_ID: SHOP,
  LAVA_SECRET_KEY: 'test_secret',
}
const call = async (method, path, { body, token, raw } = {}) => {
  const r = await worker.fetch(
    new Request(`https://skins.test${path}`, {
      method,
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'cf-connecting-ip': '1.2.3.4' },
    }),
    env,
  )
  return { status: r.status, body: await r.json().catch(() => null) }
}
const register = async (nick) => (await call('POST', '/api/account/register', { body: { nick, password: 'correct horse 42' } })).body.token
const boss = await register('Boss')
const helper = await register('Helper')
const player = await register('Player')

// Подменённая LAVA: счёт создаётся, статус «оплачен»
const invoices = new Map()
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (!url.startsWith(LAVA_API)) return realFetch(input, init)
  const body = JSON.parse(init.body)
  if (url.endsWith('/invoice/create')) {
    invoices.set(body.orderId, { id: 'inv', order_id: body.orderId, shop_id: SHOP, amount: body.sum, status: 'success' })
    return Response.json({ data: { id: 'inv', url: 'https://pay.lava.test/x' }, status: 200, status_check: true })
  }
  return Response.json({ data: invoices.get(body.orderId), status: 200, status_check: true })
}

// Доступ: не-админу — 403, владельцу — owner
assert.equal((await call('POST', '/api/admin/me', { token: player, body: {} })).status, 403)
assert.deepEqual((await call('POST', '/api/admin/me', { token: boss, body: {} })).body, { admin: true, owner: true, role: 'owner', access: ['support', 'stats', 'sales', 'models', 'smm', 'players', 'crashes', 'admins', 'announce', 'journal', 'moderation', 'servers', 'money', 'payouts', 'themes', 'events', 'plus', 'picks', 'orders', 'server', 'telegram'], roles: [], nick: 'Boss', unread: 0, review: 0, smmReview: 0, reports: 0 })

// Админы: добавляет владелец; добавленный — админ, но не владелец и не может добавлять других
assert.equal((await call('POST', '/api/admin/admins', { token: boss, body: { add: 'NoSuchUser' } })).status, 404)
let r = await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Helper' } })
// Старые роли — как были; новые списки (ROADMAP 32) пустые
const team = (b) => ({ owners: b.owners, admins: b.admins, support: b.support, modelers: b.modelers, smm: b.smm, promoters: b.promoters })
assert.deepEqual(team(r.body), { owners: ['boss'], admins: ['helper'], support: [], modelers: [], smm: [], promoters: [] })
assert.deepEqual([r.body.moderators, r.body.accountants, r.body.partners], [[], [], []])
assert.equal(r.body.meta.admins.helper.by, 'Boss', 'кто выдал роль')
assert.deepEqual((await call('POST', '/api/admin/me', { token: helper, body: {} })).body.owner, false)
assert.equal((await call('POST', '/api/admin/admins', { token: helper, body: { add: 'Player' } })).status, 403)
// Добавленный админ может выдавать косметику
assert.equal((await call('POST', '/api/admin/cosmetics', { token: helper, body: {} })).status, 200)

// Объявление: видно всем, пустое — убирает
assert.equal((await call('GET', '/api/announcement')).body.announcement, null)
await call('POST', '/api/admin/announce', { token: helper, body: { text: '  Обновление   в 20:00  ' } })
assert.equal((await call('GET', '/api/announcement')).body.announcement.text, 'Обновление в 20:00')
await call('POST', '/api/admin/announce', { token: helper, body: { text: '' } })
assert.equal((await call('GET', '/api/announcement')).body.announcement, null)

// Праздники отключаем, чтобы тест не зависел от сегодняшней даты
for (const h of sales.HOLIDAYS) await call('POST', '/api/admin/sales/holiday', { token: boss, body: { id: h.id, enabled: false } })

// Своя акция: −50% на корону сейчас; цена в каталоге и в счёте — со скидкой
const crown = CATALOG.find((c) => c.id === 'crown')
r = await call('POST', '/api/admin/sales/save', {
  token: helper,
  body: { sale: { name: 'Тест', discount: 50, items: ['crown', 'cap'], from: Date.now() - 1000, to: Date.now() + 86_400_000 } },
})
assert.equal(r.status, 200)
assert.equal(r.body.custom.length, 1)
assert.deepEqual(r.body.custom[0].items, ['crown'], 'бесплатное в акцию не попадает')
const saleId = r.body.custom[0].id
let cat = (await call('GET', '/api/cosmetics/catalog')).body
const crownNow = cat.items.find((c) => c.id === 'crown')
assert.equal(crownNow.price, Math.round(crown.price / 2))
assert.equal(crownNow.basePrice, crown.price)
assert.ok(cat.sales.some((s) => s.id === saleId && s.bundle === `bundle_${saleId}`))
r = await call('POST', '/api/shop/buy', { token: player, body: { nick: 'Player', item: 'crown' } })
assert.equal(invoices.get(r.body.paymentId).amount, Math.round(crown.price / 2), 'счёт — по цене со скидкой')
// Оплата проходит — продажа попадает в статистику
r = await call('GET', `/api/shop/payment/${r.body.paymentId}`, { token: player })
assert.equal(r.body.status, 'succeeded')
// Набор: корона уже куплена — в акции больше нечего брать
assert.equal((await call('POST', '/api/shop/buy', { token: player, body: { nick: 'Player', item: `bundle_${saleId}` } })).status, 409)
assert.equal((await call('POST', '/api/shop/buy', { token: player, body: { nick: 'Player', item: 'bundle_nope' } })).status, 404)
// Набор из двух предметов одним счётом
r = await call('POST', '/api/admin/sales/save', {
  token: boss,
  body: { sale: { id: saleId, name: 'Тест', discount: 50, items: ['crown', 'horns', 'halo'], from: Date.now() - 1000, to: Date.now() + 86_400_000 } },
})
assert.equal(r.body.custom.length, 1, 'изменение, а не новая акция')
r = await call('POST', '/api/shop/buy', { token: player, body: { nick: 'Player', item: `bundle_${saleId}` } })
const expected = ['horns', 'halo'].reduce((s, id) => s + Math.round(CATALOG.find((c) => c.id === id).price / 2), 0)
assert.equal(invoices.get(r.body.paymentId).amount, expected)
await call('GET', `/api/shop/payment/${r.body.paymentId}`, { token: player })
assert.deepEqual((await call('GET', '/api/cosmetics/Player')).body.owned.sort(), ['crown', 'halo', 'horns'])
// Удалить акцию — цены обычные
await call('POST', '/api/admin/sales/delete', { token: boss, body: { id: saleId } })
cat = (await call('GET', '/api/cosmetics/catalog')).body
assert.equal(cat.items.find((c) => c.id === 'crown').price, crown.price)
// Праздник можно отключить и включить
r = await call('POST', '/api/admin/sales/holiday', { token: boss, body: { id: 'halloween', enabled: false } })
assert.equal(r.body.holidays.find((h) => h.id === 'halloween').disabled, true)
r = await call('POST', '/api/admin/sales/holiday', { token: boss, body: { id: 'halloween', enabled: true } })
assert.equal(r.body.holidays.find((h) => h.id === 'halloween').disabled, false)

// Отчёт о вылете: без входа можно, с входом — с ником; лог обрезается; частые — 429
r = await call('POST', '/api/crash', { body: { cause: 'Не хватает памяти', game: '1.20.1', log: 'x'.repeat(100_000) } })
assert.equal(r.status, 200)
const crashId = r.body.id
await call('POST', '/api/crash', { token: player, body: { cause: 'Не хватает памяти', game: '1.21.1' } })
// Сжатый отчёт (лаунчер 2.6.1+): у части провайдеров без сжатия большой лог не доходит
const { gzipSync } = await import('node:zlib')
const gz = (obj) => worker.fetch(new Request('https://skins.test/api/crash', { method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', 'cf-connecting-ip': '1.2.3.4' }, body: gzipSync(JSON.stringify(obj)) }), env)
assert.equal((await gz({ cause: 'Конфликт модов', game: '1.20.1', log: 'строка лога\n'.repeat(5000) })).status, 200, 'сжатый отчёт принят')
assert.equal((await gz({ log: 'x'.repeat(400_000) })).status, 413, 'распакованный больше 256 КБ — отказ')
for (let i = 0; i < 7; i++) await call('POST', '/api/crash', { body: { cause: 'Спам' } })
assert.equal((await call('POST', '/api/crash', { body: { cause: 'Спам' } })).status, 429)
r = await call('POST', '/api/admin/crashes', { token: helper, body: {} })
assert.equal(r.body.crashes.length, 10)
assert.equal(r.body.crashes[8].nick, 'Player')
assert.equal(r.body.crashes[7].cause, 'Конфликт модов', 'сжатый отчёт распакован')
assert.equal(r.body.crashes[0].log, undefined, 'в списке без логов')
r = await call('POST', '/api/admin/crashes', { token: helper, body: { id: crashId } })
assert.equal(r.body.crash.log.length, 60_000)
assert.equal((await call('POST', '/api/admin/crashes', { token: player, body: {} })).status, 403)
// Группы по причине (ROADMAP 3): частые первыми, игроки по нику, без аккаунта — отдельно
r = await call('POST', '/api/admin/crashes', { token: helper, body: { groups: true } })
assert.deepEqual(
  r.body.groups.map((g) => [g.cause, g.count, g.players, g.anon]),
  [['Спам', 7, 0, 7], ['Не хватает памяти', 2, 1, 1], ['Конфликт модов', 1, 0, 1]],
  JSON.stringify(r.body.groups.map((g) => g.cause)),
)
assert.deepEqual(r.body.groups[1].games, ['1.21.1', '1.20.1'], 'версии игры — новые первыми при равенстве')
assert.equal(r.body.groups[1].items[0].log, undefined, 'в группах без логов')

// Путь входа к другу: только вошедшим, неизвестный путь не считается
assert.equal((await call('POST', '/api/stats/join', { body: { path: 'relay' } })).status, 401)
await call('POST', '/api/stats/join', { token: player, body: { path: 'relay' } })
await call('POST', '/api/stats/join', { token: player, body: { path: 'punch' } })
await call('POST', '/api/stats/join', { token: player, body: { path: 'hack' } })

// Статистика
r = await call('POST', '/api/admin/stats', { token: helper, body: {} })
assert.equal(r.status, 200)
assert.equal(r.body.players.total, 3)
assert.equal(r.body.players.week, 3)
assert.equal(r.body.day.registrations, 3)
assert.equal(r.body.day.sales.count, 2)
assert.equal(r.body.day.sales.sum, Math.round(crown.price / 2) + expected)
assert.equal(r.body.day.crashes.count, 10)
assert.deepEqual(r.body.day.crashes.top[0], { name: 'Спам', n: 7 })
assert.equal(r.body.day.joins.relay, 1)
assert.equal(r.body.day.joins.punch, 1)
assert.equal(r.body.chart.length, 30)

// Карточка игрока: аккаунт, купленное, счета; перепроверка счёта
r = await call('POST', '/api/admin/player', { token: helper, body: { nick: 'player' } })
assert.equal(r.body.registered, true)
assert.equal(r.body.nick, 'Player')
assert.equal(r.body.payments.length, 2)
assert.equal(r.body.payments[0].status, 'succeeded')
r = await call('POST', '/api/admin/payment/recheck', { token: helper, body: { id: r.body.payments[0].id } })
assert.equal(r.body.status, 'succeeded')
assert.equal((await call('POST', '/api/admin/player', { token: helper, body: { nick: 'Ghost' } })).body.registered, false)

// Поддержка: игрок видит, сколько админов в сети, пишет с отчётом о вылете; админ отвечает
assert.equal((await call('POST', '/api/support/status', { body: {} })).status, 401)
r = await call('POST', '/api/support/status', { token: player, body: {} })
assert.deepEqual(r.body, { adminsOnline: 0, thread: null, blocked: null })
await call('POST', '/api/friends/sync', { token: boss, body: { status: 'online' } })
await call('POST', '/api/friends/sync', { token: helper, body: { status: 'invisible' } })
assert.equal((await call('POST', '/api/support/status', { token: player, body: {} })).body.adminsOnline, 1, 'невидимый админ не считается')
assert.equal((await call('POST', '/api/support/send', { token: player, body: { text: '   ' } })).status, 400)
r = await call('POST', '/api/support/send', { token: player, body: { text: 'Игра вылетает при входе', crashId } })
assert.equal(r.body.thread.messages[0].crashId, crashId)
assert.equal((await call('POST', '/api/admin/me', { token: boss, body: {} })).body.unread, 1)
assert.equal((await call('POST', '/api/admin/support', { token: player, body: {} })).status, 403)
r = await call('POST', '/api/admin/support', { token: boss, body: {} })
assert.equal(r.body.threads.length, 1)
assert.equal(r.body.threads[0].nick, 'Player')
assert.equal(r.body.threads[0].last, 'Игра вылетает при входе')
const userId = r.body.threads[0].userId
r = await call('POST', '/api/admin/support/thread', { token: boss, body: { userId } })
assert.equal(r.body.thread.messages.length, 1)
assert.equal((await call('POST', '/api/admin/me', { token: boss, body: {} })).body.unread, 0, 'открыл — прочитано')
await call('POST', '/api/admin/support/reply', { token: boss, body: { userId, text: 'Обновите видеодрайвер' } })
r = await call('POST', '/api/support/status', { token: player, body: {} })
assert.equal(r.body.thread.messages[1].from, 'admin')
assert.equal(r.body.thread.messages[1].by, 'Boss')
assert.equal(r.body.thread.unreadPlayer, 0, 'игрок прочитал')
for (let i = 0; i < 19; i++) await call('POST', '/api/support/send', { token: player, body: { text: `ещё ${i}` } })
assert.equal((await call('POST', '/api/support/send', { token: player, body: { text: 'спам' } })).status, 429)

// ---------- 3D-модели из админки ----------
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
// Треугольник: 3 вершины по 11 чисел (x y z, u v, nx ny nz, r g b)
const tri = (size = 2) => ({
  format: 1,
  textures: ['tex0.png'],
  groups: [{ texture: 0, v: [0, 0, 0, 0, 0, 0, 0, -1, 1, 1, 1, size, 0, 0, 1, 0, 0, 0, -1, 1, 1, 1, 0, -size, 0, 0, 1, 0, 0, -1, 1, 1, 1], i: [0, 1, 2] }],
})
const orb = (extra = {}) => ({
  id: 'test_orb',
  name: 'Тестовая сфера',
  slot: 'float',
  price: 0,
  parts: [{ bone: 'head', pivot: [0, -12, 0], anim: 'spin', file: 'mesh.json' }],
  files: { 'mesh.json': tri(), 'tex0.png': PNG },
  ...extra,
})
const catalogItem = async (id) => (await call('GET', '/api/cosmetics/catalog')).body.items.find((c) => c.id === id)

assert.equal((await call('POST', '/api/admin/models', { token: player, body: {} })).status, 403)
assert.deepEqual((await call('POST', '/api/admin/models', { token: boss, body: {} })).body, { items: [] })
// Проверка присланного
assert.match((await call('POST', '/api/admin/models/save', { token: boss, body: orb({ id: 'Bad-Id' }) })).body.error, /id/)
assert.match((await call('POST', '/api/admin/models/save', { token: boss, body: orb({ name: '' }) })).body.error, /название/)
assert.match((await call('POST', '/api/admin/models/save', { token: boss, body: orb({ files: { 'mesh.json': tri(100), 'tex0.png': PNG } }) })).body.error, /слишком большая/)
assert.match((await call('POST', '/api/admin/models/save', { token: boss, body: orb({ files: { 'mesh.json': tri() } }) })).body.error, /текстуры/)
assert.match((await call('POST', '/api/admin/models/save', { token: boss, body: orb({ files: { 'mesh.json': tri(), 'tex0.png': 'aGVsbG8=' } }) })).body.error, /PNG/)
// Новый предмет: в каталоге, файлы отдаются по пути из каталога
r = await call('POST', '/api/admin/models/save', { token: boss, body: orb() })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.items[0].by, 'Boss')
let item = await catalogItem('test_orb')
assert.equal(item.name, 'Тестовая сфера')
assert.equal(item.spot, 'above', 'место по слоту')
assert.deepEqual(item.parts, [])
assert.equal(item.meshes[0].mesh, 'cosmetics/u_test_orb/m1.json')
assert.equal(item.meshes[0].anim, 'spin')
let file = await worker.fetch(new Request('https://skins.test/cosmetics/u_test_orb/m1.json'), env)
assert.equal(file.status, 200)
assert.equal(file.headers.get('access-control-allow-origin'), '*')
const mesh = await file.json()
assert.deepEqual(mesh.textures, ['tex10.png'])
assert.equal(mesh.triangles, 1)
file = await worker.fetch(new Request('https://skins.test/cosmetics/u_test_orb/tex10.png'), env)
assert.equal(file.headers.get('content-type'), 'image/png')
assert.equal(new Uint8Array(await file.arrayBuffer())[1], 0x50)
// Бесплатный — игрок может надеть
assert.deepEqual((await call('PUT', '/api/cosmetics/Player', { token: player, body: { items: ['test_orb'] } })).body.items, ['test_orb'])
// Новая загрузка: новые имена файлов, старые удалены
await call('POST', '/api/admin/models/save', { token: boss, body: orb({ price: 59 }) })
item = await catalogItem('test_orb')
assert.equal(item.price, 59)
assert.equal(item.meshes[0].mesh, 'cosmetics/u_test_orb/m2.json')
assert.equal((await worker.fetch(new Request('https://skins.test/cosmetics/u_test_orb/m1.json'), env)).status, 404)
assert.equal((await worker.fetch(new Request('https://skins.test/cosmetics/u_test_orb/tex20.png'), env)).status, 200)
// Платный и не куплен — снять с игрока
assert.deepEqual((await call('GET', '/api/cosmetics/Player')).body.items, [])
// Своя модель для встроенного предмета: цена и модель меняются, удаление возвращает как было
const crownBefore = await catalogItem('crown')
await call('POST', '/api/admin/models/save', { token: boss, body: orb({ id: 'crown', name: '', slot: 'head', price: 149, spot: undefined }) })
item = await catalogItem('crown')
assert.equal(item.name, crownBefore.name)
assert.equal(item.price, 149)
assert.equal(item.spot, 'hat')
assert.equal(item.meshes[0].mesh, 'cosmetics/u_crown/m1.json')
assert.ok(item.parts.length > 0, 'кубы остаются старым клиентам')
await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'crown' } })
assert.deepEqual(await catalogItem('crown'), crownBefore)
r = await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'test_orb' } })
assert.deepEqual(r.body.items, [])
assert.equal(await catalogItem('test_orb'), undefined)
assert.equal((await worker.fetch(new Request('https://skins.test/cosmetics/u_test_orb/m2.json'), env)).status, 404)
assert.equal((await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'test_orb' } })).status, 404)

// ---------- Роли: «Поддержка» и 3D-модельер ----------
const supp = await register('Supp')
const maker = await register('Maker')
const maker2 = await register('Maker2')
const status = async (token, op, body = {}) => (await call('POST', `/api/admin/${op}`, { token, body })).status
// Админ (не владелец) назначает «Поддержку» и модельеров, но не админов
assert.equal(await status(helper, 'admins', { add: 'Supp', role: 'admin' }), 403)
assert.equal(await status(helper, 'admins', { add: 'Supp', role: 'boss' }), 400)
r = await call('POST', '/api/admin/admins', { token: helper, body: { add: 'Supp', role: 'support' } })
assert.deepEqual(r.body.support, ['supp'])
await call('POST', '/api/admin/admins', { token: helper, body: { add: 'Maker', role: 'modeler' } })
r = await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Maker2', role: 'modeler' } })
assert.deepEqual(team(r.body), { owners: ['boss'], admins: ['helper'], support: ['supp'], modelers: ['maker', 'maker2'], smm: [], promoters: [] })
let me = (await call('POST', '/api/admin/me', { token: supp, body: {} })).body
assert.equal(me.role, 'support')
assert.equal(me.owner, false)
assert.deepEqual(me.access, ['support', 'players', 'telegram'])
me = (await call('POST', '/api/admin/me', { token: maker, body: {} })).body
assert.equal(me.role, 'modeler')
assert.deepEqual(me.access, ['models', 'telegram'])
assert.equal(me.unread, 0)
assert.equal((await call('POST', '/api/admin/me', { token: helper, body: {} })).body.access.length, 20, 'админу — все разделы (с Telegram, SMM, журналом и разделами новых ролей)')
// «Поддержка» в сети считается для игрока
await call('POST', '/api/friends/sync', { token: boss, body: { status: 'invisible' } })
await call('POST', '/api/friends/sync', { token: supp, body: { status: 'online' } })
assert.equal((await call('POST', '/api/support/status', { token: player, body: {} })).body.adminsOnline, 1)
// «Поддержка»: обращения, ответ, карточка игрока и вылет из обращения — да; остальное — нет
assert.equal(await status(supp, 'support'), 200)
assert.equal(await status(supp, 'support/reply', { userId, text: 'Сейчас посмотрим' }), 200)
assert.equal(await status(supp, 'player', { nick: 'Player' }), 200)
assert.equal(await status(supp, 'crashes', { id: crashId }), 200)
assert.equal(await status(supp, 'crashes', { groups: true }), 403, 'поддержке — только отчёт по номеру')
for (const op of ['crashes', 'stats', 'sales', 'sales/save', 'models', 'announce', 'admins', 'player/rename', 'player/link-microsoft', 'payment/recheck', 'models/approve']) {
  assert.equal(await status(supp, op, { nick: 'Player', to: 'Player9' }), 403, `поддержке нельзя ${op}`)
}
assert.equal((await call('POST', '/api/admin/cosmetics', { token: supp, body: {} })).status, 403, 'поддержка не выдаёт косметику')
// Обращения: передать админу, решено / закрыто (в архив), блокировка
const talker = await register('Talker')
await call('POST', '/api/support/send', { token: talker, body: { text: 'Не могу купить корону' } })
let threads = (await call('POST', '/api/admin/support', { token: supp, body: {} })).body.threads
const talkerId = threads.find((t) => t.nick === 'Talker').userId
assert.equal(threads.find((t) => t.nick === 'Talker').blocked, false)
r = await call('POST', '/api/admin/support/escalate', { token: supp, body: { userId: talkerId } })
assert.equal(r.body.thread.status, 'escalated')
assert.equal(r.body.thread.escalatedBy, 'Supp')
threads = (await call('POST', '/api/admin/support', { token: boss, body: {} })).body.threads
assert.equal(threads.find((t) => t.userId === talkerId).status, 'escalated', 'админ видит «ждёт админа»')
r = await call('POST', '/api/admin/support/escalate', { token: boss, body: { userId: talkerId, on: false } })
assert.equal(r.body.thread.status, undefined)
// Решено: у игрока — только надпись, у поддержки — в архиве
r = await call('POST', '/api/admin/support/close', { token: supp, body: { userId: talkerId, status: 'resolved' } })
assert.equal(r.body.ticket.status, 'resolved')
assert.equal(r.body.ticket.count, 1)
r = await call('POST', '/api/support/status', { token: talker, body: {} })
assert.deepEqual(r.body.thread.messages, [])
assert.equal(r.body.thread.closed.status, 'resolved')
assert.equal(r.body.blocked, null)
assert.ok(!(await call('POST', '/api/admin/support', { token: supp, body: {} })).body.threads.some((t) => t.userId === talkerId), 'решённого нет среди открытых')
assert.equal(await status(supp, 'support/reply', { userId: talkerId, text: 'ещё' }), 404, 'в закрытое не ответить')
assert.equal(await status(supp, 'support/close', { userId: talkerId, status: 'closed' }), 404, 'дважды не закрыть')
r = await call('POST', '/api/admin/support/archive', { token: supp, body: { status: 'resolved' } })
const ticketId = r.body.tickets.find((t) => t.userId === talkerId).id
assert.equal(r.body.tickets.find((t) => t.userId === talkerId).by, 'Supp')
assert.equal((await call('POST', '/api/admin/support/archive', { token: supp, body: { status: 'closed' } })).body.tickets.length, 0)
r = await call('POST', '/api/admin/support/archived', { token: supp, body: { id: ticketId } })
assert.equal(r.body.ticket.messages[0].text, 'Не могу купить корону')
// Игрок пишет снова — новое обращение с чистого листа, прошлое видно в истории
r = await call('POST', '/api/support/send', { token: talker, body: { text: 'Опять не работает' } })
assert.equal(r.body.thread.messages.length, 1)
assert.equal(r.body.thread.closed, undefined)
r = await call('POST', '/api/admin/support/thread', { token: supp, body: { userId: talkerId } })
assert.equal(r.body.history.length, 1)
assert.equal(r.body.block, null)
// Закрыто без решения
await call('POST', '/api/admin/support/close', { token: boss, body: { userId: talkerId, status: 'closed' } })
assert.equal((await call('POST', '/api/support/status', { token: talker, body: {} })).body.thread.closed.status, 'closed')
// Блокировка: «Поддержка» может; игрок не пишет, пока не снимут или не истечёт
await call('POST', '/api/support/send', { token: talker, body: { text: 'спам' } })
assert.equal(await status(supp, 'support/block', { userId: talkerId, days: 0 }), 400)
r = await call('POST', '/api/admin/support/block', { token: supp, body: { userId: talkerId, days: 7, reason: 'Спам' } })
assert.equal(r.body.block.by, 'Supp')
assert.ok(r.body.block.until > Date.now() + 6 * 86_400_000)
r = await call('POST', '/api/support/send', { token: talker, body: { text: 'ещё спам' } })
assert.equal(r.status, 403)
assert.match(r.body.error, /запрещено писать.*Спам/)
assert.equal((await call('POST', '/api/support/status', { token: talker, body: {} })).body.blocked.reason, 'Спам')
assert.equal((await call('POST', '/api/admin/support', { token: supp, body: {} })).body.threads.find((t) => t.userId === talkerId).blocked, true)
await call('POST', '/api/admin/support/block', { token: boss, body: { userId: talkerId, on: false } })
assert.equal((await call('POST', '/api/support/send', { token: talker, body: { text: 'Простите' } })).status, 200)
// Навсегда
r = await call('POST', '/api/admin/support/block', { token: supp, body: { userId: talkerId, reason: '' } })
assert.equal(r.body.block.until, null)
assert.match((await call('POST', '/api/support/send', { token: talker, body: { text: 'x' } })).body.error, /навсегда/)
await call('POST', '/api/admin/support/block', { token: supp, body: { userId: talkerId, on: false } })
// Модельеру обращения недоступны
for (const op of ['support/close', 'support/block', 'support/escalate', 'support/archive']) assert.equal(await status(maker, op, { userId: talkerId }), 403, op)
// Модельер: только свои модели
for (const op of ['support', 'player', 'stats', 'admins', 'models/approve', 'models/reject']) {
  assert.equal(await status(maker, op, { nick: 'Player', id: 'x' }), 403, `модельеру нельзя ${op}`)
}
assert.equal((await call('POST', '/api/admin/cosmetics', { token: maker, body: {} })).status, 403)

// Черновик модельера
r = await call('POST', '/api/admin/models/save', { token: maker, body: orb({ id: 'maker_orb', price: 99 }) })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.items.length, 1)
assert.equal(r.body.items[0].status, 'draft')
assert.equal(r.body.items[0].author, 'maker')
assert.equal(await status(maker, 'models/save', orb({ id: 'crown' })), 409, 'встроенный предмет не заменить')
assert.equal(await status(maker2, 'models/save', orb({ id: 'maker_orb' })), 409, 'чужой id')
assert.deepEqual((await call('POST', '/api/admin/models', { token: maker2, body: {} })).body.items, [], 'чужие черновики не видны')
assert.equal(await status(maker2, 'models/delete', { id: 'maker_orb' }), 404)
// В магазине его нет, купить и выдать нельзя; мод в игре его знает
assert.equal(await catalogItem('maker_orb'), undefined)
const modCatalog = await (await worker.fetch(new Request('https://skins.test/api/cosmetics/catalog', { headers: { 'user-agent': 'HytpotchiCosmetics/4' } }), env)).json()
assert.equal(modCatalog.items.find((c) => c.id === 'maker_orb')?.draft, true)
assert.equal((await call('POST', '/api/shop/buy', { token: player, body: { nick: 'Player', item: 'maker_orb' } })).status, 404)
assert.equal((await call('POST', '/api/admin/cosmetics', { token: boss, body: { nick: 'Player', grant: ['maker_orb'] } })).status, 400)
assert.throws(() => sales.cleanCustomSale({ name: 'А', discount: 10, items: ['maker_orb'], from: 0, to: Date.now() + 1e6 }, 'x'), /Нет такого/)
// Надеть может только автор; лаунчер, не знающий черновика, его не снимает
assert.deepEqual((await call('PUT', '/api/cosmetics/Player', { token: player, body: { items: ['maker_orb'] } })).body.items, [])
assert.equal(await status(maker2, 'models/wear', { id: 'maker_orb' }), 404)
assert.deepEqual((await call('POST', '/api/admin/models/wear', { token: maker, body: { id: 'maker_orb' } })).body.items, ['maker_orb'])
assert.deepEqual((await call('GET', '/api/cosmetics/Maker')).body.items, ['maker_orb'])
assert.deepEqual((await call('PUT', '/api/cosmetics/Maker', { token: maker, body: { items: [] } })).body.items, ['maker_orb'])
assert.deepEqual((await call('POST', '/api/admin/models/wear', { token: maker, body: { id: 'maker_orb', on: false } })).body.items, [])
// Рассмотрение: отправить → отклонить с комментарием → исправить → снова отправить → одобрить
assert.equal(await status(boss, 'models/approve', { id: 'maker_orb' }), 400, 'ещё не отправлен')
r = await call('POST', '/api/admin/models/submit', { token: maker, body: { id: 'maker_orb' } })
assert.equal(r.body.items[0].status, 'review')
assert.equal(await status(maker, 'models/submit', { id: 'maker_orb' }), 400, 'уже на рассмотрении')
assert.equal((await call('POST', '/api/admin/me', { token: boss, body: {} })).body.review, 1)
assert.equal(await status(boss, 'models/reject', { id: 'maker_orb', note: '  ' }), 400)
r = await call('POST', '/api/admin/models/reject', { token: boss, body: { id: 'maker_orb', note: 'Слишком крупная' } })
r = await call('POST', '/api/admin/models', { token: maker, body: {} })
assert.equal(r.body.items[0].status, 'rejected')
assert.equal(r.body.items[0].note, 'Слишком крупная')
r = await call('POST', '/api/admin/models/save', { token: maker, body: orb({ id: 'maker_orb', price: 99 }) })
assert.equal(r.body.items[0].status, 'draft')
await call('POST', '/api/admin/models/submit', { token: maker, body: { id: 'maker_orb' } })
r = await call('POST', '/api/admin/models/approve', { token: helper, body: { id: 'maker_orb', name: 'Сфера мастера', price: 79 } })
assert.equal(r.status, 200, JSON.stringify(r.body))
item = await catalogItem('maker_orb')
assert.equal(item.name, 'Сфера мастера')
assert.equal(item.price, 79)
assert.equal(item.draft, undefined)
assert.ok((await call('GET', '/api/cosmetics/Maker')).body.owned.includes('maker_orb'), 'автору — бесплатно')
// Опубликованное модельер больше не трогает
assert.deepEqual((await call('POST', '/api/admin/models', { token: maker, body: {} })).body.items, [])
assert.equal(await status(maker, 'models/save', orb({ id: 'maker_orb' })), 409)
assert.equal(await status(maker, 'models/delete', { id: 'maker_orb' }), 404)
// Переименование: роль и черновики остаются за аккаунтом
await call('POST', '/api/admin/models/save', { token: maker2, body: orb({ id: 'second_orb' }) })
await call('POST', '/api/admin/player/rename', { token: boss, body: { nick: 'Maker2', to: 'Maker3' } })
await call('POST', '/api/admin/player/rename', { token: boss, body: { nick: 'Supp', to: 'Supp2' } })
r = await call('POST', '/api/admin/admins', { token: boss, body: {} })
assert.deepEqual(r.body.support, ['supp2'])
assert.deepEqual(r.body.modelers, ['maker', 'maker3'])
assert.equal((await call('POST', '/api/admin/models', { token: maker2, body: {} })).body.items[0].id, 'second_orb')
// Снять роль — доступ пропадает
await call('POST', '/api/admin/admins', { token: helper, body: { remove: 'supp2', role: 'support' } })
assert.equal((await call('POST', '/api/admin/me', { token: supp, body: {} })).status, 403)
await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'maker_orb' } })
await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'second_orb' } })

// Черновик админа (ROADMAP 5): в магазине нет, примерить может сам, «Опубликовать» — без рассмотрения
r = await call('POST', '/api/admin/models/save', { token: boss, body: { ...orb({ id: 'boss_draft', price: 49 }), draft: true } })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.items.find((m) => m.id === 'boss_draft').status, 'draft')
assert.equal((await catalogItem('boss_draft'))?.draft ?? true, true, 'в магазине черновика нет')
assert.deepEqual((await call('POST', '/api/admin/models/wear', { token: boss, body: { id: 'boss_draft' } })).body.items.includes('boss_draft'), true, 'примерить можно')
assert.equal(await status(maker, 'models/publish', { id: 'boss_draft' }), 403, 'модельер не публикует')
// Поправил — остаётся черновиком
await call('POST', '/api/admin/models/save', { token: boss, body: orb({ id: 'boss_draft', price: 59 }) })
assert.equal((await call('POST', '/api/admin/models', { token: boss, body: {} })).body.items.find((m) => m.id === 'boss_draft').status, 'draft')
r = await call('POST', '/api/admin/models/publish', { token: boss, body: { id: 'boss_draft' } })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.items.find((m) => m.id === 'boss_draft').status, undefined)
const published = await catalogItem('boss_draft')
assert.ok(published && !published.draft && published.price === 59, 'опубликовано — в магазине')
assert.equal(await status(boss, 'models/publish', { id: 'boss_draft' }), 400, 'уже в магазине')
assert.equal(await status(boss, 'models/save', { ...orb({ id: 'boss_draft' }), draft: true }), 400, 'опубликованное черновиком не сделать')
// Чужой черновик модельера — только через рассмотрение
await call('POST', '/api/admin/models/save', { token: maker, body: orb({ id: 'maker_draft' }) })
assert.equal(await status(boss, 'models/publish', { id: 'maker_draft' }), 400)
await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'maker_draft' } })
await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'boss_draft' } })

// ---------- Снять с продажи и убрать полностью (ROADMAP 38) ----------
{
  const hasItem = async (id, q = '') => (await call('GET', '/api/cosmetics/catalog' + q)).body.items.find((c) => c.id === id)
  const modHas = async (id) =>
    (await (await worker.fetch(new Request('https://skins.test/api/cosmetics/catalog', { headers: { 'user-agent': 'HytpotchiCosmetics/4' } }), env)).json()).items.some((c) => c.id === id)
  const state = (id, st) => call('POST', '/api/admin/models/state', { token: helper, body: { id, state: st } })
  assert.equal(await hasItem('viking_helmet'), undefined, 'шлем викинга снят по умолчанию')
  assert.equal((await hasItem('viking_helmet', '?retired=1')).retired, true, 'новый лаунчер видит его с пометкой')
  const paid = (await call('GET', '/api/cosmetics/catalog')).body.items.find((c) => c.price > 0)
  assert.equal(await status(maker, 'models/state', { id: paid.id, state: 'removed' }), 403, 'модельер не убирает')
  assert.equal(await status(boss, 'models/state', { id: 'нет_такого', state: 'removed' }), 400)
  assert.equal(await status(boss, 'models/state', { id: paid.id, state: 'что-то' }), 400)

  // Снят с продажи: не купить, у купивших остаётся
  r = await state(paid.id, 'retired')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok(r.body.retired.includes(paid.id) && r.body.retired.includes('viking_helmet'))
  assert.equal(await hasItem(paid.id), undefined, 'в витрине нет')
  assert.equal(sales.salePrice(paid.id, []), undefined, 'не купить')
  assert.ok(await modHas(paid.id), 'мод видит — у купивших остаётся')

  // Убран полностью: нет нигде, даже в игре; покупка помнится
  await call('POST', '/api/admin/cosmetics', { token: boss, body: { nick: 'Helper', grant: [paid.id] } })
  await call('PUT', '/api/cosmetics/Helper', { token: helper, body: { items: [paid.id] } })
  r = await state(paid.id, 'removed')
  assert.ok(r.body.removed.includes(paid.id) && !r.body.retired.includes(paid.id))
  assert.equal(await hasItem(paid.id, '?retired=1'), undefined)
  assert.equal(await modHas(paid.id), false, 'и в игре нет')
  let mine = (await call('GET', '/api/cosmetics/Helper')).body
  assert.ok(!mine.items.includes(paid.id), 'не надет')
  assert.ok(mine.owned.includes(paid.id), 'покупка помнится')
  assert.deepEqual((await call('POST', '/api/admin/models/states', { token: boss, body: {} })).body.removed, [paid.id])

  // Вернули — снова у купившего и в магазине
  r = await state(paid.id, 'sale')
  assert.ok(!r.body.removed.includes(paid.id) && !r.body.retired.includes(paid.id))
  assert.ok(await hasItem(paid.id))
  assert.ok((await call('GET', '/api/cosmetics/Helper')).body.owned.includes(paid.id))
  await call('POST', '/api/admin/cosmetics', { token: boss, body: { nick: 'Helper', revoke: [paid.id] } })
  const j = (await call('POST', '/api/admin/journal', { token: boss, body: {} })).body
  assert.ok(JSON.stringify(j).includes('models/state'), 'в журнале')
}

// ---------- Праздничное оформление и подарок ----------
const hol = await import(new URL('../src/holiday.ts', import.meta.url).href)
const hAt = (t, config) => hol.activeHoliday(config, [], t)
assert.equal(hAt(msk(2026, 12, 14, 23)), null, 'до 15 декабря — обычный вид')
let h = hAt(msk(2026, 12, 15, 0))
assert.equal(h.id, 'newyear')
assert.equal(h.countdownTo, msk(2027, 1, 1, 0), 'отсчёт до полуночи 1 января по Москве')
assert.equal(h.until, msk(2027, 1, 11, 0))
assert.equal(h.gift, null, 'подарок не выбран')
assert.equal(hAt(msk(2027, 1, 1, 0) + 1000).countdownTo, null, 'Новый год наступил — без отсчёта')
assert.equal(hAt(msk(2027, 1, 10, 23)).id, 'newyear')
assert.equal(hAt(msk(2027, 1, 11, 0)), null, 'после 10 января — обычный вид')
assert.equal(hAt(msk(2026, 7, 1), { mode: 'on', gift: null }).id, 'newyear', 'включить сейчас')
assert.ok(hAt(msk(2026, 7, 1), { mode: 'on', gift: null }).until > msk(2026, 7, 1), 'включить летом: конец в будущем, иначе лаунчер не покажет')
assert.ok(hAt(msk(2027, 1, 11, 0), { mode: 'on', gift: null }).until > msk(2027, 1, 11, 0), 'включить сразу после праздника')
assert.equal(hAt(msk(2026, 12, 25), { mode: 'off', gift: null }), null, 'выключить')
// Подарок — только с 31.12 по 10.01
assert.equal(hAt(msk(2026, 12, 30), { mode: 'auto', gift: 'santa_hat' }).gift, null)
assert.deepEqual(hAt(msk(2026, 12, 31), { mode: 'auto', gift: 'santa_hat' }).gift, { item: 'santa_hat', name: CATALOG.find((c) => c.id === 'santa_hat').name })
// Скидка праздника — на плашке
h = hol.activeHoliday(undefined, sales.activeSales(sales.EMPTY_SALES, msk(2026, 12, 25)), msk(2026, 12, 25))
assert.equal(h.sale.discount, 20)
assert.throws(() => hol.cleanHolidayConfig({ mode: 'always' }, hol.EMPTY_HOLIDAY), /Режим/)
assert.throws(() => hol.cleanHolidayConfig({ gift: 'no_such' }, hol.EMPTY_HOLIDAY), /Нет такого/)

// Через сервер: настраивают владелец и админы, видно всем; подарок — один раз
assert.equal((await call('GET', '/api/holiday')).status, 200)
assert.equal(await status(supp, 'holiday'), 403, 'поддержке нельзя')
assert.equal(await status(maker, 'holiday/set', { mode: 'on' }), 403, 'модельеру нельзя')
r = await call('POST', '/api/admin/holiday/set', { token: helper, body: { mode: 'on', gift: 'santa_hat' } })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.config.mode, 'on')
assert.equal(r.body.active.id, 'newyear')
assert.equal((await call('GET', '/api/holiday')).body.holiday.id, 'newyear')
assert.equal((await call('POST', '/api/holiday/gift', { body: {} })).status, 401)
const realNow = Date.now
Date.now = () => msk(2026, 12, 31, 12)
r = await call('POST', '/api/holiday/gift', { token: talker, body: {} })
assert.equal(r.body.granted, true)
assert.equal(r.body.gift.item, 'santa_hat')
assert.ok((await call('GET', '/api/cosmetics/Talker')).body.owned.includes('santa_hat'))
assert.equal((await call('POST', '/api/holiday/gift', { token: talker, body: {} })).body.granted, false, 'второй раз — нет')
Date.now = realNow
await call('POST', '/api/admin/holiday/set', { token: boss, body: { mode: 'off', gift: null } })
assert.equal((await call('GET', '/api/holiday')).body.holiday, null)
assert.deepEqual((await call('POST', '/api/holiday/gift', { token: talker, body: {} })).body, { gift: null, granted: false })
await call('POST', '/api/admin/holiday/set', { token: boss, body: { mode: 'auto' } })

// ---------- «Сервер»: копии данных и оповещения (только владельцу) ----------
assert.equal(await status(helper, 'server'), 403, 'админу — нет')
assert.equal(await status(supp, 'server/backup'), 403)
r = await call('POST', '/api/admin/server', { token: boss, body: {} })
assert.equal(r.body.backupReady, false, 'хранилища копий ещё нет')
assert.deepEqual(r.body.backups, [])
assert.equal((await call('POST', '/api/admin/server/backup', { token: boss, body: {} })).status, 500)
const backupStore = new Map()
env.BACKUP = kvMock(backupStore)
store.set('tex:' + 'ab'.repeat(32), new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
r = await call('POST', '/api/admin/server/backup', { token: boss, body: {} })
assert.equal(r.status, 200, JSON.stringify(r.body))
const snap = r.body.snapshot
assert.ok(snap.kv > 0 && snap.hub > 0, 'и KV, и хаб')
assert.ok(snap.blobs > 0 && snap.newBlobs === snap.blobs, 'неизменяемые файлы — один раз')
assert.ok(backupStore.has('blob:tex:' + 'ab'.repeat(32)), 'текстура скина — в копии')
r = await call('POST', '/api/admin/server/backup', { token: boss, body: {} })
assert.equal(r.body.snapshot.newBlobs, 0, 'второй раз файлы не копируются')
assert.equal((await call('POST', '/api/admin/server', { token: boss, body: {} })).body.backups.length, 1, 'снимок дня заменяется')
// Скачать: одноразовая ссылка
assert.equal(await status(boss, 'server/link', { date: '1999-01-01' }), 400)
const link = (await call('POST', '/api/admin/server/link', { token: boss, body: { date: snap.date } })).body.url
const path = new URL(link).pathname + new URL(link).search
let dl = await worker.fetch(new Request(`https://skins.test${path}`), env)
assert.equal(dl.status, 200)
assert.match(dl.headers.get('content-disposition'), /hytpotchi-backup-/)
const dump = await dl.json()
assert.ok(Object.keys(dump.kv).some((k) => k.startsWith('own:')), 'покупки в копии')
assert.ok(Object.keys(dump.hub).some((k) => k.startsWith('acc:')), 'аккаунты в копии')
assert.equal((await worker.fetch(new Request(`https://skins.test${path}`), env)).status, 404, 'ссылка одноразовая')
// Старше 30 дней — удаляется
const oldNow = Date.now
Date.now = () => oldNow() + 31 * 86_400_000
await call('POST', '/api/admin/server/backup', { token: boss, body: {} })
Date.now = oldNow
assert.ok(![...backupStore.keys()].some((k) => k.startsWith(`snap:${snap.date}`)), 'старый снимок удалён')

// Оповещения: сигнал от VPS, тишина → сообщение, вернулся → сообщение
env.RELAY_KEY = 'relay-key-0123456789'
env.TELEGRAM_TOKEN = 'test-token'
const sent = []
// Run the relay check outside minute zero, when unrelated hourly notices run.
const heartbeatTick = {cron:'*/5 * * * *',scheduledTime:Date.UTC(2026,11,26,12,5)}
const prevFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const u = typeof input === 'string' ? input : input.url
  if (!u.startsWith('https://api.telegram.org/')) return prevFetch(input, init)
  if (u.includes('/getUpdates')) return Response.json({ ok: true, result: [{ message: { chat: { id: 42, type: 'private', username: 'boss' } } }] })
  sent.push(JSON.parse(init.body))
  return Response.json({ ok: true })
}
const beat = (key, relay = true) =>
  worker.fetch(new Request('https://skins.test/api/monitor/beat', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ relay }) }), env)
assert.equal((await beat('wrong')).status, 403)
await worker.scheduled(heartbeatTick, env)
assert.equal(sent.length, 1, 'нашёл чат и поздоровался')
assert.match(sent[0].text, /Оповещения Hytpotchi включены/)
const firstBeat = await beat('relay-key-0123456789')
assert.equal((await firstBeat.json()).chat, 42, 'VPS узнаёт чат из ответа')
await worker.scheduled(heartbeatTick, env)
assert.equal(sent.length, 1, 'VPS на связи — тихо')
Date.now = () => oldNow() + 20 * 60_000
await worker.scheduled(heartbeatTick, env)
await worker.scheduled(heartbeatTick, env)
assert.equal(sent.length, 2, 'одно сообщение, а не каждые 5 минут')
assert.match(sent[1].text, /VPS с релеем молчит/)
await beat('relay-key-0123456789', false)
assert.match(sent[2].text, /снова на связи, но релей не отвечает/)
Date.now = oldNow
r = await call('POST', '/api/admin/server', { token: boss, body: {} })
assert.equal(r.body.telegram, true)
assert.equal(r.body.monitor.chat, '@boss')
assert.equal(r.body.monitor.relayOk, false)
// О релее пишет сервер (из России Telegram с VPS недоступен): заработал — сообщение, падает — одно
await beat('relay-key-0123456789', true)
assert.match(sent.at(-1).text, /релей на VPS снова работает/)
let n = sent.length
await beat('relay-key-0123456789', false)
await beat('relay-key-0123456789', false)
assert.equal(sent.length, n + 1, 'о падении релея — один раз')
assert.match(sent.at(-1).text, /релей на VPS не отвечает/)
await beat('relay-key-0123456789', true)
r = await call('POST', '/api/admin/server/test', { token: boss, body: {} })
assert.equal(r.body.sent, true)
assert.match(sent.at(-1).text, /Пробное сообщение/)
// Мгновенные уведомления: новое обращение — одно, пока не прочитали; модель на рассмотрении
let before = sent.length
await call('POST', '/api/support/send', { token: talker, body: { text: 'Не пришла шапка' } })
const talkerNow = (await call('POST', '/api/admin/support', { token: boss, body: {} })).body.threads.find((t) => t.nick === 'Talker')
assert.equal(sent.length, talkerNow.unreadAdmin === 1 ? before + 1 : before, 'первое непрочитанное — уведомление')
await call('POST', '/api/admin/support/thread', { token: boss, body: { userId: talkerNow.userId } })
before = sent.length
await call('POST', '/api/support/send', { token: talker, body: { text: 'Ау?' } })
assert.equal(sent.length, before + 1)
assert.match(sent.at(-1).text, /Новое обращение от Talker:\nАу\?/)
await call('POST', '/api/support/send', { token: talker, body: { text: 'Ещё раз' } })
assert.equal(sent.length, before + 1, 'пока не прочитали — без повторов')
await call('POST', '/api/admin/models/save', { token: maker, body: orb({ id: 'notify_orb', name: 'Сфера-уведомление', price: 59 }) })
await call('POST', '/api/admin/models/submit', { token: maker, body: { id: 'notify_orb' } })
assert.match(sent.at(-1).text, /Maker прислал 3D-модель «Сфера-уведомление» на рассмотрение \(предлагает 59 ₽\)/)
await call('POST', '/api/admin/models/delete', { token: boss, body: { id: 'notify_orb' } })
globalThis.fetch = prevFetch
delete env.TELEGRAM_TOKEN
delete env.BACKUP

// ---------- Блокировка аккаунта (ROADMAP 8) ----------
{
  const bad = await register('Cheater')
  assert.equal((await call('PUT', '/api/cosmetics/Cheater', { token: bad, body: { items: ['cap'] } })).status, 200)
  assert.deepEqual((await call('GET', '/api/cosmetics/Cheater')).body.items, ['cap'])
  assert.equal(await status(maker, 'player/ban', { nick: 'Cheater', reason: 'читы' }), 403, 'модельер не блокирует')
  assert.equal(await status(helper, 'player/ban', { nick: 'Cheater', reason: '' }), 400, 'без причины нельзя')
  assert.equal(await status(helper, 'player/ban', { nick: 'Cheater', reason: 'читы', until: Date.now() - 1000 }), 400, 'срок в прошлом')
  assert.equal(await status(helper, 'player/ban', { nick: 'Boss', reason: 'просто так' }), 400, 'владельца нельзя')
  assert.equal(await status(helper, 'player/ban', { nick: 'Maker', reason: 'просто так' }), 403, 'сотрудника — только владелец')

  let r = await call('POST', '/api/admin/player/ban', { token: helper, body: { nick: 'Cheater', reason: 'читы на сервере' } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.ban.reason, 'читы на сервере')
  assert.equal(r.body.ban.until, null)
  assert.equal(r.body.ban.by, 'Helper')
  // Выданный раньше токен больше не работает — игрок видит причину и срок
  r = await call('POST', '/api/account/me', { token: bad, body: {} })
  assert.equal(r.status, 403)
  assert.match(r.body.error, /заблокирован навсегда/)
  assert.match(r.body.error, /читы на сервере/)
  r = await call('POST', '/api/account/login', { body: { nick: 'Cheater', password: 'correct horse 42' } })
  assert.equal(r.status, 403, 'войти заново нельзя')
  assert.match(r.body.error, /читы/)
  // Косметика не видна ни в игре, ни на сайте; купленное не трогаем
  assert.deepEqual((await call('GET', '/api/cosmetics/Cheater')).body.items, [])
  assert.deepEqual((await call('GET', '/api/profile/Cheater')).body.worn, [])
  // Обжаловать — через поддержку, тем же токеном
  assert.equal((await call('POST', '/api/support/send', { token: bad, body: { text: 'Я не читер!' } })).status, 200)
  r = await call('POST', '/api/admin/player', { token: helper, body: { nick: 'Cheater' } })
  assert.equal(r.body.ban.reason, 'читы на сервере')

  // Разблокировать: тот же токен снова работает, косметика вернулась
  r = await call('POST', '/api/admin/player/unban', { token: helper, body: { nick: 'Cheater' } })
  assert.equal(r.status, 200)
  assert.equal(r.body.ban, null)
  assert.equal((await call('POST', '/api/account/me', { token: bad, body: {} })).status, 200)
  assert.deepEqual((await call('GET', '/api/cosmetics/Cheater')).body.items, ['cap'])

  // Поддержка тоже блокирует, но не сотрудников
  const sup = await register('SuppBan')
  await call('POST', '/api/admin/admins', { token: boss, body: { add: 'suppban', role: 'support' } })
  assert.equal(await status(sup, 'player/ban', { nick: 'Maker', reason: 'просто так' }), 403, 'поддержка не блокирует сотрудника')
  assert.equal(await status(sup, 'player/ban', { nick: 'Cheater', reason: 'спам в чате', until: Date.now() + 3600_000 }), 200)
  assert.equal((await call('POST', '/api/account/me', { token: bad, body: {} })).status, 403)
  assert.equal(await status(sup, 'player/unban', { nick: 'Cheater' }), 200)
  await call('POST', '/api/admin/admins', { token: boss, body: { remove: 'suppban', role: 'support' } })

  // На срок: пока действует — нельзя, в сообщении дата
  r = await call('POST', '/api/admin/player/ban', { token: boss, body: { nick: 'Cheater', reason: 'оскорбления', until: Date.now() + 86400_000 } })
  assert.equal(r.status, 200)
  r = await call('POST', '/api/account/me', { token: bad, body: {} })
  assert.match(r.body.error, /заблокирован до .*МСК/)
  await call('POST', '/api/admin/player/unban', { token: boss, body: { nick: 'Cheater' } })
}

// Владелец убирает админа — доступ пропадает
await call('POST', '/api/admin/admins', { token: boss, body: { remove: 'helper' } })
assert.equal((await call('POST', '/api/admin/me', { token: helper, body: {} })).status, 403)

// ---------- Журнал действий админов (только владельцу) ----------
await call('POST', '/api/admin/announce', { token: boss, body: { text: 'Турнир в пятницу' } })
await call('POST', '/api/admin/announce', { token: boss, body: { text: 'Турнир в субботу' } })
await call('POST', '/api/admin/player/rename', { token: boss, body: { nick: 'нет такого', to: 'x' } })
await call('POST', '/api/admin/cosmetics', { token: boss, body: { nick: 'Boss', grant: ['santa_hat'] } })
await call('POST', '/api/admin/cosmetics', { token: boss, body: { nick: 'Boss' } })
r = await call('POST', '/api/admin/journal', { token: boss, body: {} })
assert.equal(r.status, 200, JSON.stringify(r.body))
const jr = r.body.entries
assert.ok(jr.length > 5)
assert.ok(jr.every((e, i) => i === 0 || e.id < jr[i - 1].id), 'новые первыми')
assert.ok(!jr.some((e) => ['me', 'stats', 'support', 'journal', 'player'].includes(e.op)), 'просмотр не пишется')
assert.equal(jr[0].op, 'cosmetics', 'выдача предмета записана, просмотр купленного — нет')
assert.equal(jr[0].target, 'Boss')
assert.match(jr[0].details, /santa_hat/)
assert.equal(jr[1].op, 'player/rename')
assert.equal(jr[1].ok, false, 'неудачное действие тоже в журнале')
assert.ok(jr[1].error)
assert.equal(jr[2].op, 'announce')
assert.equal(jr[2].before, '"Турнир в пятницу"', 'было → стало')
assert.match(jr[2].details, /субботу/)
assert.equal(jr[2].by, 'Boss')
assert.equal(jr[2].source, 'launcher')
assert.ok(!JSON.stringify(jr).includes('correct horse'), 'пароли не попадают в журнал')
// Страницы: before — продолжить с этого номера
r = await call('POST', '/api/admin/journal', { token: boss, body: { limit: 2 } })
assert.equal(r.body.entries.length, 2)
const page2 = await call('POST', '/api/admin/journal', { token: boss, body: { limit: 2, before: r.body.next } })
assert.equal(page2.body.entries[0].id, r.body.entries[1].id - 1)
// Длинное и файлы — кратко
const { brief } = await import(new URL('../src/admin-routes.ts', import.meta.url).href)
assert.ok(brief({ text: 'я'.repeat(1000), files: { a: 'QUJD'.repeat(9999) } }).length <= 401)
assert.ok(!brief({ files: { a: 'QUJD' }, password: 'p' }).includes('QUJD'))

// ---------- Модератор (ROADMAP 33): жалобы на скриншоты, временные блокировки ----------
{
  // Helper выше сняли с админов — вернём
  await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Helper', role: 'admin' } })
  const mod = await register('Moddy')
  const victim = await register('Victim')
  await register('Snitch')
  assert.equal((await call('POST', '/api/admin/admins', { token: helper, body: { add: 'Moddy', role: 'moderator' } })).status, 403, 'новые роли выдаёт только владелец')
  assert.equal((await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Moddy', role: 'moderator' } })).status, 200)
  const me = (await call('POST', '/api/admin/me', { token: mod, body: {} })).body
  assert.deepEqual([me.role, me.access], ['moderator', ['moderation', 'telegram']])
  assert.equal((await call('POST', '/api/admin/stats', { token: mod, body: {} })).status, 403, 'чужие разделы закрыты')
  assert.equal((await call('POST', '/api/admin/player/ban', { token: mod, body: { nick: 'Victim', reason: 'тест' } })).status, 403, 'бессрочно — нет')

  // Скриншот у Victim и у самого модератора, жалобы от Snitch
  const shots = hub.hub.shots
  shots.d.isFriend = async () => true
  const uid = async (n) => (await hub.hub.userByNick(n)).id
  const upload = async (userId) => {
    const { id } = await shots.begin({ id: userId }, { parts: 1, thumbParts: 1, w: 100, h: 100 })
    await shots.part({ id: userId }, { id, kind: 'f', n: 0, data: 'QUJD' })
    await shots.part({ id: userId }, { id, kind: 't', n: 0, data: 'QUJD' })
    await shots.finish({ id: userId }, { id })
    return id
  }
  const snitch = { id: await uid('Snitch'), nick: 'Snitch' }
  const vShot = await upload(await uid('Victim'))
  const mShot = await upload(await uid('Moddy'))
  await shots.report(snitch, { owner: await uid('Victim'), id: vShot, reason: 'неприлично' })
  await shots.report(snitch, { owner: await uid('Moddy'), id: mShot, reason: 'спам' })

  let q = (await call('POST', '/api/admin/moderation/reports', { token: mod, body: {} })).body
  assert.equal(q.open.length, 2)
  assert.equal((await call('POST', '/api/admin/me', { token: mod, body: {} })).body.reports, 2)
  const onMe = q.open.find((r) => r.ownerNick === 'Moddy')
  const onVictim = q.open.find((r) => r.ownerNick === 'Victim')
  assert.equal((await call('POST', '/api/admin/moderation/resolve', { token: mod, body: { id: onMe.id, action: 'ok' } })).status, 403, 'жалобу на свой скриншот не разбирает')
  assert.equal((await call('POST', '/api/admin/moderation/shot', { token: mod, body: { id: onVictim.id, kind: 't', n: 0 } })).body.data, 'QUJD')
  assert.equal((await call('POST', '/api/admin/moderation/resolve', { token: mod, body: { id: onMe.id, action: 'remove' } })).status, 403)
  // Скриншот сотрудника убирает только владелец; «всё в порядке» — можно
  assert.equal((await call('POST', '/api/admin/moderation/resolve', { token: helper, body: { id: onMe.id, action: 'remove' } })).status, 403)
  assert.equal((await call('POST', '/api/admin/moderation/resolve', { token: boss, body: { id: onMe.id, action: 'ok' } })).status, 200)
  q = (await call('POST', '/api/admin/moderation/resolve', { token: mod, body: { id: onVictim.id, action: 'remove_ban' } })).body
  assert.equal(q.open.length, 0)
  assert.equal(q.closed.find((r) => r.id === onVictim.id).closedBy, 'Moddy')

  // Временная блокировка: только 1 ч / 1 д / 7 д, с причиной; снять — свою
  assert.equal((await call('POST', '/api/admin/moderation/ban', { token: mod, body: { nick: 'Victim', reason: 'флуд', hours: 5 } })).status, 400)
  assert.equal((await call('POST', '/api/admin/moderation/ban', { token: mod, body: { nick: 'Helper', reason: 'флуд', hours: 1 } })).status, 403, 'сотрудника — нет')
  let r = await call('POST', '/api/admin/moderation/ban', { token: mod, body: { nick: 'Victim', reason: 'флуд в чате', hours: 24 } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok(r.body.ban.until > Date.now() + 23 * 3600_000 && r.body.ban.until < Date.now() + 25 * 3600_000)
  assert.equal((await call('POST', '/api/admin/moderation/reports', { token: mod, body: {} })).body.myBans[0].nick, 'Victim')
  assert.equal((await call('POST', '/api/account/me', { token: victim, body: {} })).status, 403, 'заблокирован')
  await call('POST', '/api/admin/player/ban', { token: helper, body: { nick: 'Snitch', reason: 'админская', until: null } })
  assert.equal((await call('POST', '/api/admin/moderation/unban', { token: mod, body: { nick: 'Snitch' } })).status, 403, 'чужую блокировку не снять')
  assert.equal((await call('POST', '/api/admin/moderation/unban', { token: mod, body: { nick: 'Victim' } })).status, 200)
  assert.equal((await call('POST', '/api/admin/moderation/reports', { token: mod, body: {} })).body.myBans.length, 0)
  const jr = (await call('POST', '/api/admin/journal', { token: boss, body: {} })).body.entries
  assert.ok(jr.some((e) => e.op === 'moderation/ban' && e.by === 'Moddy' && e.role === 'moderator'), 'в журнале')
  assert.ok(!jr.some((e) => e.op === 'moderation/reports'), 'просмотр не пишется')
}

// Ограниченные предметы и постоянные наборы (ROADMAP 13, 12)
{
  const sell = (id, from, to) => call('POST', '/api/admin/sales/window', { token: boss, body: { id, from, to } })
  const buy = (item, to) => call('POST', '/api/shop/buy', { token: player, body: { nick: 'Player', item, ...(to && { to }) } })
  const item = async (id, q = '') => (await call('GET', `/api/cosmetics/catalog${q}`)).body.items.find((c) => c.id === id)
  assert.equal((await call('POST', '/api/admin/sales/window', { token: player, body: { id: 'angel_wings', to: 1 } })).status, 403)
  assert.equal((await sell('nope', null, Date.now() + 1e6)).status, 400)
  assert.equal((await sell('angel_wings', Date.now() + 2e6, Date.now() + 1e6)).status, 400)
  const until = Date.now() + 86_400_000
  assert.deepEqual((await sell('angel_wings', null, until)).body.windows, { angel_wings: { from: null, to: until } })
  assert.equal((await item('angel_wings')).saleUntil, until)
  // Счёт выставлен до конца продажи — после оплаты предмет выдаётся, даже если срок уже вышел
  const early = await buy('angel_wings')
  assert.equal(early.status, 200)
  await sell('angel_wings', null, Date.now() - 1000)
  assert.equal(await item('angel_wings'), undefined, 'старым лаунчерам не показываем')
  assert.equal((await item('angel_wings', '?retired=1')).retired, true)
  assert.equal((await buy('angel_wings')).status, 404)
  assert.equal((await buy('angel_wings', 'Helper')).status, 404, 'и подарить нельзя')
  assert.ok(!(await call('POST', '/api/admin/models/states', { token: boss, body: {} })).body.retired.includes('angel_wings'), 'в «снятые» не попадает')
  await call('GET', `/api/shop/payment/${early.body.paymentId}`, { token: player })
  assert.ok((await call('GET', '/api/cosmetics/Player')).body.owned.includes('angel_wings'))
  await sell('angel_wings', Date.now() + 1e6, null)
  assert.equal((await buy('angel_wings')).status, 404, 'продажа ещё не началась')

  const three = ['fox_tail', 'cat_ears', 'cat_tail']
  assert.equal((await call('POST', '/api/admin/sales/set', { token: boss, body: { set: { name: 'Мало', discount: 20, items: ['fox_tail'] } } })).status, 400)
  const made = await call('POST', '/api/admin/sales/set', { token: boss, body: { set: { name: 'Лис', discount: 30, items: three } } })
  assert.equal(made.status, 200)
  const set = made.body.sets[0]
  assert.ok(set.id.startsWith('set_') && made.body.windows.angel_wings, 'набор не стирает даты')
  const price = (id) => CATALOG.find((c) => c.id === id).price
  const now = (await call('GET', '/api/cosmetics/catalog')).body
  assert.equal(now.items.find((c) => c.id === 'fox_tail').price, price('fox_tail'), 'по отдельности — обычная цена')
  assert.equal(now.sales.length, 0, 'набор — не акция')
  assert.equal(now.sets[0].bundle, `bundle_${set.id}`)
  let b = await buy(`bundle_${set.id}`)
  assert.equal(invoices.get(b.body.paymentId).amount, three.reduce((s, id) => s + Math.round(price(id) * 0.7), 0))
  // Остался один предмет — скидки набора нет
  await call('POST', '/api/admin/player/grant', { token: boss, body: { nick: 'Player', items: ['fox_tail', 'cat_ears'], item: 'fox_tail' } })
  // Предмет набора вне дат — в набор не входит
  await sell('cat_tail', null, Date.now() - 1000)
  assert.deepEqual((await call('GET', '/api/cosmetics/catalog')).body.sets[0].items, ['fox_tail', 'cat_ears'])
  await sell('cat_tail', null, null)
  await call('GET', '/api/cosmetics/catalog')
  const one = sales.bundleFor(set.id, ['fox_tail', 'cat_ears'], [])
  assert.equal(one.price, price('cat_tail'))
  await call('POST', '/api/admin/sales/unset', { token: boss, body: { id: set.id } })
  assert.equal((await buy(`bundle_${set.id}`)).status, 404)
  await sell('angel_wings', null, null)
}

{
  const coins=(token,body={},op='coins')=>call('POST','/api/admin/money/'+op,{token,body})
  assert.equal((await coins(helper)).status,403)
  const target=await coins(boss,{nick:'Boss'})
  assert.equal(target.status,200,JSON.stringify(target.body))
  const request={nick:'Boss',uid:target.body.uid,expected:0,delta:200,attempt:crypto.randomUUID(),reason:'Test credit',by:'spoof'}
  assert.equal((await coins(helper,request,'adjust')).status,403)
  const grant=await coins(boss,request,'adjust')
  assert.equal(grant.body.balance,200,JSON.stringify(grant.body))
  assert.equal((await coins(boss,request,'adjust')).body.balance,200)
  assert.equal((await coins(boss,{...request,attempt:crypto.randomUUID(),delta:-5},'adjust')).status,409)
  assert.equal((await coins(boss,{...request,attempt:crypto.randomUUID(),expected:200,delta:-201},'adjust')).status,409)
  const debit=await coins(boss,{...request,attempt:crypto.randomUUID(),expected:200,delta:-45},'adjust')
  assert.equal(debit.body.balance,155)
  assert.equal(debit.body.rows[0].by.toLowerCase(),'boss')
  assert.equal((await coins(boss)).body.rows.length,2)
}
{
  const {defaults}=await import('../src/profile-custom.ts')
  const profile=(op,body,token=boss)=>call('POST','/api/admin/profile/'+op,{token,body})
  const guest=await register('GiftUser')
  for(const nick of ['Boss','GiftUser']){
    const result=await profile('items',{nick})
    assert.equal(result.status,200,JSON.stringify(result.body))
    const gift={nick,uid:result.body.uid,items:['orbit','veil']}
    assert.equal((await profile('grant',gift,guest)).status,403)
    assert.equal((await profile('grant',{...gift,uid:'wrong'})).status,400)
    assert.equal((await profile('grant',{...gift,items:['invalid']})).status,400)
    assert.equal((await profile('grant',gift)).body.added.length,2)
    assert.deepEqual((await profile('grant',gift)).body.added,[])
    assert.ok((await profile('items',{nick})).body.owned.includes('orbit'))
  }
  const info=(await profile('items',{nick:'GiftUser'})).body
  const revoke={nick:info.nick,uid:info.uid,items:['orbit','veil'],by:'spoof'}
  const worn=await call('POST','/api/plus/social',{token:guest,body:{nick:info.nick,action:'wear',item:'veil'}})
  assert.equal(worn.body.look.fx,'veil')
  assert.equal((await profile('revoke',revoke,guest)).status,403)
  assert.equal((await profile('history',{},guest)).status,403)
  assert.equal((await profile('revoke',revoke)).body.added.length,2)
  assert.deepEqual((await profile('revoke',revoke)).body.added,[])
  const after=await call('POST','/api/plus/social',{token:guest,body:{nick:info.nick,action:'list'}})
  assert.equal(after.body.look.fx,'')
  assert.ok(!after.body.collection.includes('veil'))
  const logs=(await profile('history',{})).body.rows
  assert.equal(logs.length,3)
  assert.equal(logs[0].by,'Boss')
  assert.equal(logs[0].uid,info.uid)
  assert.ok(logs[0].actor)
  assert.equal((await profile('history',{nick:info.nick,filters:{item:'veil',by:'bos',action:'revoke'}})).body.rows.length,1)
  assert.equal((await profile('history',{filters:{from:logs[0].at+1}})).body.rows.length,0)
  const badge={kind:'badge',name:'Рассвет',color:'#88ccaa',icon:'♛'}
  assert.equal((await profile('create',{award:badge},guest)).status,403)
  assert.equal((await profile('create',{award:{...badge,icon:'<svg>'}})).status,400)
  assert.equal((await profile('create',{award:badge})).status,200)
  assert.equal((await profile('create',{award:badge})).status,400)
  assert.equal((await profile('create',{award:{...badge,name:'Путник',kind:'title'}})).status,200)
  const awards=(await profile('catalog',{})).body.awards
  assert.equal(awards.length,2)
  for(const nick of ['Boss','GiftUser']){
    const user=(await profile('items',{nick})).body
    const gift={nick,uid:user.uid,items:awards.map(x=>x.id)}
    const readAwards=async()=>(await call('POST','/api/plus/social',{token:guest,body:{nick,action:'list'}})).body.awards
    assert.equal((await profile('grant',gift)).body.added.length,2)
    const granted=await readAwards()
    assert.equal(granted.length,2)
    assert.equal((await profile('revoke',gift)).body.added.length,2)
    assert.deepEqual(await readAwards(),[])
    await profile('grant',gift)
    assert.notEqual((await readAwards())[0].id,granted[0].id)
  }
  const display={nickGlow:'iris',effect:'prism',pose:'dance',stage:'lake',signature:'Хранитель',signatureColor:'#65dfbb',frame:'orbit',pins:['welcome'],title:'wanderer',displayBadge:'veteran',displayItems:['veil'],showcase:['angel_wings']}
  const update=await call('POST','/api/plus/design',{token:boss,body:{visibility:'all',design:display}})
  assert.equal(update.status,200,JSON.stringify(update.body))
  const visible=(await call('GET','/api/profile/Boss')).body.design
  assert.equal(visible.staffDisplay,true)
  for(const key of Object.keys(display))assert.deepEqual(visible[key],display[key])
  const art={...defaults,title:'Artist'}
  assert.equal((await profile('custom',{art},guest)).status,403)
  assert.equal((await profile('custom',{art:{...art,ink:'url(test)'}})).status,400)
  assert.equal((await profile('custom',{nick:'GiftUser',art})).body.art.title,'Artist')
  const read=async nick=>(await call('POST','/api/plus/social',{token:guest,body:{nick,action:'list'}})).body
  assert.equal((await read('Boss')).art?.title,'Artist')
  assert.ok(!(await read('GiftUser')).art)
  assert.equal((await profile('custom',{art:null})).body.art,null)
  assert.equal((await call('POST','/api/admin/money/coins',{token:boss,body:{nick:'Boss'}})).body.balance,155)
}
globalThis.fetch = realFetch
console.log('admin: все проверки пройдены')
