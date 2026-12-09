/**
 * Список подписчиков Plus в хабе (аудит 1.2). Раньше — один ключ KV plus:index со всеми никами: его
 * переписывали целиком на каждой покупке (две покупки одновременно — один ник терялся; KV принимает
 * не больше одной записи в секунду на ключ), а ежечасный крон читал запись каждого подписчика.
 *
 * Теперь у каждого ника своя запись в хранилище хаба: plusidx:<ник> → { until, paidUntil } — её обновляет
 * plus.ts при каждом сохранении подписки. Крон спрашивает хаб, кому пора: подписка кончается в ближайшие
 * 3 дня (напоминание) и раз в сутки — кто был оплаченным подписчиком за последние 40 дней (предметы месяцев).
 * Старый plus:index переносится один раз (plus.ts, ensureIndex); отметка — plusidx-migrated.
 */
import type { StorageLike } from './hub.ts'

const PREFIX = 'plusidx:'
const MIGRATED = 'plusidx-migrated'
const DAY = 86_400_000
/** Напоминание «Plus заканчивается» — за 3 дня */
export const REMIND_WITHIN = 3 * DAY
/** Предметы месяцев — тем, кто был оплаченным подписчиком за последние 40 дней */
export const MONTH_ITEMS_WITHIN = 40 * DAY
const NICK_RE = /^[A-Za-z0-9_]{1,32}$/

export interface PlusIndexEntry {
  nick: string
  until: number
  paidUntil: number
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export class PlusIndex {
  private readonly storage: StorageLike

  constructor(storage: StorageLike) {
    this.storage = storage
  }

  private nick(v: unknown): string {
    if (typeof v !== 'string' || !NICK_RE.test(v)) throw new Error('Неверный ник подписчика')
    return v.toLowerCase()
  }

  async set(nick: unknown, until: unknown, paidUntil: unknown) {
    await this.storage.put(PREFIX + this.nick(nick), { until: num(until), paidUntil: num(paidUntil) })
    return { ok: true }
  }

  async all(): Promise<{ entries: PlusIndexEntry[]; migrated: boolean }> {
    if (!this.storage.list) throw new Error('У хранилища хаба нет списка ключей')
    const map = await this.storage.list({ prefix: PREFIX })
    const entries: PlusIndexEntry[] = []
    for (const [k, v] of map) {
      const e = (v ?? {}) as { until?: unknown; paidUntil?: unknown }
      entries.push({ nick: k.slice(PREFIX.length), until: num(e.until), paidUntil: num(e.paidUntil) })
    }
    return { entries, migrated: !!(await this.storage.get(MIGRATED)) }
  }

  /** Кому пора: подписка кончается в ближайшие 3 дня; daily — ещё оплаченные за последние 40 дней */
  async due(now: unknown, daily: unknown): Promise<{ nicks: string[]; migrated: boolean }> {
    const t = num(now)
    const { entries, migrated } = await this.all()
    const nicks = entries
      .filter((e) => (e.until > t && e.until - t <= REMIND_WITHIN) || (daily === true && e.paidUntil > t - MONTH_ITEMS_WITHIN))
      .map((e) => e.nick)
    return { nicks, migrated }
  }

  /** Перенос старого plus:index: уже записанные ники не трогаем — у них данные свежее */
  async import(list: unknown) {
    let added = 0
    for (const x of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
      let nick: string
      try {
        nick = this.nick(x?.nick)
      } catch {
        continue
      }
      if (await this.storage.get(PREFIX + nick)) continue
      await this.storage.put(PREFIX + nick, { until: num(x.until), paidUntil: num(x.paidUntil) })
      added++
    }
    await this.storage.put(MIGRATED, Date.now())
    return { added }
  }
}
