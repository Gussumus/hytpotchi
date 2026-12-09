/**
 * Уведомления игрока (ROADMAP 32) — один источник событий для колокольчика в лаунчере и уведомлений Windows.
 * Живёт в хабе (Durable Object), рядом с аккаунтами и друзьями.
 *
 *   POST /api/account/notices       [🔑]       → {items, unread, readAt}   последние уведомления, новые первыми
 *   POST /api/account/notices/read  [🔑] {at}  → {unread: 0, readAt}       отметить прочитанным всё до at
 *   /api/friends/sync отдаёт ещё inbox: {unread, last} — лаунчер подгружает список, только когда пришло новое
 *
 * Хранилище: inb:<userId> — уведомления игрока (последние MAX_ITEMS), inbr:<userId> — до какого времени прочитано,
 * inb:all — общие (объявления), последние MAX_GLOBAL. Новый вид уведомления — добавить в NoticeKind и в лаунчер
 * (src/lib/notices.ts: значок, куда ведёт, галочка в «Настройках»).
 */

export type NoticeKind = 'gift' | 'support' | 'friend_request' | 'friend_accept' | 'announce' | 'smm'

/**
 * Кнопка в уведомлении: куда ведёт и надпись («Продлить» в напоминании о конце Plus).
 * Старый лаунчер поле не знает и ведёт по kind, как раньше.
 */
export interface NoticeAction {
  go: 'plus'
  label: string
}
const ACTION_GO: NoticeAction['go'][] = ['plus']

export interface Notice {
  id: string
  kind: NoticeKind
  text: string
  at: number
  /** Ник, от кого (друг, даритель) — лаунчер может показать аватар */
  from?: string
  action?: NoticeAction
}

export const MAX_ITEMS = 50
export const MAX_GLOBAL = 10
export const MAX_TEXT = 200
const KINDS: NoticeKind[] = ['gift', 'support', 'friend_request', 'friend_accept', 'announce', 'smm']

export interface InboxStorage {
  get<T>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
}

export class Inbox {
  private storage: InboxStorage
  private now: () => number

  constructor(storage: InboxStorage, now: () => number) {
    this.storage = storage
    this.now = now
  }

  private make(kind: NoticeKind, text: string, from?: string, action?: unknown): Notice {
    const n: Notice = {
      id: `${this.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      kind,
      text: text.trim().slice(0, MAX_TEXT),
      at: this.now(),
    }
    if (from) n.from = from
    const a = action as Partial<NoticeAction> | undefined
    if (a && ACTION_GO.includes(a.go as NoticeAction['go']) && typeof a.label === 'string' && a.label.trim()) {
      n.action = { go: a.go as NoticeAction['go'], label: a.label.trim().slice(0, 24) }
    }
    return n
  }

  /** Уведомление одному игроку (userId аккаунта Hytpotchi) */
  async add(userId: string, kind: NoticeKind, text: string, from?: string, action?: unknown): Promise<void> {
    if (!userId || !KINDS.includes(kind) || !text.trim()) return
    const list = (await this.storage.get<Notice[]>(`inb:${userId}`)) ?? []
    await this.storage.put(`inb:${userId}`, [this.make(kind, text, from, action), ...list].slice(0, MAX_ITEMS))
  }

  /** Уведомление всем (объявление) */
  async addAll(kind: NoticeKind, text: string): Promise<void> {
    if (!text.trim()) return
    const list = (await this.storage.get<Notice[]>('inb:all')) ?? []
    await this.storage.put('inb:all', [this.make(kind, text), ...list].slice(0, MAX_GLOBAL))
  }

  /**
   * Свои и общие уведомления, новые первыми. Общие — только с момента регистрации (since):
   * новичку старые объявления непрочитанными не показываем.
   */
  async list(userId: string, since = 0): Promise<{ items: Notice[]; unread: number; readAt: number }> {
    const own = (await this.storage.get<Notice[]>(`inb:${userId}`)) ?? []
    const all = ((await this.storage.get<Notice[]>('inb:all')) ?? []).filter((n) => n.at >= since)
    const readAt = (await this.storage.get<number>(`inbr:${userId}`)) ?? 0
    const items = [...own, ...all].sort((a, b) => b.at - a.at).slice(0, MAX_ITEMS)
    return { items, unread: items.filter((n) => n.at > readAt).length, readAt }
  }

  /** Для синхронизации друзей: сколько непрочитанных и время последнего */
  async summary(userId: string, since = 0): Promise<{ unread: number; last: number }> {
    const { items, unread } = await this.list(userId, since)
    return { unread, last: items[0]?.at ?? 0 }
  }

  /** Прочитано всё до at (не позже «сейчас» — иначе будущие уведомления сразу считались бы прочитанными) */
  async markRead(userId: string, at: unknown, since = 0): Promise<{ unread: number; readAt: number }> {
    const t = typeof at === 'number' && Number.isFinite(at) ? Math.min(at, this.now()) : this.now()
    const prev = (await this.storage.get<number>(`inbr:${userId}`)) ?? 0
    const readAt = Math.max(prev, t)
    await this.storage.put(`inbr:${userId}`, readAt)
    const { unread } = await this.list(userId, since)
    return { unread, readAt }
  }
}
