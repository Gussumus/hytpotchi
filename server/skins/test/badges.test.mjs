// Значки у ника (ROADMAP 39): Основатель, Ветеран, Спонсор, Plus; главный значок; ручная выдача владельцем
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { FriendsHub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const { autoBadges, addSpent, FOUNDER_UNTIL } = await import(new URL('../src/badges.ts', import.meta.url).href)

const DAY = 86_400_000
const YEAR = 365 * DAY

// ---------- Что положено само ----------
const now = Date.UTC(2027, 5, 1)
assert.deepEqual(autoBadges({ created: FOUNDER_UNTIL - 1, spent: 0, plusUntil: 0 }, now), ['founder'], 'зарегистрировался 31 декабря — Основатель')
assert.deepEqual(autoBadges({ created: FOUNDER_UNTIL, spent: 0, plusUntil: 0 }, now), [], '1 января 2027 — уже нет')
assert.deepEqual(autoBadges({ created: FOUNDER_UNTIL + 1, spent: 999, plusUntil: 0 }, FOUNDER_UNTIL + YEAR + 1), ['veteran'])
assert.deepEqual(autoBadges({ created: FOUNDER_UNTIL + 1, spent: 1000, plusUntil: 0 }, FOUNDER_UNTIL + 2 * YEAR + 1), ['sponsor', 'veteran2'], 'Ветеран II вместо Ветерана')
assert.deepEqual(autoBadges({ created: FOUNDER_UNTIL + 1, spent: 0, plusUntil: now + 1 }, now), ['plus'])
assert.deepEqual(autoBadges({ created: FOUNDER_UNTIL + 1, spent: 0, plusUntil: now - 1 }, now), [], 'подписка кончилась')

// ---------- Сервер целиком ----------
const kv = new Map()
const env = {
  SKINS: {
    async get(k) {
      return kv.has(k) ? kv.get(k) : null
    },
    async put(k, v) {
      kv.set(k, v)
    },
    async delete(k) {
      kv.delete(k)
    },
    async list({ prefix = '' } = {}) {
      return { keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }
    },
  },
  ADMIN_NICKS: 'Boss',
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
env.FRIENDS = { idFromName: (n) => n, get: () => hub }
const call = async (path, body, token) => {
  const r = await worker.fetch(
    new Request(`https://skins.test${path}`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'cf-connecting-ip': '1.2.3.4' },
    }),
    env,
  )
  return { status: r.status, body: await r.json().catch(() => null) }
}
const register = async (nick) => (await call('/api/account/register', { nick, password: 'correct horse 42' })).body.token
/** Дата регистрации — как будто аккаунт создан тогда */
const setCreated = (nick, created) => {
  const id = hubStore.get(`nick:${nick.toLowerCase()}`)
  hubStore.set(`acc:${id}`, { ...hubStore.get(`acc:${id}`), created })
}

const boss = await register('Boss')
const ann = await register('Ann')
const ben = await register('Ben')
setCreated('Boss', FOUNDER_UNTIL - DAY)
setCreated('Ann', FOUNDER_UNTIL - DAY)
setCreated('Ben', FOUNDER_UNTIL + DAY)

assert.equal((await call('/api/badges/me', {})).status, 401, 'без входа нельзя')

// Ann — Основатель
let me = (await call('/api/badges/me', {}, ann)).body
assert.deepEqual(me.badges.map((b) => b.id), ['founder'])
assert.equal(me.main.id, 'founder')
assert.equal(me.all.length, 5)

// Ben ничего не положено; покупки на 600 + 500 ₽ (одна — подарок другу) → Спонсор (собрано из истории)
assert.deepEqual((await call('/api/badges/me', {}, ben)).body.badges, [])
kv.delete('badge:ben')
kv.set('pay:0a0a0a0a0a0a0a0a0a0a0a0a', JSON.stringify({ nick: 'Ben', item: 'crown', sum: 600, status: 'succeeded', created: '' }))
kv.set('pay:0b0b0b0b0b0b0b0b0b0b0b0b', JSON.stringify({ nick: 'Ben', item: 'halo', sum: 500, status: 'succeeded', created: '', to: 'ann' }))
kv.set('pay:0c0c0c0c0c0c0c0c0c0c0c0c', JSON.stringify({ nick: 'Ben', item: 'cap', sum: 900, status: 'canceled', created: '' }))
kv.set('pays:ben', JSON.stringify(['0a0a0a0a0a0a0a0a0a0a0a0a', '0b0b0b0b0b0b0b0b0b0b0b0b', '0c0c0c0c0c0c0c0c0c0c0c0c']))
me = (await call('/api/badges/me', {}, ben)).body
assert.deepEqual(me.badges.map((b) => b.id), ['sponsor'], 'отменённый счёт не считается')
assert.equal(JSON.parse(kv.get('badge:ben')).spent, 1100)
// Новая оплата прибавляется к сумме
await addSpent(env, 'Ben', 79)
assert.equal(JSON.parse(kv.get('badge:ben')).spent, 1179)

// Plus — пока подписка активна
kv.set('plus:ann', JSON.stringify({ until: Date.now() + DAY }))
me = (await call('/api/badges/me', {}, ann)).body
assert.deepEqual(me.badges.map((b) => b.id), ['plus', 'founder'])
assert.equal(me.main.id, 'plus', 'главный — самый важный')

