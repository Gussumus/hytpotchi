/**
 * Данные админки в хранилище хаба (Durable Object): админы, объявление для всех лаунчеров,
 * отчёты о вылетах и дневные счётчики для статистики (продажи, вылеты, вход в миры друзей).
 *
 * Ключи:
 *   admins            — ники админов, которых добавили из лаунчера (владельцы — ADMIN_NICKS)
 *   announce          — {text, by, at} | undefined
 *   crash:<id>        — отчёт о вылете; crash:index — id последних отчётов, новые в начале
 *   ds:<ГГГГ-ММ-ДД>   — счётчики за день по Москве
 */
import type { StorageLike } from './hub.ts'
import type { LedgerRow } from './money.ts'
import { EMPTY_SALES, HOLIDAYS, MAX_CUSTOM_SALES, MAX_SETS, type SalesConfig } from './sales.ts'
import { EMPTY_HOLIDAY, type HolidayConfig } from './holiday.ts'

export const MAX_ADMINS = 20
export const MAX_ANNOUNCE = 300
/** Сколько отчётов о вылетах хранить */
export const MAX_CRASHES = 300
/** Хвост лога в отчёте, символов */
export const MAX_CRASH_LOG = 60_000
/** Отчётов с одного адреса в час */
export const CRASH_PER_HOUR = 10

/** Списки ролей в хабе: админы, «Поддержка» (только обращения и карточка игрока), 3D-модельеры */
/** Роли команды; smm — SMM-специалисты, promoters — блогеры (ROADMAP 31) */
export type StaffList =
  | 'admins'
  | 'support'
  | 'modelers'
  | 'smm'
  | 'promoters'
  | 'moderators'
  | 'serveradmins'
  | 'accountants'
  | 'designers'
  | 'organizers'
  | 'partners'
export const STAFF_LISTS: StaffList[] = [
  'admins', 'support', 'modelers', 'smm', 'promoters', 'moderators', 'serveradmins', 'accountants', 'designers', 'organizers', 'partners',
]
/** Кто и когда выдал роль (ROADMAP 32) */
export type StaffMeta = Partial<Record<StaffList, Record<string, { by: string; at: number }>>>

export type JoinPath ='direct' | 'punch' | 'relay' | 'cloudflare' | 'failed'
export const JOIN_PATHS: JoinPath[] = ['direct', 'punch', 'relay', 'cloudflare', 'failed']

export interface DayStats {
  /** refunded — возвращено в этот день, рублей (ROADMAP 35): в итогах вычитается из sum */
  sales: { count: number; sum: number; items: Record<string, number>; refunded?: number }
  crashes: { count: number; causes: Record<string, number> }
  joins: Record<JoinPath, number>
  registrations: number
}

export interface CrashReport {
  id: string
  at: number
  nick: string | null
  launcher: string
  instance: string
  game: string
  loader: string
  java: string
  os: string
  /** Причина от анализатора крашей лаунчера */
  cause: string
  exitCode: number | null
  comment: string
  log: string
}

/** Группа одинаковых вылетов (ROADMAP 3) */
export interface CrashGroup {
  /** Причина, как в самом новом отчёте группы */
  cause: string
  /** Сколько отчётов */
  count: number
  /** Сколько разных игроков (по нику); отчёты без аккаунта — отдельно в anon */
  players: number
  anon: number
  first: number
  last: number
  /** Версии игры и загрузчики — чаще всего встречающиеся первыми */
  games: string[]
  /** Последние отчёты группы, без логов */
  items: Omit<CrashReport, 'log'>[]
}

/** Отчётов группы, которые отдаём списком (остальные — только в счётчике) */
export const GROUP_ITEMS = 10

/** Ключ группы: регистр, лишние пробелы и числа (размер памяти, номер строки) не важны */
export const crashKey = (cause: string) =>
  cause.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim() || 'неизвестная причина'

