// Скриншоты в профиль (ROADMAP 28): загрузка кусками, только друзьям, жалоба, удаление админом
import assert from 'node:assert/strict'

const { Shots, MAX_SHOTS, PART_BYTES } = await import(new URL('../src/shots.ts', import.meta.url).href)

function memoryStorage() {
  const map = new Map()
  return {
    map,
    async get(k) {
      const v = map.get(k)
      return v === undefined ? undefined : structuredClone(v)
    },
    async put(k, v) {
      map.set(k, structuredClone(v))
    },
    async delete(k) {
      return map.delete(k)
    },
  }
}

const storage = memoryStorage()
let clock = 1_000_000
const friends = new Set(['a|b', 'b|a'])
const reports = []
const notices = []
const shots = new Shots({
  storage,
  now: () => clock,
  isFriend: async (x, y) => friends.has(`${x}|${y}`),
  report: async (me, text) => {
    reports.push({ me, text })
    return true
  },
  notify: async (id, text) => notices.push({ id, text }),
  nickOf: async (id) => ({ a: 'Alice', b: 'Bob', c: 'Carl' })[id] ?? null,
})

const A = { id: 'a', nick: 'Alice' }
const B = { id: 'b', nick: 'Bob' }
const C = { id: 'c', nick: 'Carl' }
const part = Buffer.alloc(100, 7).toString('base64')

async function rejects(p, status, what) {
  await assert.rejects(p, (e) => e.status === status, what)
}

async function upload(user, parts = 2) {
  const { id } = await shots.begin(user, { parts, thumbParts: 1, w: 1280, h: 720 })
  for (let n = 0; n < parts; n++) await shots.part(user, { id, kind: 'f', n, data: part })
  await shots.part(user, { id, kind: 't', n: 0, data: part })
  return { id, ...(await shots.finish(user, { id })) }
}

// Загрузка: не все куски — не готово; повтор куска не ломает
{
  const { id } = await shots.begin(A, { parts: 2, thumbParts: 1, w: 1280, h: 720 })
  await shots.part(A, { id, kind: 'f', n: 0, data: part })
  await shots.part(A, { id, kind: 'f', n: 0, data: part })
  await rejects(shots.finish(A, { id }), 409, 'не все куски')
  await shots.part(A, { id, kind: 'f', n: 1, data: part })
  await shots.part(A, { id, kind: 't', n: 0, data: part })
  const r = await shots.finish(A, { id })
  assert.equal(r.shots.length, 1)
  assert.equal(r.shots[0].parts, 2)
  assert.equal(await storage.get('shotup:a'), undefined)
}

// Кусок больше лимита, чужой номер, не base64 — отказ
{
  const { id } = await shots.begin(A, { parts: 1, thumbParts: 1, w: 100, h: 100 })
  await rejects(shots.part(A, { id, kind: 'f', n: 0, data: Buffer.alloc(PART_BYTES + 1).toString('base64') }), 400, 'большой кусок')
  await rejects(shots.part(A, { id, kind: 'f', n: 1, data: part }), 400, 'номер вне диапазона')
  await rejects(shots.part(A, { id, kind: 'f', n: 0, data: 'не base64!' }), 400, 'мусор')
  await rejects(shots.part(B, { id, kind: 'f', n: 0, data: part }), 410, 'чужая загрузка')
  await rejects(shots.begin(A, { parts: 100, thumbParts: 1, w: 100, h: 100 }), 400, 'слишком много кусков')
  // Новая загрузка убирает куски незаконченной
  await shots.part(A, { id, kind: 'f', n: 0, data: part })
  await shots.begin(A, { parts: 1, thumbParts: 1, w: 100, h: 100 })
  assert.equal(await storage.get(`shotp:${id}:f0`), undefined)
  // Через час незаконченная загрузка устаревает
  const late = await shots.begin(A, { parts: 1, thumbParts: 1, w: 100, h: 100 })
  clock += 3600_001
  await rejects(shots.part(A, { id: late.id, kind: 'f', n: 0, data: part }), 410, 'устарела')
}

// Видно только себе и друзьям
{
  const mine = await shots.view(A, {})
  const first = mine.shots[0]
  assert.equal((await shots.view(B, { id: 'a' })).shots.length, 1)
  await rejects(shots.view(C, { id: 'a' }), 403, 'не друг')
  assert.equal((await shots.get(B, { owner: 'a', id: first.id, kind: 't', n: 0 })).data, part)
  await rejects(shots.get(C, { owner: 'a', id: first.id, kind: 'f', n: 0 }), 403, 'не друг читает')
}

