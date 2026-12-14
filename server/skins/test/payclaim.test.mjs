// Столб оплаты (payclaim.ts, аудит 1.1): счёт начисляет только застолбивший первым
import assert from 'node:assert/strict'

const { PayClaims, CLAIM_STALE_MS } = await import(new URL('../src/payclaim.ts', import.meta.url).href)

// Хранилище отвечает не сразу — как настоящее: без очереди два запроса увидели бы «пусто» оба
const store = new Map()
const slow = () => new Promise((r) => setTimeout(r, 2))
const storage = {
  async get(k) {
    await slow()
    return structuredClone(store.get(k))
  },
  async put(k, v) {
    await slow()
    store.set(k, structuredClone(v))
  },
  async delete(k) {
    await slow()
    return store.delete(k)
  },
}
let clock = 1_000_000
const claims = new PayClaims(storage, () => clock)

// Пять одновременных обработчиков одного счёта — начисляет один
const requests=await Promise.all([claims.checkout('attempt','cart'),claims.checkout('attempt','cart')])
assert.equal(requests.filter(r=>r.first).length,1)
const invoice={paymentId:'p',url:'https://test.invalid/pay'}
await claims.checkout('attempt','cart',invoice)
assert.deepEqual((await claims.checkout('attempt','cart')).result,invoice)
assert.equal((await claims.checkout('attempt','another')).conflict,true)
const id = 'order-1'
const all = await Promise.all([1, 2, 3, 4, 5].map(() => claims.claim('pay', id)))
assert.equal(all.filter((r) => r.go).length, 1)
assert.ok(all.every((r) => !r.done))
const winner = all.find((r) => r.go)
assert.ok(winner.owner)
assert.deepEqual(await claims.claim('pay', id), { go: false, done: false }, 'пока начисляет — остальным ждать')
assert.deepEqual(await claims.done('pay', id, 'someone-else'), { ok: false }, 'чужой знак не закрывает')
assert.deepEqual(await claims.done('pay', id, winner.owner), { ok: true })
assert.deepEqual(await claims.claim('pay', id), { go: false, done: true })
clock += 10 * CLAIM_STALE_MS
assert.deepEqual(await claims.claim('pay', id), { go: false, done: true }, 'начисленный счёт — навсегда')

// Обработчик упал: через CLAIM_STALE_MS счёт забирает другой, а знак упавшего уже не действует
const a = await claims.claim('pay', 'order-2')
clock += CLAIM_STALE_MS - 1
assert.equal((await claims.claim('pay', 'order-2')).go, false)
clock += 1
const b = await claims.claim('pay', 'order-2')
assert.equal(b.go, true)
assert.equal(b.takeover, true)
assert.notEqual(b.owner, a.owner)
assert.deepEqual(await claims.done('pay', 'order-2', a.owner), { ok: false })
assert.deepEqual(await claims.done('pay', 'order-2', b.owner), { ok: true })

// Оплата и возврат одного счёта — разные столбы
assert.equal((await claims.claim('refund', id)).go, true)

// Странные данные — ошибка, а не столб
await assert.rejects(claims.claim('other', id))
await assert.rejects(claims.claim('pay', '../x'))
await assert.rejects(claims.claim('pay', 5))
await assert.rejects(claims.done('pay', 'a b', 'x'))

// once: одновременные вызовы — действие один раз; сбой — можно повторить
let runs = 0
const firsts = await Promise.all([1, 2, 3].map(() => claims.once('sale:x', async () => {
  runs++
  await slow()
})))
assert.equal(runs, 1)
assert.deepEqual(firsts.sort(), [false, false, true])
await assert.rejects(claims.once('sale:y', async () => {
  throw new Error('сбой')
}))
assert.equal(await claims.once('sale:y', async () => {}), true, 'после сбоя отметки нет — повтор проходит')
assert.equal(await claims.once('sale:y', async () => {}), false)

console.log('payclaim: ok')