/** Свести отчёты (новые первыми) в группы по причине: сначала самые частые, при равенстве — свежие */
export function groupCrashes(rows: Omit<CrashReport, 'log'>[]): CrashGroup[] {
  const groups = new Map<string, CrashGroup & { nicks: Set<string>; gameN: Map<string, number> }>()
  for (const r of rows) {
    const key = crashKey(r.cause)
    let g = groups.get(key)
    if (!g) {
      g = { cause: r.cause, count: 0, players: 0, anon: 0, first: r.at, last: r.at, games: [], items: [], nicks: new Set(), gameN: new Map() }
      groups.set(key, g)
    }
    g.count++
    if (r.nick) g.nicks.add(r.nick.toLowerCase())
    else g.anon++
    if (r.at > g.last) {
      g.last = r.at
      g.cause = r.cause
    }
    if (r.at < g.first) g.first = r.at
    const game = [r.game, r.loader].filter(Boolean).join(' ')
    if (game) g.gameN.set(game, (g.gameN.get(game) ?? 0) + 1)
    if (g.items.length < GROUP_ITEMS) g.items.push(r)
  }
  return [...groups.values()]
    .map(({ nicks, gameN, ...g }) => ({
      ...g,
      players: nicks.size,
      games: [...gameN].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k),
    }))
    .sort((a, b) => b.count - a.count || b.last - a.last)
}

/** Сообщений в переписке, переписок всего, сообщений игрока в час, длина сообщения */
export const MAX_THREAD = 100
export const MAX_THREADS = 500
export const SUPPORT_PER_HOUR = 20
export const MAX_MESSAGE = 2000

export interface SupportMessage {
  from: 'player' | 'admin'
  by: string
  text: string
  at: number
  /** Приложенный отчёт о вылете */
  crashId: string | null
}

export interface SupportThread {
  userId: string
  nick: string
  messages: SupportMessage[]
  updated: number
  unreadAdmin: number
  unreadPlayer: number
  /** escalated — «Поддержка» передала админу; нет — открыто */
  status?: 'escalated'
  escalatedBy?: string
  /**
   * Обращение решено или закрыто: переписка ушла в архив, у игрока вместо неё — надпись.
   * Новое сообщение игрока начинает новое обращение
   */
  closed?: { status: ClosedStatus; at: number; by: string }
}

/** resolved — решено, closed — закрыто без решения (например, игрок не отвечает) */
export type ClosedStatus = 'resolved' | 'closed'

/** Обращение в архиве: у игрока его больше нет, у поддержки — остаётся */
export interface ArchivedTicket {
  id: string
  userId: string
  nick: string
  status: ClosedStatus
  by: string
  at: number
  messages: SupportMessage[]
}

/** Строка архива в списке (без сообщений) */
export type ArchivedRow = Omit<ArchivedTicket, 'messages'> & { count: number; last: string }

/** Игроку запрещено писать в поддержку. until — до какого времени (null — навсегда) */
export interface SupportBlock {
  by: string
  at: number
  until: number | null
  reason: string
}

export const MAX_ARCHIVE = 1000

/** Сколько записей журнала админов хранить */
export const MAX_JOURNAL = 1000

/**
 * Запись журнала действий админки: кто, что, над кем, было → стало, получилось ли.
 * Пишет сам сервер (admin-routes.ts) — из админки журнал менять нельзя.
 */
export interface JournalEntry {
  at: number
  by: string
  role: string
  /** Действие админки: player/rename, sales/save, cosmetics/grant… */
  op: string
  /** Над кем или чем: ник, id предмета, счёта, акции */
  target: string | null
  /** Что прислали (кратко, без файлов) */
  details: string
  /** Как было до действия (для настроек), кратко */
  before: string | null
  ok: boolean
  /** Текст ошибки, если не получилось */
  error: string | null
  /** launcher | telegram */
  source: string
}

export interface Announcement {
  text: string
  by: string
  at: number
}

const MSK = 3 * 3600_000

