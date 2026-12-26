/**
 * Личные заказы 3D-косметики (ROADMAP 42, ручной пилот). Живут в хабе, не в KV: записей мало,
 * а у KV на бесплатном тарифе суточный лимит.
 *
 * Шаги: new (заявка) → priced (названа цена) → agreed (игрок согласен, ждём оплату) → work (оплачено)
 * → review (проверка черновика) → done (выдано); из любого, кроме done, — cancelled.
 * Оплата — вручную через администратора: он только отмечает, что деньги пришли.
 */
import { changeWallet } from './wallet.ts'
import type { StorageLike } from './hub.ts'

/** Версия условий, которые игрок принимает, отправляя заявку (текст — в лаунчере, src/lib/orders.ts) */
export const TERMS_VERSION = 1
/** Срок работы с момента оплаты */
export const DEADLINE_DAYS = 14
/** Вторая и следующие правки, ₽ */
export const EDIT_PRICE = 200
/** Доля модельера с оплаченной суммы, % */
export const MODELER_PERCENT = 20
const MAX_PER_DAY = 3
const MAX_ORDERS = 500
const DAY = 24 * 60 * 60 * 1000

export const ORDER_TYPES = ['hat', 'face', 'back', 'tail', 'float', 'set'] as const
export type OrderType = (typeof ORDER_TYPES)[number]
export type OrderStatus = 'new' | 'priced' | 'agreed' | 'work' | 'review' | 'done' | 'cancelled'

export interface Order {
  coinPayments?:{id:string;sum:number}[]
  id: string
  userId: string
  /** Ник на момент заявки; актуальный подставляет хаб */
  nick: string
  type: OrderType
  desc: string
  links: string[]
  exclusive: boolean
  status: OrderStatus
  terms: number
  created: number
  updated: number
  /** ₽; 0 — ещё не названа */
  price: number
  /** ₽ получено от игрока */
  paid: number
  paidAt?: number
  deadline?: number
  edits: number
  /** Что администратор пишет игроку */
  note?: string
  /** id выданного предмета */
  item?: string
  /** Сколько вернуть игроку после отмены, ₽; refunded — вернули */
  refund?: number
  refunded?: boolean
}

export class OrderError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

const INDEX = 'orders:index'
const key = (id: string) => `order:${id}`
const open = (o: Order) => o.status !== 'done' && o.status !== 'cancelled'
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Игрок сам отменяет: до оплаты; после оплаты — пока нет черновика или если мы не уложились в срок */
export function playerMayCancel(o: Order, now: number) {
  if (!open(o)) return false
  if (o.status === 'new' || o.status === 'priced' || o.status === 'agreed') return true
  return (o.status === 'work' && o.edits === 0) || (o.deadline !== undefined && now > o.deadline)
}

export class Orders {
  storage: StorageLike
  now: () => number
  constructor(storage: StorageLike, now: () => number) {
    this.storage = storage
    this.now = now
  }

  private async ids(): Promise<string[]> {
    return (await this.storage.get<string[]>(INDEX)) ?? []
  }

  /** Новые первыми */
  async list(): Promise<Order[]> {
    const all = await Promise.all((await this.ids()).map((id) => this.storage.get<Order>(key(id))))
    return all.filter((o): o is Order => !!o)
  }

  async get(id: unknown): Promise<Order> {
    const o = typeof id === 'string' ? await this.storage.get<Order>(key(id)) : undefined
    if (!o) throw new OrderError('Такого заказа нет', 404)
    return o
  }

  async pay(userId:string,id:unknown,price:unknown){
    const db=this.storage as StorageLike&{transaction?<T>(fn:(tx:StorageLike)=>Promise<T>):Promise<T>}
    const run=async(tx:StorageLike)=>{
      const orders=new Orders(tx,this.now)
      const o=await orders.own(userId,id)
      if(!['priced','agreed','work','review'].includes(o.status)||o.price!==price||o.price<=o.paid)throw new OrderError('Обновите заказ перед оплатой')
      if(o.paid&&!o.coinPayments)throw new OrderError('Старый заказ — обратитесь в поддержку')
      const sum=o.price-o.paid
      const payment='model-'+o.id+'-'+o.price
      const result=await changeWallet(tx,{uid:userId,id:payment,action:'spend',item:'Заказ модели',sum})
      if(result.error)throw new OrderError(result.error)
      if(o.status==='priced'||o.status==='agreed'){
        o.status='work'
        o.paidAt=this.now()
        o.deadline=o.paidAt+DEADLINE_DAYS*DAY
      }
      o.paid=o.price
      o.coinPayments=[...(o.coinPayments??[]),{id:payment,sum}]
      return orders.save(o)
    }
    return db.transaction?db.transaction(run):run(db)
  }

  private async save(o: Order) {
    if(o.status==='cancelled'&&o.coinPayments&&!o.refunded){
      for(const row of o.coinPayments){
        const result=await changeWallet(this.storage,{uid:o.userId,action:'reverse',id:row.id,item:'Заказ модели',sum:row.sum})
        if(result.error)throw new OrderError(result.error)
      }
      o.refunded=true
    }
    o.updated = this.now()
    await this.storage.put(key(o.id), o)
    return o
  }

  async mine(userId: string) {
    return (await this.list()).filter((o) => o.userId === userId).map((o) => ({ ...o, mayCancel: playerMayCancel(o, this.now()) }))
  }