// Не больше MAX_SHOTS
{
  while ((await shots.list('a')).length < MAX_SHOTS) await upload(A, 1)
  await rejects(shots.begin(A, { parts: 1, thumbParts: 1, w: 100, h: 100 }), 409, 'лимит')
}

// Жалоба (ROADMAP 33): только друг, в очередь модерации с ником, скриншотом и причиной
{
  const id = (await shots.list('a'))[0].id
  await rejects(shots.report(C, { owner: 'a', id }), 403, 'жалоба не от друга')
  await rejects(shots.report(A, { owner: 'a', id }), 400, 'на себя')
  assert.deepEqual(await shots.report(B, { owner: 'a', id, reason: 'плохая картинка' }), { ok: true })
  assert.deepEqual(await shots.report(B, { owner: 'a', id, reason: 'ещё раз' }), { ok: true }, 'повтор — без второй записи')
  assert.equal(reports.length, 0, 'в поддержку больше не уходит')
  let q = await shots.queue()
  assert.equal(q.open.length, 1)
  assert.deepEqual([q.open[0].ownerNick, q.open[0].byNick, q.open[0].shot, q.open[0].reason, q.open[0].totalOnOwner], ['Alice', 'Bob', id, 'плохая картинка', 1])
  // Модератор видит картинку из жалобы
  assert.equal((await shots.reportShot({ id: q.open[0].id, kind: 'f', n: 0 })).data, part)
  // «Всё в порядке» — жалоба закрыта, скриншот на месте
  q = await shots.resolve({ id: q.open[0].id, action: 'ok' }, 'Mod')
  assert.deepEqual([q.open.length, q.closed[0].status, q.closed[0].closedBy], [0, 'ok', 'Mod'])
  assert.ok((await shots.list('a')).some((s) => s.id === id))
  await rejects(shots.resolve({ id: q.closed[0].id, action: 'remove' }, 'Mod'), 409, 'разобранную второй раз не разобрать')
  // 3 жалобы на игрока — наверх очереди
  const [, s2, s3, s4] = await shots.list('a')
  friends.add('c|a').add('a|c')
  await shots.report(C, { owner: 'a', id: s2.id })
  await shots.report(B, { owner: 'a', id: s3.id })
  await shots.report(C, { owner: 'a', id: s4.id })
  q = await shots.queue()
  assert.equal(q.open[0].openOnOwner, 3)
  // «Убрать и запретить загрузку на 7 дней»
  const target = q.open.find((r) => r.shot === s2.id)
  q = await shots.resolve({ id: target.id, action: 'remove_ban' }, 'Mod')
  assert.ok(!(await shots.list('a')).some((s) => s.id === s2.id))
  assert.match(notices.at(-1).text, /7 дней/)
  await rejects(shots.begin(A, { parts: 1, thumbParts: 1, w: 100, h: 100 }), 403, 'загрузка запрещена')
  clock += 7 * 86_400_000 + 1
  await shots.remove(A, { id: s3.id })
  assert.ok((await shots.begin(A, { parts: 1, thumbParts: 1, w: 100, h: 100 })).id, 'через 7 дней снова можно')
  await storage.delete('shotup:a')
  // Жалоба на уже убранный скриншот: «Убрать» просто закрывает её
  const gone = (await shots.queue()).open.find((r) => r.shot === s3.id)
  q = await shots.resolve({ id: gone.id, action: 'remove' }, 'Mod')
  assert.ok(!q.open.some((r) => r.shot === s3.id))
  friends.delete('c|a')
  friends.delete('a|c')
}

// Убрать свой; админ убирает любой — куски стираются, игроку уведомление
{
  const before = (await shots.list('a')).length
  const [one, two] = await shots.list('a')
  const left = (await shots.remove(A, { id: one.id })).shots
  assert.equal(left.length, before - 1)
  assert.equal(await storage.get(`shotp:${one.id}:f0`), undefined)
  await rejects(shots.remove(B, { id: two.id }), 404, 'чужой не убрать')
  assert.equal((await shots.adminGet({ userId: 'a', id: two.id, kind: 'f', n: 0 })).data, part)
  const r = await shots.adminDelete({ userId: 'a', id: two.id })
  assert.equal(r.shots.length, before - 2)
  assert.equal(await storage.get(`shotp:${two.id}:t0`), undefined)
  assert.equal(notices.at(-1).id, 'a')
  await rejects(shots.adminDelete({ userId: 'a', id: two.id }), 404, 'уже убран')
}

console.log('shots: ok')
