/**
 * 3D-модельеры: процент с продаж их предметов и выплаты (как у дизайнеров тем, ROADMAP 36).
 * Процент задаёт владелец (по умолчанию 0 — ничего не начисляется). Начисление — при оплате счёта
 * (воркер считает долю каждого предмета в сумме счёта), возврат денег снимает начисление.
 * Деньги платят вручную, в «Выплатах» только отмечают. Суммы — в копейках.
 */
import type { StorageLike } from './hub.ts'

export interface Maker {
  nick: string
  percent: number
  /** копейки */
  earned: number
  paid: number
  sales: number
  payouts: { sum: number; note: string; by: string; at: number }[]
}

/** Доля модельера в оплаченном счёте: рубли, приходящиеся на его предмет */
export interface MakerShare {
  nick: string
  item: string
  rub: number
}

export class MakerError extends Error {
  status = 400
}

const trim = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '')
const KEY = 'makers:list'

export class Makers {
  storage: StorageLike
  now: () => number
  constructor(storage: StorageLike, now: () => number) {
    this.storage = storage
    this.now = now
  }

  async list(): Promise<Maker[]> {
    return (await this.storage.get<Maker[]>(KEY)) ?? []
  }

  private async one(nick: string): Promise<{ list: Maker[]; m: Maker }> {
    const list = await this.list()
    const n = nick.toLowerCase()
    let m = list.find((x) => x.nick === n)
    if (!m) {
      m = { nick: n, percent: 0, earned: 0, paid: 0, sales: 0, payouts: [] }
      list.push(m)
    }
    return { list, m }
  }

  async setPercent(nick: string, percent: unknown) {
    const p = Number(percent)
    if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) throw new MakerError('Ник: 3–16 латинских букв, цифр или _')
    if (!(p >= 0 && p <= 90)) throw new MakerError('Процент: от 0 до 90')
    const { list, m } = await this.one(nick)
    m.percent = Math.round(p * 10) / 10
    await this.storage.put(KEY, list)
    return m
  }

  /** Оплачен счёт: начислить модельерам их процент (один раз на счёт) */
  async sale(orderId: string, shares: MakerShare[]) {
    if (!orderId || !shares.length) return
    if (await this.storage.get(`makers:paid:${orderId}`)) return
    const list = await this.list()
    const done: { nick: string; earn: number }[] = []
    for (const s of shares) {
      const m = list.find((x) => x.nick === s.nick.toLowerCase())
      if (!m || !(m.percent > 0) || !(s.rub > 0)) continue
      const earn = Math.floor(s.rub * m.percent) // рубли × % = копейки
      if (earn <= 0) continue
      m.earned += earn
      m.sales++
      done.push({ nick: m.nick, earn })
    }
    if (!done.length) return
    await this.storage.put(KEY, list)
    await this.storage.put(`makers:paid:${orderId}`, done)
  }

  /** Личный заказ выдан: модельеру фиксированная доля (orders.ts), личный процент не нужен */
  async order(orderId: string, nick: string, rub: number, percent: number) {
    if (!orderId || !nick || !(rub > 0)) return
    if (await this.storage.get(`makers:paid:${orderId}`)) return
    const { list, m } = await this.one(nick)
    const earn = Math.floor(rub * percent)
    m.earned += earn
    m.sales++
    await this.storage.put(KEY, list)
    await this.storage.put(`makers:paid:${orderId}`, [{ nick: m.nick, earn }])
  }

  /** Деньги за счёт вернули — снять начисления */
  async refund(orderId: string) {
    const paid = await this.storage.get<{ nick: string; earn: number }[] | string>(`makers:paid:${orderId}`)
    if (!Array.isArray(paid)) return
    await this.storage.put(`makers:paid:${orderId}`, 'refunded')
    const list = await this.list()
    for (const p of paid) {
      const m = list.find((x) => x.nick === p.nick)
      if (!m) continue
      m.earned -= p.earn
      m.sales = Math.max(0, m.sales - 1)
    }
    await this.storage.put(KEY, list)
  }

  async payout(nick: string, sumRub: unknown, note: unknown, by: string) {
    const sum = Math.round(Number(sumRub) * 100)
    if (!(sum > 0)) throw new MakerError('Сумма выплаты — больше нуля')
    const { list, m } = await this.one(nick)
    if (sum > m.earned - m.paid) throw new MakerError('Это больше, чем начислено')
    m.paid += sum
    m.payouts = [{ sum, note: trim(note, 200), by, at: this.now() }, ...m.payouts].slice(0, 50)
    await this.storage.put(KEY, list)
    return m
  }
}

/**
 * Доли модельеров в счёте: сумма делится между предметами пропорционально их цене.
 * authors — id предмета → ник автора (опубликованные модели), prices — id → цена в рублях.
 */
export function makerShares(items: string[], sumRub: number, authors: Record<string, string>, prices: Record<string, number>): MakerShare[] {
  const weights = items.map((id) => Math.max(0, prices[id] ?? 0))
  const total = weights.reduce((a, b) => a + b, 0)
  if (!(total > 0) || !(sumRub > 0)) return []
  const out: MakerShare[] = []
  items.forEach((id, i) => {
    const nick = authors[id]
    if (nick && weights[i] > 0) out.push({ nick, item: id, rub: (sumRub * weights[i]) / total })
  })
  return out
}
