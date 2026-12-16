// Тест сводки дня в Telegram (ROADMAP 48): настройки, текст, отправка раз в день в заданное время
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const dg = await import(new URL('../src/digest.ts', import.meta.url).href)
const { hubAdmin, monitorState } = await import(new URL('../src/admin-routes.ts', import.meta.url).href)

// ---------- Проверка настроек ----------
assert.deepEqual(dg.cleanDigest({ enabled: true, time: '9:05' }), { enabled: true, time: '09:05' })
assert.deepEqual(dg.cleanDigest({ time: '23:00' }), { enabled: true, time: '23:00' }, 'по умолчанию включено')
assert.deepEqual(dg.cleanDigest({ enabled: false, time: '23:00' }), { enabled: false, time: '23:00' })
assert.equal(dg.cleanDigest({ time: '23:03' }), null, 'минуты не кратны 5')
assert.equal(dg.cleanDigest({ time: '24:00' }), null)
assert.equal(dg.cleanDigest({ time: '23:60' }), null)
assert.equal(dg.cleanDigest({ time: 'вечером' }), null)
assert.equal(dg.cleanDigest(null), null)

// ---------- Текст ----------
const MSK = 3 * 3600_000
const at = Date.parse('2026-12-16T23:00:00Z') - MSK // 23:00 по Москве
const empty = { sales: { count: 0, sum: 0, items: {} }, crashes: { count: 0, causes: {} }, joins: {}, registrations: 0 }
let text = dg.digestText({ day: '2026-12-16', stats: empty, tickets: 0 }, at)
assert.match(text, /Сводка за 16\.12 \(с 00:00 до 23:00 МСК\)/)
assert.match(text, /Новых игроков: 0/)
assert.match(text, /Продаж нет/)
assert.match(text, /обращений в поддержку: 0/)
assert.match(text, /отчётов не пришло/)
text = dg.digestText(
  {
    day: '2026-12-16',
    stats: {
      ...empty,
      registrations: 7,
      sales: { count: 3, sum: 1500, items: {}, refunded: 300 },
      crashes: { count: 5, causes: { 'Мало памяти': 3, 'Не та Java': 1, 'Конфликт модов': 1, Другое: 0 } },
    },
    tickets: 2,
  },
  at,
)
assert.match(text, /Новых игроков: 7/)
assert.match(text, /Продажи: 3 на 1 200 ₽ \(возвраты: 300 ₽\)/)
assert.match(text, /обращений в поддержку: 2/)
assert.match(text, /Вылетов \(отчёты из лаунчеров\): 5/)
assert.match(text, /• Мало памяти — 3/)
assert.equal((text.match(/•/g) ?? []).length, 3, 'не больше трёх причин')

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
const env = { SKINS, FRIENDS: { idFromName: (n) => n, get: () => hub }, ADMIN_NICKS: 'Boss', TELEGRAM_TOKEN: '1:t' }

const sent = []
let telegramOk = true
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (!url.startsWith('https://api.telegram.org/')) return realFetch(input, init)
  if (!telegramOk) return new Response('нет связи', { status: 502 })
  if (url.endsWith('/sendMessage')) sent.push(JSON.parse(init.body))
  return Response.json({ ok: true, result: true })
}

const call = async (path, token, body = {}) => {
  const r = await worker.fetch(
    new Request(`https://skins.test${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, 'cf-connecting-ip': '5.6.7.8' },
    }),
    env,
  )
  return { status: r.status, body: await r.json() }
}
const register = async (nick) =>
  (
    await worker.fetch(
      new Request('https://skins.test/api/account/register', {
        method: 'POST',
        body: JSON.stringify({ nick, password: 'correct horse 42' }),
        headers: { 'cf-connecting-ip': '5.6.7.8' },
      }),
      env,
    )
  ).json()
const boss = (await register('Boss')).token
const helper = (await register('Helper')).token
await call('/api/admin/admins', boss, { add: 'Helper', role: 'support' })

// Настройки — только владелец
assert.equal((await call('/api/admin/server/digest', helper)).status, 403)
let r = await call('/api/admin/server/digest', boss)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.deepEqual(r.body, { enabled: true, time: '23:00', last: null })
assert.equal((await call('/api/admin/server/digest/save', boss, { enabled: true, time: '23:07' })).status, 400)
assert.equal((await call('/api/admin/server/digest/save', helper, { enabled: true, time: '00:00' })).status, 403)

// Время по Москве «сейчас»: сводку ставим на 00:00 — уже пора; на 23:55 сегодня — ещё рано (если сейчас не 23:55+)
const now = Date.now()
const mskNow = new Date(now + MSK)
const minutes = mskNow.getUTCHours() * 60 + mskNow.getUTCMinutes()

// Выключено — ничего не шлём
await call('/api/admin/server/digest/save', boss, { enabled: false, time: '00:00' })
assert.equal(await dg.digestCron(env, now), false)

// Чата владельца нет — не шлём, но день отмечаем, чтобы не дёргать хаб до полуночи
r = await call('/api/admin/server/digest/save', boss, { enabled: true, time: '00:00' })
assert.equal(r.status, 200)
assert.equal(await dg.digestCron(env, now), false)
assert.equal((await call('/api/admin/server/digest', boss)).body.last, mskNow.toISOString().slice(0, 10))
assert.equal(sent.length, 0)

// Чат найден: сбросим «уже отправлено», проверим «ещё рано», ошибку Telegram и отправку
const state = await monitorState(env)
await hubAdmin(env, 'monitor/set', { state: { ...state, chat: { id: 42, name: '@boss' } } })
await hubAdmin(env, 'tg/put', { key: dg.DIGEST_KEY, value: { enabled: true, time: '00:00' }, ttl: null })
if (minutes < 23 * 60 + 55) {
  await call('/api/admin/server/digest/save', boss, { enabled: true, time: '23:55' })
  assert.equal(await dg.digestCron(env, now), false, 'время ещё не пришло')
  await call('/api/admin/server/digest/save', boss, { enabled: true, time: '00:00' })
}
telegramOk = false
assert.equal(await dg.digestCron(env, now), false, 'Telegram не ответил')
assert.equal((await call('/api/admin/server/digest', boss)).body.last, null, 'день не отмечен — повторим через 5 минут')
telegramOk = true
assert.equal(await dg.digestCron(env, now), true)
assert.equal(sent.length, 1)
assert.equal(sent[0].chat_id, 42)
assert.match(sent[0].text, /Сводка за/)
assert.match(sent[0].text, /Новых игроков: 2/, 'Boss и Helper зарегистрировались сегодня')
assert.equal(await dg.digestCron(env, now), false, 'второй раз за день не шлём')
assert.equal(sent.length, 1)

// Сохранение настроек не сбрасывает «уже отправлено сегодня»
r = await call('/api/admin/server/digest/save', boss, { enabled: true, time: '00:05' })
assert.equal(r.body.last, mskNow.toISOString().slice(0, 10))
assert.equal(await dg.digestCron(env, now), false)
assert.equal(sent.length, 1)

// Без бота — ничего
assert.equal(await dg.digestCron({ ...env, TELEGRAM_TOKEN: '' }, now), false)

globalThis.fetch = realFetch
console.log('digest: все проверки пройдены')