export function dayKey(ts: number): string {
  return new Date(ts + MSK).toISOString().slice(0, 10)
}

function emptyDay(): DayStats {
  return {
    sales: { count: 0, sum: 0, items: {} },
    crashes: { count: 0, causes: {} },
    joins: { direct: 0, punch: 0, relay: 0, cloudflare: 0, failed: 0 },
    registrations: 0,
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')

export function cleanNickList(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const n of list) {
    if (typeof n !== 'string') continue
    const nick = n.trim().toLowerCase()
    if (/^[a-z0-9_]{3,16}$/.test(nick) && !out.includes(nick)) out.push(nick)
  }
  return out.slice(0, MAX_ADMINS)
}

export class AdminStore {
  private storage: StorageLike
  private now: () => number
  /** Сколько отчётов прислал адрес за текущий час — только в памяти */
  private crashRate = new Map<string, { hour: number; n: number }>()
  /** Сколько сообщений в поддержку написал игрок за текущий час */
  private supportRate = new Map<string, { hour: number; n: number }>()

  constructor(storage: StorageLike, now: () => number = Date.now) {
    this.storage = storage
    this.now = now
  }

  // ---------- Админы ----------

  async admins(): Promise<string[]> {
    return (await this.storage.get<string[]>('admins')) ?? []
  }

  async setAdmins(list: string[]): Promise<string[]> {
    const clean = cleanNickList(list)
    await this.storage.put('admins', clean)
    return clean
  }

  /** Список ников с ролью: админы, «Поддержка», 3D-модельеры, SMM или блогеры */
  async roleList(role: StaffList): Promise<string[]> {
    if (role === 'admins') return this.admins()
    return (await this.storage.get<string[]>(`role:${role}`)) ?? []
  }

  /** by — кто меняет: у новых ников в списке запоминаем, кто и когда выдал роль */
  async setRoleList(role: StaffList, list: string[], by = ''): Promise<string[]> {
    const before = await this.roleList(role)
    let clean: string[]
    if (role === 'admins') {
      clean = await this.setAdmins(list)
    } else {
      clean = cleanNickList(list)
      await this.storage.put(`role:${role}`, clean)
    }
    const meta = (await this.storage.get<StaffMeta>('role:meta')) ?? {}
    const m = { ...meta[role] }
    for (const n of clean) if (!before.includes(n)) m[n] = { by, at: this.now() }
    for (const n of Object.keys(m)) if (!clean.includes(n)) delete m[n]
    meta[role] = m
    await this.storage.put('role:meta', meta)
    return clean
  }

  /** Все списки ролей разом и кто их выдал */
  async roles(): Promise<Record<StaffList, string[]> & { meta: StaffMeta }> {
    const out = {} as Record<StaffList, string[]>
    for (const r of STAFF_LISTS) out[r] = await this.roleList(r)
    return { ...out, meta: (await this.storage.get<StaffMeta>('role:meta')) ?? {} }
  }

  // ---------- Поддержка: переписка игрока с админами ----------

  async thread(userId: string): Promise<SupportThread | null> {
    return (await this.storage.get<SupportThread>(`sup:${userId}`)) ?? null
  }

  /** Сообщение игрока. null — слишком часто */
  async playerMessage(userId: string, nick: string, text: string, crashId: string | null): Promise<SupportThread | null> {
    const hour = Math.floor(this.now() / 3600_000)
    const rate = this.supportRate.get(userId)
    if (rate && rate.hour === hour && rate.n >= SUPPORT_PER_HOUR) return null
    this.supportRate.set(userId, { hour, n: rate && rate.hour === hour ? rate.n + 1 : 1 })
    if (this.supportRate.size > 10_000) this.supportRate.clear()
    const old = await this.thread(userId)
    // После «решено» / «закрыто» — новое обращение с чистого листа
    const t: SupportThread = old && !old.closed ? old : { userId, nick, messages: [], updated: 0, unreadAdmin: 0, unreadPlayer: 0 }
    t.nick = nick
    t.messages = [...t.messages, { from: 'player' as const, by: nick, text, at: this.now(), crashId }].slice(-MAX_THREAD)
    t.updated = this.now()
    t.unreadAdmin++
    await this.saveThread(t)
    return t
  }

  async adminReply(userId: string, by: string, text: string): Promise<SupportThread | null> {
    const t = await this.thread(userId)
    if (!t || t.closed) return null
    t.messages = [...t.messages, { from: 'admin' as const, by, text, at: this.now(), crashId: null }].slice(-MAX_THREAD)
    t.updated = this.now()
    t.unreadAdmin = 0
    t.unreadPlayer++
    await this.saveThread(t)
    return t
  }

  async markRead(userId: string, side: 'admin' | 'player'): Promise<SupportThread | null> {
    const t = await this.thread(userId)
    if (!t) return null
    if (side === 'admin' ? t.unreadAdmin : t.unreadPlayer) {
      if (side === 'admin') t.unreadAdmin = 0
      else t.unreadPlayer = 0
      await this.storage.put(`sup:${userId}`, t)
    }
    return t
  }

  /** Открытые переписки для поддержки, свежие первыми (без сообщений; решённые и закрытые — в архиве) */
  async threads(): Promise<(Omit<SupportThread, 'messages'> & { last: string; blocked: boolean })[]> {
    const index = (await this.storage.get<string[]>('sup:index')) ?? []
    const out = []
    for (const id of index) {
      const t = await this.thread(id)
      if (t && !t.closed && t.messages.length) {
        const { messages, ...rest } = t
        out.push({ ...rest, last: messages.at(-1)?.text.slice(0, 80) ?? '', blocked: !!(await this.block(id)) })
      }
    }
    return out
  }

  private async saveThread(t: SupportThread) {
    await this.storage.put(`sup:${t.userId}`, t)
    const index = [t.userId, ...((await this.storage.get<string[]>('sup:index')) ?? []).filter((id) => id !== t.userId)]
    for (const old of index.splice(MAX_THREADS)) await this.storage.delete(`sup:${old}`)
    await this.storage.put('sup:index', index)
  }

  /** «Поддержка» передаёт обращение админу (on) или возвращает в открытые */
  async escalate(userId: string, on: boolean, by: string): Promise<SupportThread | null> {
    const t = await this.thread(userId)
    if (!t || t.closed || !t.messages.length) return null
    if (on) {
      t.status = 'escalated'
      t.escalatedBy = by
    } else {
      delete t.status
      delete t.escalatedBy
    }
    await this.storage.put(`sup:${userId}`, t)
    return t
  }

  /**
   * Решено / закрыто: переписка уходит в архив поддержки, у игрока остаётся только надпись.
   * null — открытого обращения нет
   */
  async closeTicket(userId: string, status: ClosedStatus, by: string): Promise<ArchivedRow | null> {
    const t = await this.thread(userId)
    if (!t || t.closed || !t.messages.length) return null
    const at = this.now()
    const ticket: ArchivedTicket = { id: `${userId}:${at.toString(36)}`, userId, nick: t.nick, status, by, at, messages: t.messages }
    await this.storage.put(`supArch:${ticket.id}`, ticket)
    const row: ArchivedRow = { id: ticket.id, userId, nick: t.nick, status, by, at, count: t.messages.length, last: t.messages.at(-1)?.text.slice(0, 80) ?? '' }
    const index = [row, ...((await this.storage.get<ArchivedRow[]>('sup:archive')) ?? [])]
    for (const old of index.splice(MAX_ARCHIVE)) await this.storage.delete(`supArch:${old.id}`)
    await this.storage.put('sup:archive', index)
    await this.storage.put(`sup:${userId}`, { userId, nick: t.nick, messages: [], updated: at, unreadAdmin: 0, unreadPlayer: 0, closed: { status, at, by } })
    return row
  }

  /** Архив обращений, новые первыми; status — только решённые или только закрытые; userId — одного игрока */
  async archive(filter: { status?: ClosedStatus; userId?: string } = {}): Promise<ArchivedRow[]> {
    const index = (await this.storage.get<ArchivedRow[]>('sup:archive')) ?? []
    return index.filter((r) => (!filter.status || r.status === filter.status) && (!filter.userId || r.userId === filter.userId))
  }

  async archived(id: string): Promise<ArchivedTicket | null> {
    return (await this.storage.get<ArchivedTicket>(`supArch:${id}`)) ?? null
  }

  /** Блокировка в поддержке (истёкшая — как нет) */
  async block(userId: string): Promise<SupportBlock | null> {
    const b = await this.storage.get<SupportBlock>(`supBlock:${userId}`)
    if (!b) return null
    if (b.until !== null && b.until <= this.now()) {
      await this.storage.delete(`supBlock:${userId}`)
      return null
    }
    return b
  }

  /** Заблокировать на days дней (null — навсегда) или снять блокировку (block: false) */
  async setBlock(userId: string, block: { days: number | null; reason: string; by: string } | false): Promise<SupportBlock | null> {
    if (!block) {
      await this.storage.delete(`supBlock:${userId}`)
      return null
    }
    const b: SupportBlock = {
      by: block.by,
      at: this.now(),
      until: block.days === null ? null : this.now() + block.days * 86_400_000,
      reason: block.reason.replace(/\s+/g, ' ').trim().slice(0, 200),
    }
    await this.storage.put(`supBlock:${userId}`, b)
    return b
  }

  // ---------- Журнал админов ----------
  // Каждая запись — свой ключ jr:<номер> (один большой список упёрся бы в лимит размера значения),
  // jr:seq — номер последней. Старше MAX_JOURNAL — удаляются.

  async addJournal(entry: JournalEntry): Promise<void> {
    const seq = ((await this.storage.get<number>('jr:seq')) ?? 0) + 1
    await this.storage.put(`jr:${seq}`, entry)
    await this.storage.put('jr:seq', seq)
    if (seq > MAX_JOURNAL) await this.storage.delete(`jr:${seq - MAX_JOURNAL}`)
  }

  /** Записи, новые первыми; before — номер, с которого продолжить (для «Показать ещё») */
  async journal(limit = 100, before?: number): Promise<{ entries: (JournalEntry & { id: number })[]; next: number | null }> {
    const last = (await this.storage.get<number>('jr:seq')) ?? 0
    const from = Math.min(before ?? last + 1, last + 1) - 1
    const stop = Math.max(0, last - MAX_JOURNAL, from - Math.min(Math.max(limit, 1), 200))
    const entries: (JournalEntry & { id: number })[] = []
    for (let i = from; i > stop; i--) {
      const e = await this.storage.get<JournalEntry>(`jr:${i}`)
      if (e) entries.push({ ...e, id: i })
    }
    return { entries, next: stop > Math.max(0, last - MAX_JOURNAL) ? stop + 1 : null }
  }

  // ---------- Акции ----------

  async holidayConfig(): Promise<HolidayConfig> {
    return { ...EMPTY_HOLIDAY, ...(await this.storage.get<HolidayConfig>('holiday')) }
  }

  async setHolidayConfig(config: HolidayConfig): Promise<HolidayConfig> {
    await this.storage.put('holiday', config)
    return config
  }

  async salesConfig(): Promise<SalesConfig> {
    return { ...EMPTY_SALES, ...(await this.storage.get<SalesConfig>('sales')) }
  }

  async setSalesConfig(config: SalesConfig): Promise<SalesConfig> {
    const now = this.now()
    const clean: SalesConfig = {
      // Закончившиеся акции не храним
      custom: config.custom.filter((s) => s.to > now).slice(-MAX_CUSTOM_SALES),
      disabled: [...new Set(config.disabled.filter((id) => HOLIDAYS.some((h) => h.id === id)))],
      windows: config.windows ?? {},
      sets: (config.sets ?? []).slice(-MAX_SETS),
    }
    await this.storage.put('sales', clean)
    return clean
  }

  // Объявления — очередь по расписанию в events.ts (ROADMAP 6)

  // ---------- Счётчики ----------

  private async bumpDay(update: (d: DayStats) => void) {
    const key = `ds:${dayKey(this.now())}`
    const d = { ...emptyDay(), ...(await this.storage.get<DayStats>(key)) }
    update(d)
    await this.storage.put(key, d)
  }

  async sale(items: string[], sum: number) {
    await this.bumpDay((d) => {
      d.sales.count++
      d.sales.sum += sum
      for (const id of items) d.sales.items[id] = (d.sales.items[id] ?? 0) + 1
    })
  }

  /** Возврат денег: вычесть из выручки дня (ROADMAP 35) */
  async refund(sum: number) {
    await this.bumpDay((d) => {
      d.sales.refunded = (d.sales.refunded ?? 0) + sum
    })
  }

  // ---------- «Деньги» (ROADMAP 35) ----------

  async ledgerPut(row: LedgerRow) {
    await this.storage.put(`led:${row.id}`, row)
  }

  /** Все оплаченные счета, новые первыми */
  async ledger(): Promise<LedgerRow[]> {
    const m = (await this.storage.list?.({ prefix: 'led:' })) ?? new Map()
    return ([...m.values()] as LedgerRow[]).sort((a, b) => b.at.localeCompare(a.at))
  }

  async join(path: JoinPath) {
    if (!JOIN_PATHS.includes(path)) return
    await this.bumpDay((d) => {
      d.joins[path] = (d.joins[path] ?? 0) + 1
    })
  }

  async registration() {
    await this.bumpDay((d) => {
      d.registrations++
    })
  }

  /**
   * Сводка дня в Telegram (digest.ts, ROADMAP 48): счётчики сегодняшнего дня по Москве и сколько обращений
   * в поддержку начато с полуночи. Только чтение: открытые обращения — до первого, обновлённого раньше
   * полуночи (список отсортирован), архив — только закрытые сегодня.
   */
  async digest(): Promise<{ day: string; stats: DayStats; tickets: number }> {
    const day = dayKey(this.now())
    const since = Date.parse(`${day}T00:00:00Z`) - MSK
    const stats = { ...emptyDay(), ...(await this.storage.get<DayStats>(`ds:${day}`)) }
    let tickets = 0
    for (const id of (await this.storage.get<string[]>('sup:index')) ?? []) {
      const t = await this.thread(id)
      if (!t) continue
      if (t.updated < since) break
      if (!t.closed && (t.messages[0]?.at ?? 0) >= since) tickets++
    }
    for (const row of (await this.storage.get<ArchivedRow[]>('sup:archive')) ?? []) {
      if (row.at < since) break
      if (((await this.archived(row.id))?.messages[0]?.at ?? 0) >= since) tickets++
    }
    return { day, stats, tickets }
  }

  /** Счётчики за последние days дней, старые первыми */
  async days(days: number): Promise<{ day: string; stats: DayStats }[]> {
    const out = []
    for (let i = days - 1; i >= 0; i--) {
      const day = dayKey(this.now() - i * 86_400_000)
      out.push({ day, stats: { ...emptyDay(), ...(await this.storage.get<DayStats>(`ds:${day}`)) } })
    }
    return out
  }

  // ---------- Вылеты ----------

  /** Принять отчёт. null — слишком часто с этого адреса */
  async addCrash(raw: Record<string, unknown>, nick: string | null, ip: string): Promise<string | null> {
    const hour = Math.floor(this.now() / 3600_000)
    const rate = this.crashRate.get(ip)
    if (rate && rate.hour === hour && rate.n >= CRASH_PER_HOUR) return null
    this.crashRate.set(ip, { hour, n: rate && rate.hour === hour ? rate.n + 1 : 1 })
    if (this.crashRate.size > 10_000) this.crashRate.clear()

    const id = `${this.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    const exit = Number(raw.exitCode)
    const report: CrashReport = {
      id,
      at: this.now(),
      nick,
      launcher: str(raw.launcher, 32),
      instance: str(raw.instance, 80),
      game: str(raw.game, 32),
      loader: str(raw.loader, 48),
      java: str(raw.java, 48),
      os: str(raw.os, 80),
      cause: str(raw.cause, 300) || 'Неизвестная причина',
      exitCode: Number.isFinite(exit) ? exit : null,
      comment: str(raw.comment, 1000),
      log: typeof raw.log === 'string' ? raw.log.slice(-MAX_CRASH_LOG) : '',
    }
    await this.storage.put(`crash:${id}`, report)
    const index = [id, ...((await this.storage.get<string[]>('crash:index')) ?? [])]
    for (const old of index.splice(MAX_CRASHES)) await this.storage.delete(`crash:${old}`)
    await this.storage.put('crash:index', index)
    const cause = report.cause.slice(0, 80)
    await this.bumpDay((d) => {
      d.crashes.count++
      d.crashes.causes[cause] = (d.crashes.causes[cause] ?? 0) + 1
    })
    return id
  }

  /** Последние отчёты без логов */
  async crashes(limit = 50): Promise<Omit<CrashReport, 'log'>[]> {
    const index = ((await this.storage.get<string[]>('crash:index')) ?? []).slice(0, Math.min(limit, MAX_CRASHES))
    const out = []
    for (const id of index) {
      const r = await this.storage.get<CrashReport>(`crash:${id}`)
      if (r) {
        const { log: _log, ...rest } = r
        out.push(rest)
      }
    }
    return out
  }

  /** Все хранимые отчёты, сгруппированные по причине */
  async crashGroups(): Promise<CrashGroup[]> {
    return groupCrashes(await this.crashes(MAX_CRASHES))
  }

  async crash(id: string): Promise<CrashReport | null> {
    if (!/^[0-9a-z]{6,24}$/.test(id)) return null
    return (await this.storage.get<CrashReport>(`crash:${id}`)) ?? null
  }
}

/** Свести дневные счётчики в итоги за 1, 7 и 30 дней */
export function summarize(days: { day: string; stats: DayStats }[]) {
  const last = (n: number) => days.slice(-n).map((d) => d.stats)
  const total = (list: DayStats[]) => {
    const items: Record<string, number> = {}
    const causes: Record<string, number> = {}
    const joins = { direct: 0, punch: 0, relay: 0, cloudflare: 0, failed: 0 } as Record<JoinPath, number>
    let count = 0
    let sum = 0
    let refunded = 0
    let crashes = 0
    let registrations = 0
    for (const d of list) {
      count += d.sales.count
      sum += d.sales.sum
      refunded += d.sales.refunded ?? 0
      for (const [k, v] of Object.entries(d.sales.items)) items[k] = (items[k] ?? 0) + v
      crashes += d.crashes.count
      for (const [k, v] of Object.entries(d.crashes.causes)) causes[k] = (causes[k] ?? 0) + v
      for (const p of JOIN_PATHS) joins[p] += d.joins[p] ?? 0
      registrations += d.registrations
    }
    const top = (r: Record<string, number>) =>
      Object.entries(r)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([name, n]) => ({ name, n }))
    return { sales: { count, sum: sum - refunded, refunded, top: top(items) }, crashes: { count: crashes, top: top(causes) }, joins, registrations }
  }
  return {
    day: total(last(1)),
    week: total(last(7)),
    month: total(last(30)),
    chart: days.map((d) => ({ day: d.day, sales: d.stats.sales.sum - (d.stats.sales.refunded ?? 0), crashes: d.stats.crashes.count, registrations: d.stats.registrations })),
  }
}