// Главный значок выбирает игрок; чужой выбрать нельзя
assert.equal((await call('/api/badges/main', { id: 'sponsor' }, ann)).status, 400)
assert.equal((await call('/api/badges/main', { id: 'founder' }, ann)).body.main.id, 'founder')
assert.equal((await call('/api/badges/main', { id: null }, ann)).body.main.id, 'plus', 'сбросить — снова самый важный')

// Главные значки списка ников: друзья, обращения
const of = (await call('/api/badges/of', { nicks: ['Ann', 'ben', 'Boss', 'Nobody', 'bad nick!'] }, ben)).body.players
assert.equal(of.ann.id, 'plus')
assert.equal(of.ben.id, 'sponsor')
assert.equal(of.boss.id, 'role_owner', 'у владельца главный — значок роли')
assert.equal(of.ben.id, 'sponsor', 'у обычного игрока значка роли нет')
assert.equal(of.nobody, null, 'нет такого игрока')
assert.ok(!('bad nick!' in of))

// Значки ролей (ROADMAP 32): владелец и роли из «Команды»; можно не светить роль
{
  const bossToken = boss
  let mine = (await call('/api/badges/me', {}, bossToken)).body
  assert.deepEqual(mine.badges.map((b) => b.id).slice(0, 1), ['role_owner'])
  assert.ok(mine.badges.some((b) => b.id === 'founder'))
  assert.equal(mine.all[0].id, 'role_owner', 'свои значки ролей — в списке «Значки»')
  mine = (await call('/api/badges/main', { id: 'founder' }, bossToken)).body
  assert.equal(mine.main.id, 'founder', 'роль можно не делать главной')
  mine = (await call('/api/badges/main', { id: 'none' }, bossToken)).body
  assert.equal(mine.main, null, 'можно не показывать значок вовсе')
  assert.equal(mine.hidden, true)
  assert.equal((await call('/api/badges/of', { nicks: ['Boss'] }, ben)).body.players.boss, null)
  await call('/api/badges/main', { id: null }, bossToken)
}

// Владелец выдаёт и снимает вручную; админам и игрокам нельзя
const admin = (op, body, token) => call(`/api/admin/${op}`, body, token)
assert.equal((await admin('player/badges', { nick: 'Ben', id: 'founder', mode: 'grant' }, ben)).status, 403)
let r = await admin('player/badges', { nick: 'Ben', id: 'founder', mode: 'grant' }, boss)
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.deepEqual(r.body.badges.badges.map((b) => b.id), ['sponsor', 'founder'])
assert.deepEqual(r.body.badges.grant, ['founder'])
r = await admin('player/badges', { nick: 'Ben', id: 'sponsor', mode: 'revoke' }, boss)
assert.deepEqual(r.body.badges.badges.map((b) => b.id), ['founder'], 'снятый вручную не возвращается сам')
r = await admin('player/badges', { nick: 'Ben', id: 'sponsor', mode: 'auto' }, boss)
assert.deepEqual(r.body.badges.badges.map((b) => b.id), ['sponsor', 'founder'])
assert.equal((await admin('player/badges', { nick: 'Ben', id: 'king', mode: 'grant' }, boss)).status, 400)
// Карточка игрока показывает значки
r = await admin('player', { nick: 'Ben' }, boss)
assert.deepEqual(r.body.badges.badges.map((b) => b.id), ['sponsor', 'founder'])

// Профиль друга в лаунчере (GET /api/profile/<ник>/card): значки, достижения, дата регистрации, Plus
{
  const get = async (path) => {
    const r = await worker.fetch(new Request(`https://skins.test${path}`, { headers: { 'cf-connecting-ip': '1.2.3.4' } }), env)
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  kv.set('plus:ann', JSON.stringify({ until: Date.now() + DAY, profile: { bg: 'night', caption: 'Строю замки' } }))
  let r = await get('/api/profile/ann/card')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.nick.toLowerCase(), 'ann')
  assert.equal(r.body.registered, true)
  assert.deepEqual(r.body.plus, { bg: 'night', caption: 'Строю замки' })
  assert.deepEqual(r.body.badges.map((b) => b.id), ['plus', 'founder'])
  assert.equal(r.body.mainBadge.id, 'plus')
  assert.equal(r.body.created, FOUNDER_UNTIL - DAY)
  assert.ok(r.body.achievements.some((a) => a.id === 'welcome'), 'достижения в том же ответе')
  assert.ok(r.body.achievementsTotal >= r.body.achievements.length)
  assert.equal(typeof r.body.owned, 'number')
  // Обычный профиль для сайта — без лишнего
  r = await get('/api/profile/ann')
  assert.equal(r.status, 200)
  assert.ok(!('badges' in r.body) && !('achievements' in r.body))
  // Скрытый значок у ника — в профиле значков нет
  await call('/api/badges/main', { id: 'none' }, ann)
  r = await get('/api/profile/Ann/card')
  assert.deepEqual(r.body.badges, [])
  assert.equal(r.body.mainBadge, null)
  await call('/api/badges/main', { id: null }, ann)
  // Нет такого игрока, кривой ник
  assert.equal((await get('/api/profile/Nobody/card')).status, 404)
  assert.equal((await get('/api/profile/bad!nick/card')).status, 400)
}

console.log('badges: все проверки пройдены')