  async create(user: { id: string; nick: string }, body: Record<string, unknown>) {
    // Отправляя заявку, игрок принимает условия — лаунчер присылает номер показанной версии
    if (body.terms !== TERMS_VERSION) throw new OrderError('Условия заказа изменились — обновите лаунчер')
    const type = ORDER_TYPES.find((t) => t === body.type)
    if (!type) throw new OrderError('Выберите, что заказываете')
    const desc = text(body.desc, 1500)
    if (desc.length < 10) throw new OrderError('Опишите, что нужно сделать (хотя бы пару фраз)')
    const links = (Array.isArray(body.links) ? body.links : []).map((l) => text(l, 300)).filter(Boolean)
    if (links.length > 5) throw new OrderError('Не больше пяти ссылок')
    if (!links.every((l) => /^https?:\/\/\S+$/i.test(l))) throw new OrderError('Ссылки должны начинаться с http:// или https://')
    const all = await this.list()
    const own = all.filter((o) => o.userId === user.id)
    if (own.some(open)) throw new OrderError('У вас уже есть открытый заказ')
    if (own.filter((o) => this.now() - o.created < DAY).length >= MAX_PER_DAY) throw new OrderError('Слишком много заявок за сутки — попробуйте завтра', 429)
    const ids = await this.ids()
    if (ids.length >= MAX_ORDERS) throw new OrderError('Приём заказов временно закрыт')
    const at = this.now()
    const o: Order = {
      id: `o${at.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      userId: user.id,
      nick: user.nick,
      type,
      desc,
      links,
      exclusive: body.exclusive === true,
      status: 'new',
      terms: TERMS_VERSION,
      created: at,
      updated: at,
      price: 0,
      paid: 0,
      edits: 0,
    }
    await this.storage.put(key(o.id), o)
    await this.storage.put(INDEX, [o.id, ...ids])
    return o
  }

  private async own(userId: string, id: unknown) {
    const o = await this.get(id)
    if (o.userId !== userId) throw new OrderError('Такого заказа нет', 404)
    return o
  }

  /** Игрок согласен с ценой */
  async accept(userId: string, id: unknown, price: unknown) {
    const o = await this.own(userId, id)
    if (o.status !== 'priced') throw new OrderError('Сейчас подтверждать нечего')
    // Цену поправили, пока игрок смотрел на старую
    if (price !== o.price) throw new OrderError('Цена изменилась — посмотрите ещё раз')
    o.status = 'agreed'
    return this.save(o)
  }

  async cancel(userId: string, id: unknown):Promise<Order> {
    const db=this.storage as StorageLike&{transaction?<T>(fn:(tx:StorageLike)=>Promise<T>):Promise<T>}
    if(db.transaction)return db.transaction<Order>(tx=>new Orders(tx,this.now).cancel(userId,id))
    const o = await this.own(userId, id)
    if (!playerMayCancel(o, this.now())) throw new OrderError('Этот заказ уже не отменить: черновик готов')
    o.status = 'cancelled'
    if (o.paid > 0) o.refund = o.paid
    return this.save(o)
  }

  /**
   * Действия администратора: price {price} | paid | review | revise {ours?} | note {note} |
   * cancel | refunded
   */
  async staff(id: unknown, action: unknown, body: Record<string, unknown>):Promise<Order> {
    const db=this.storage as StorageLike&{transaction?<T>(fn:(tx:StorageLike)=>Promise<T>):Promise<T>}
    if(action==='cancel'&&db.transaction)return db.transaction<Order>(tx=>new Orders(tx,this.now).staff(id,action,body))
    const o = await this.get(id)
    const need = (ok: boolean) => {
      if (!ok) throw new OrderError('На этом шаге так нельзя — обновите список')
    }
    if (body.note !== undefined) o.note = text(body.note, 500)
    switch (action) {
      case 'note':
        break
      case 'price': {
        need(o.status === 'new' || o.status === 'priced' || o.status === 'agreed')
        const price = Number(body.price)
        if (!Number.isInteger(price) || price < 1 || price > 10000) throw new OrderError('Цена — целое число от 1 до 10000 ₽')
        o.price = price
        o.status = 'priced'
        break
      }
      case 'paid':
        // Первая оплата или доплата за правку
        need(o.status === 'agreed' || ((o.status === 'work' || o.status === 'review') && o.paid < o.price))
        if (o.status === 'agreed') {
          o.status = 'work'
          o.paidAt = this.now()
          o.deadline = o.paidAt + DEADLINE_DAYS * DAY
        }
        o.paid = o.price
        break
      case 'review':
        need(o.status === 'work')
        o.status = 'review'
        break
      case 'revise':
        need(o.status === 'review')
        o.status = 'work'
        // ours — черновик не прошёл нашу проверку: правка игрока не тратится
        if (body.ours !== true) {
          o.edits++
          if (o.edits > 1) o.price += EDIT_PRICE
        }
        break
      case 'cancel':
        need(open(o))
        o.status = 'cancelled'
        if (o.paid > 0) o.refund = o.paid
        break
      case 'refunded':
        need(o.status === 'cancelled' && !!o.refund && !o.refunded)
        o.refunded = true
        break
      default:
        throw new OrderError('Нет такого действия')
    }
    return this.save(o)
  }

  /** Можно ли выдавать: оплачено полностью и работа идёт */
  async deliverable(id: unknown) {
    const o = await this.get(id)
    if (o.status !== 'work' && o.status !== 'review') throw new OrderError('Выдать можно только оплаченный заказ в работе')
    if (o.paid < o.price) throw new OrderError('Сначала отметьте доплату')
    return o
  }

  async done(id: unknown, item: string) {
    const o = await this.deliverable(id)
    o.status = 'done'
    o.item = item
    return this.save(o)
  }
}
