/**
 * «Деньги» (ROADMAP 35): журнал оплаченных счетов для бухгалтера.
 *
 * Счета живут в KV (pay:<orderId>), но перебирать KV на каждый запрос дорого, поэтому хаб держит
 * свою копию — строку журнала на каждый оплаченный счёт (shop.ts присылает её при оплате и при
 * каждом шаге возврата). Старые счета подтягиваются кнопкой «Подтянуть старые платежи» (money/import).
 *
 * Владелец — самозанятый: выгрузка CSV — под чеки «Мой налог». Продажи — отдельный файл (дата оплаты,
 * сумма, товар), возвраты — отдельный (по ним аннулируют чек).
 */
import { CATALOG } from './cosmetics.ts'

export interface LedgerRow {
  id: string
  /** Когда оплачен (ISO) */
  at: string
  nick: string
  /** Подарок: кому */
  to?: string
  item: string
  items: string[]
  sum: number
  status: 'succeeded' | 'refunding' | 'refunded'
  invoice?: string
  refund?: { reason: string; by: string; at: string; done?: string; how?: 'lava' | 'manual'; doneBy?: string }
}

/** Строка журнала из счёта магазина; null — счёт не оплачен (в журнал не идёт) */
export function ledgerRow(id: string, p: Record<string, unknown>): LedgerRow | null {
  const status = p.status
  if (status !== 'succeeded' && status !== 'refunding' && status !== 'refunded') return null
  const item = String(p.item ?? '')
  const row: LedgerRow = {
    id,
    at: String(p.paid ?? p.created ?? new Date(0).toISOString()),
    nick: String(p.fromName ?? p.nick ?? ''),
    item,
    items: Array.isArray(p.items) ? p.items.map(String) : [item],
    sum: Number(p.sum) || 0,
    status,
  }
  if (typeof p.toName === 'string' || typeof p.to === 'string') row.to = String(p.toName ?? p.to)
  if (typeof p.invoice === 'string') row.invoice = p.invoice
  if (p.refund && typeof p.refund === 'object') row.refund = p.refund as LedgerRow['refund']
  return row
}

/** Московская дата YYYY-MM-DD */
const MSK = 3 * 3_600_000
export const mskDay = (iso: string | number) => new Date(new Date(iso).getTime() + MSK).toISOString().slice(0, 10)

/** Название товара для чека */
export function itemTitle(row: Pick<LedgerRow, 'item' | 'items'>): string {
  const name = (id: string) => CATALOG.find((c) => c.id === id)?.name ?? id
  if (row.item.startsWith('bundle_')) return `Набор косметики Hytpotchi: ${row.items.map(name).join(', ')}`.slice(0, 200)
  return `Косметика Hytpotchi «${name(row.item)}»`
}

