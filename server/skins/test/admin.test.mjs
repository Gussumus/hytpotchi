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
assert.deepEqual((await call('POST', '/api/admin/me', { token: boss, body: {} })).body, { admin: true, owner: true, role: 'owner', access: ['support', 'stats', 'sales', 'models', 'players', 'crashes', 'admins', 'announce'], nick: 'Boss', unread: 0, review: 0 })

// Админы: добавляет владелец; добавленный — админ, но не владелец и не может добавлять других
assert.equal((await call('POST', '/api/admin/admins', { token: boss, body: { add: 'NoSuchUser' } })).status, 404)
let r = await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Helper' } })
assert.deepEqual(r.body, { owners: ['boss'], admins: ['helper'], support: [], modelers: [] })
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
await call('POST', '/api/crash', { body: { cause: 'Конфликт модов', game: '1.20.1' } })
for (let i = 0; i < 7; i++) await call('POST', '/api/crash', { body: { cause: 'Спам' } })
assert.equal((await call('POST', '/api/crash', { body: { cause: 'Спам' } })).status, 429)
r = await call('POST', '/api/admin/crashes', { token: helper, body: {} })
assert.equal(r.body.crashes.length, 10)
assert.equal(r.body.crashes[8].nick, 'Player')
assert.equal(r.body.crashes[0].log, undefined, 'в списке без логов')
r = await call('POST', '/api/admin/crashes', { token: helper, body: { id: crashId } })
assert.equal(r.body.crash.log.length, 60_000)
assert.equal((await call('POST', '/api/admin/crashes', { token: player, body: {} })).status, 403)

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
assert.deepEqual(r.body, { adminsOnline: 0, thread: null })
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
assert.deepEqual(r.body, { owners: ['boss'], admins: ['helper'], support: ['supp'], modelers: ['maker', 'maker2'] })
let me = (await call('POST', '/api/admin/me', { token: supp, body: {} })).body
assert.equal(me.role, 'support')
assert.equal(me.owner, false)
assert.deepEqual(me.access, ['support', 'players'])
me = (await call('POST', '/api/admin/me', { token: maker, body: {} })).body
assert.equal(me.role, 'modeler')
assert.deepEqual(me.access, ['models'])
assert.equal(me.unread, 0)
assert.equal((await call('POST', '/api/admin/me', { token: helper, body: {} })).body.access.length, 8, 'админу — все разделы')
// «Поддержка» в сети считается для игрока
await call('POST', '/api/friends/sync', { token: boss, body: { status: 'invisible' } })
await call('POST', '/api/friends/sync', { token: supp, body: { status: 'online' } })
assert.equal((await call('POST', '/api/support/status', { token: player, body: {} })).body.adminsOnline, 1)
// «Поддержка»: обращения, ответ, карточка игрока и вылет из обращения — да; остальное — нет
assert.equal(await status(supp, 'support'), 200)
assert.equal(await status(supp, 'support/reply', { userId, text: 'Сейчас посмотрим' }), 200)
assert.equal(await status(supp, 'player', { nick: 'Player' }), 200)
assert.equal(await status(supp, 'crashes', { id: crashId }), 200)
for (const op of ['crashes', 'stats', 'sales', 'sales/save', 'models', 'announce', 'admins', 'player/rename', 'player/link-microsoft', 'payment/recheck', 'models/approve']) {
  assert.equal(await status(supp, op, { nick: 'Player', to: 'Player9' }), 403, `поддержке нельзя ${op}`)
}
assert.equal((await call('POST', '/api/admin/cosmetics', { token: supp, body: {} })).status, 403, 'поддержка не выдаёт косметику')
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

// Владелец убирает админа — доступ пропадает
await call('POST', '/api/admin/admins', { token: boss, body: { remove: 'helper' } })
assert.equal((await call('POST', '/api/admin/me', { token: helper, body: {} })).status, 403)

globalThis.fetch = realFetch
console.log('admin: все проверки пройдены')
