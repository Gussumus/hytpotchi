/**
 * Защита оплаты от двойной обработки (аудит 1.1). Один счёт могут одновременно разбирать вебхук LAVA,
 * лаунчер (спрашивает статус) и крон, а KV не обещает, что второй сразу увидит запись первого: Plus
 * продлился бы дважды, «Спонсор» и статистика начислились бы дважды.
 *
 * Поэтому перед начислением счёт «застолбляют» в хабе: у Durable Object одно хранилище и запросы идут
 * по очереди. Начисляет только тот, кто застолбил первым. Упал на середине — через CLAIM_STALE_MS счёт
 * может забрать другой; сами начисления при повторе ничего не удваивают (shop.ts).
 *
 * Хранилище хаба: paid:<вид>:<номер счёта> → { state, at, owner }.
 */
import type { StorageLike } from './hub.ts'

/** Столько ждём, прежде чем считать, что застолбивший упал, и забрать счёт себе */
export const CLAIM_STALE_MS = 5 * 60_000

export type ClaimKind = 'pay' | 'refund'
const KINDS: ClaimKind[] = ['pay', 'refund']
const ORDER_RE = /^[A-Za-z0-9_-]{1,80}$/

interface Claim {
  state: 'applying' | 'done'
  at: number
  owner: string
}

/**
 * go — начислять тебе (owner — твой знак для done); done — уже начислено;
 * иначе — другой обработчик начисляет прямо сейчас
 */
export interface ClaimResult {
  go: boolean
  done: boolean
  owner?: string
  /** Забрали у упавшего обработчика: начисления повторяются, но не удваиваются */
  takeover?: boolean
}

export class PayClaims {
  private readonly storage: StorageLike
  private readonly now: () => number
  /** Запросы к столбам — строго по очереди, даже если хранилище отвечает не сразу */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(storage: StorageLike, now: () => number = Date.now) {
    this.storage = storage
    this.now = now
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => undefined)
    return run
  }

  // A checkout key is bound to the exact cart. Never issue another invoice on an ambiguous retry.
  checkout(key:string,cart:string,result?:{paymentId:string;url:string}){
    return this.serial(async()=>{
      const k='checkout:'+key
      const old=await this.storage.get<{cart:string;result?:{paymentId:string;url:string}}>(k)
      if(old){
        if(old.cart!==cart)return {conflict:true}
        if(result&&!old.result)await this.storage.put(k,{cart,result})
        return {result:old.result??result}
      }
      if(result)return {conflict:true}
      await this.storage.put(k,{cart})
      return {first:true}
    })
  }

  private key(kind: unknown, orderId: unknown): string {
    if (!KINDS.includes(kind as ClaimKind)) throw new Error('Неизвестный вид столба оплаты')
    if (typeof orderId !== 'string' || !ORDER_RE.test(orderId)) throw new Error('Неверный номер счёта')
    return `paid:${kind}:${orderId}`
  }

  async claim(kind: unknown, orderId: unknown): Promise<ClaimResult> {
    const key = this.key(kind, orderId)
    return this.serial(async () => {
      const now = this.now()
      const had = await this.storage.get<Claim>(key)
      if (had?.state === 'done') return { go: false, done: true }
      if (had && now - had.at < CLAIM_STALE_MS) return { go: false, done: false }
      const owner = crypto.randomUUID()
      await this.storage.put(key, { state: 'applying', at: now, owner } satisfies Claim)
      return { go: true, done: false, owner, ...(had && { takeover: true }) }
    })
  }

  /** Начислено: столб закрыт насовсем. Чужой знак (счёт уже забрали) — ничего не меняем */
  async done(kind: unknown, orderId: unknown, owner: unknown): Promise<{ ok: boolean }> {
    const key = this.key(kind, orderId)
    return this.serial(async () => {
      const had = await this.storage.get<Claim>(key)
      if (!had || had.owner !== owner) return { ok: false }
      if (had.state !== 'done') await this.storage.put(key, { ...had, state: 'done', at: this.now() } satisfies Claim)
      return { ok: true }
    })
  }

  /**
   * Действие с отметкой «уже сделано» (статистика продаж и её снятие при возврате):
   * fn выполняется один раз на ключ. Отметка — после fn, чтобы сбой не потерял начисление
   */
  once(key: string, fn: () => Promise<void>): Promise<boolean> {
    const mark = `once:${key}`
    return this.serial(async () => {
      if (await this.storage.get(mark)) return false
      await fn()
      await this.storage.put(mark, 1)
      return true
    })
  }
}
