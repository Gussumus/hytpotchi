// Тест админки: доступ, админы, акции и наборы, отчёты о вылетах, объявление, статистика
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
assert.deepEqual((await call('POST', '/api/admin/me', { token: boss, body: {} })).body, { admin: true, owner: true, nick: 'Boss', unread: 0 })

// Админы: добавляет владелец; добавленный — админ, но не владелец и не может добавлять других
assert.equal((await call('POST', '/api/admin/admins', { token: boss, body: { add: 'NoSuchUser' } })).status, 404)
let r = await call('POST', '/api/admin/admins', { token: boss, body: { add: 'Helper' } })
assert.deepEqual(r.body, { owners: ['boss'], admins: ['helper'] })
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

// Владелец убирает админа — доступ пропадает
await call('POST', '/api/admin/admins', { token: boss, body: { remove: 'helper' } })
assert.equal((await call('POST', '/api/admin/me', { token: helper, body: {} })).status, 403)

globalThis.fetch = realFetch
console.log('admin: все проверки пройдены')