export interface MoneyFilter {
  from?: string
  to?: string
  /** all — все; paid — без возвратов; refunds — только возвраты (идёт или сделан) */
  status?: 'all' | 'paid' | 'refunds'
  /** all, gift — подарки, self — себе */
  gift?: 'all' | 'gift' | 'self'
  /** Часть ника или названия / id предмета */
  q?: string
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

export function cleanFilter(body: Record<string, unknown>): MoneyFilter {
  const f: MoneyFilter = {}
  if (typeof body.from === 'string' && DAY_RE.test(body.from)) f.from = body.from
  if (typeof body.to === 'string' && DAY_RE.test(body.to)) f.to = body.to
  if (body.status === 'paid' || body.status === 'refunds') f.status = body.status
  if (body.gift === 'gift' || body.gift === 'self') f.gift = body.gift
  if (typeof body.q === 'string' && body.q.trim()) f.q = body.q.trim().toLowerCase().slice(0, 40)
  return f
}

export function filterRows(rows: LedgerRow[], f: MoneyFilter): LedgerRow[] {
  return rows.filter((r) => {
    const day = mskDay(r.at)
    if (f.from && day < f.from) return false
    if (f.to && day > f.to) return false
    if (f.status === 'paid' && r.status !== 'succeeded') return false
    if (f.status === 'refunds' && r.status === 'succeeded') return false
    if (f.gift === 'gift' && !r.to) return false
    if (f.gift === 'self' && r.to) return false
    if (f.q) {
      const hay = `${r.nick} ${r.to ?? ''} ${r.item} ${r.items.join(' ')} ${itemTitle(r)} ${r.id}`.toLowerCase()
      if (!hay.includes(f.q)) return false
    }
    return true
  })
}

export interface Period {
  /** Оплачено за период (по дню оплаты), рублей */
  paid: number
  count: number
  /** Возвращено за период (по дню возврата) */
  refunded: number
  refunds: number
  /** paid − refunded */
  net: number
}

/** Итоги за сегодня, месяц и год (по Москве) и за выбранный фильтр */
export function totals(all: LedgerRow[], shown: LedgerRow[], now = Date.now()) {
  const today = mskDay(now)
  const period = (prefix: string): Period => {
    const p: Period = { paid: 0, count: 0, refunded: 0, refunds: 0, net: 0 }
    for (const r of all) {
      if (mskDay(r.at).startsWith(prefix)) {
        p.paid += r.sum
        p.count++
      }
      if (r.status === 'refunded' && r.refund?.done && mskDay(r.refund.done).startsWith(prefix)) {
        p.refunded += r.sum
        p.refunds++
      }
    }
    p.net = p.paid - p.refunded
    return p
  }
  const filtered = {
    paid: shown.reduce((s, r) => s + r.sum, 0),
    count: shown.length,
    refunded: shown.filter((r) => r.status === 'refunded').reduce((s, r) => s + r.sum, 0),
    pending: shown.filter((r) => r.status === 'refunding').length,
  }
  return { day: period(today), month: period(today.slice(0, 7)), year: period(today.slice(0, 4)), filtered }
}

const cell = (v: string | number) => {
  const s = String(v)
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const msk = (iso: string) => new Date(new Date(iso).getTime() + MSK).toISOString().slice(0, 16).replace('T', ' ')

/**
 * CSV для «Мой налог». sales — каждый оплаченный счёт (и тот, что потом вернули: чек был выдан в день
 * оплаты); refunds — только сделанные возвраты, с датой возврата. Разделитель «;» и BOM — чтобы Excel
 * открыл кириллицу и колонки без настроек.
 */
export function toCsv(rows: LedgerRow[], kind: 'sales' | 'refunds'): string {
  const head =
    kind === 'sales'
      ? ['Дата оплаты (МСК)', 'Товар', 'Сумма, ₽', 'Покупатель', 'Получатель подарка', 'Статус', 'Номер счёта', 'Счёт LAVA']
      : ['Дата возврата (МСК)', 'Дата оплаты (МСК)', 'Товар', 'Сумма, ₽', 'Покупатель', 'Причина', 'Номер счёта', 'Счёт LAVA']
  const STATUS = { succeeded: 'оплачен', refunding: 'идёт возврат', refunded: 'возвращён' }
  const list =
    kind === 'sales'
      ? [...rows].sort((a, b) => a.at.localeCompare(b.at))
      : rows.filter((r) => r.status === 'refunded' && r.refund?.done).sort((a, b) => a.refund!.done!.localeCompare(b.refund!.done!))
  const lines = list.map((r) =>
    kind === 'sales'
      ? [msk(r.at), itemTitle(r), r.sum, r.nick, r.to ?? '', STATUS[r.status], r.id, r.invoice ?? '']
      : [msk(r.refund!.done!), msk(r.at), itemTitle(r), r.sum, r.nick, r.refund!.reason, r.id, r.invoice ?? ''],
  )
  return '﻿' + [head, ...lines].map((l) => l.map(cell).join(';')).join('\r\n') + '\r\n'
}
