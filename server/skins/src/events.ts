/**
 * События и объявления по расписанию (ROADMAP 37, 6) — данные в хабе; права проверяет воркер.
 *
 * Событие пишет организатор: название, описание, начало и конец, где играем (сервер из списка
 * «Серверы», мир организатора или «в своих мирах»), до 3 призов из призового списка админов.
 * Публикуется после одобрения админа; «доверенный» организатор (отмечает владелец) — сразу.
 * Игроки на «Главной» видят «Скоро: …» и жмут «Пойду»; за час до начала — напоминание.
 * После начала организатор отмечает победителей — призы выдаются сами (воркер, own:<ник>).
 *
 * Объявления (задача 6): очередь с началом и концом; показывается то, что идёт сейчас (с самым
 * поздним началом). Колокольчик и автопост — когда объявление начинается (крон).
 */
import type { StorageLike } from './hub.ts'

export const MAX_PRIZES = 3
const MAX_EVENTS = 200
const MAX_ANNOUNCE_QUEUE = 30
/** Напоминание за столько до начала */
export const REMIND_MS = 60 * 60_000

export type Where =
  | { kind: 'server'; serverId: string; name: string; address: string; version: string; loader: string }
  | { kind: 'world'; host: string }
  | { kind: 'any' }

export interface GameEvent {
  id: string
  title: string
  description: string
  start: number
  end: number
  where: Where
  prizes: string[]
  /** Ник организатора (нижний регистр) */
  author: string
  authorName: string
  status: 'draft' | 'review' | 'published' | 'rejected' | 'done'
  note?: string
  /** Кто нажал «Пойду» (ники в нижнем регистре) */
  going: string[]
  winners: { nick: string; item: string; at: number; by: string }[]
  reminded: boolean
  created: number
  updated: number
  publishedBy?: string
  /** Есть картинка: KV evimg:<id>, игрокам — /cosmetics/evimg/<id>.json */
  image?: boolean
}

export interface ScheduledAnnouncement {
  id: string
  text: string
  by: string
  /** Когда создано */
  created: number
  start: number
  /** null — пока не заменят */
  end: number | null
  /** Колокольчик и автопост уже были */
  sent: boolean
}

export class EventError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

const trim = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/[ \t]+/g, ' ').slice(0, max) : '')
const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12)

/** Что видит игрок */
export function publicEvent(e: GameEvent) {
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    start: e.start,
    end: e.end,
    where: e.where,
    prizes: e.prizes,
    author: e.authorName,
    going: e.going.length,
    winners: e.winners.map((w) => ({ nick: w.nick, item: w.item })),
    image: !!e.image,
  }
}

export class Events {
  private storage: StorageLike
  private now: () => number
  constructor(storage: StorageLike, now: () => number = Date.now) {
    this.storage = storage
    this.now = now
  }

  async all(): Promise<GameEvent[]> {
    return (await this.storage.get<GameEvent[]>('events')) ?? []
  }
  private async saveAll(list: GameEvent[]) {
    // Старые завершённые — не дольше 60 дней
    const cut = this.now() - 60 * 86_400_000
    await this.storage.put('events', list.filter((e) => e.end > cut || e.status === 'review').slice(0, MAX_EVENTS))
  }
  async get(id: string): Promise<GameEvent> {
    const e = (await this.all()).find((x) => x.id === id)
    if (!e) throw new EventError('Событие не найдено', 404)
    return e
  }

  async prizes(): Promise<string[]> {
    return (await this.storage.get<string[]>('events:prizes')) ?? []
  }
  async setPrizes(items: string[]) {
    const clean = [...new Set(items.map(String))].slice(0, 50)
    await this.storage.put('events:prizes', clean)
    return clean
  }
  async trusted(): Promise<string[]> {
    return (await this.storage.get<string[]>('events:trusted')) ?? []
  }
  async setTrusted(nick: string, on: boolean) {
    const n = nick.toLowerCase()
    const list = (await this.trusted()).filter((x) => x !== n)
    if (on) list.push(n)
    await this.storage.put('events:trusted', list)
    return list
  }

  /** Идущие и будущие опубликованные — для «Главной» */
  async upcoming() {
    const now = this.now()
    return (await this.all())
      .filter((e) => e.status === 'published' && e.end > now)
      .sort((a, b) => a.start - b.start)
      .slice(0, 10)
      .map(publicEvent)
  }

  /** Создать или изменить. Опубликованное после правки автором снова идёт на одобрение (если не доверенный) */
  async save(body: Record<string, unknown>, by: { nick: string; name: string; staff: boolean }, prizeList: string[]): Promise<GameEvent> {
    const title = trim(body.title, 60)
    if (title.length < 3) throw new EventError('Название: от 3 до 60 символов')
    const description = trim(body.description, 600)
    if (description.length < 10) throw new EventError('Описание: от 10 до 600 символов')
    const start = Number(body.start)
    const end = Number(body.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new EventError('Укажите начало и конец')
    if (end <= start) throw new EventError('Конец должен быть позже начала')
    if (end - start > 14 * 86_400_000) throw new EventError('Событие — не дольше 14 дней')
    const prizes = Array.isArray(body.prizes) ? [...new Set(body.prizes.map(String))] : []
    if (prizes.length > MAX_PRIZES) throw new EventError(`Призов — не больше ${MAX_PRIZES}`)
    const bad = prizes.find((p) => !prizeList.includes(p))
    if (bad) throw new EventError(`«${bad}» нет в призовом списке — его задают админы`)
    const where = body.where as Where | undefined
    const list = await this.all()
    const id = typeof body.id === 'string' ? body.id : null
    const old = id ? list.find((e) => e.id === id) : undefined
    if (id && !old) throw new EventError('Событие не найдено', 404)
    if (old && old.author !== by.nick.toLowerCase() && !by.staff) throw new EventError('Это событие другого организатора', 403)
    if (old && (old.status === 'done' || old.winners.length)) throw new EventError('Событие уже прошло — менять нельзя', 409)
    if (!old && start < this.now() - 5 * 60_000) throw new EventError('Начало уже прошло')
    const now = this.now()
    const e: GameEvent = old
      ? { ...old }
      : { id: newId(), title, description, start, end, where: { kind: 'any' }, prizes: [], author: by.nick.toLowerCase(), authorName: by.name, status: 'draft', going: [], winners: [], reminded: false, created: now, updated: now }
    Object.assign(e, { title, description, start, end, prizes, updated: now })
    if (where) e.where = where
    // Время сдвинули — напомнить заново
    if (old && old.start !== start) e.reminded = false
    // Правка опубликованного автором-не-админом — снова на проверку (доверенного опубликует воркер)
    if (old && old.status === 'published' && !by.staff) e.status = 'draft'
    if (old && old.status === 'rejected') e.status = 'draft'
    const next = old ? list.map((x) => (x.id === e.id ? e : x)) : [e, ...list]
    await this.saveAll(next)
    return e
  }

  private async update(id: string, fn: (e: GameEvent) => void) {
    const list = await this.all()
    const e = list.find((x) => x.id === id)
    if (!e) throw new EventError('Событие не найдено', 404)
    fn(e)
    e.updated = this.now()
    await this.saveAll(list)
    return e
  }

  /** На одобрение; publish — сразу опубликовать (админ или доверенный) */
  submit(id: string, publish: boolean, by: string) {
    return this.update(id, (e) => {
      if (e.status !== 'draft' && e.status !== 'review') throw new EventError('Событие уже опубликовано или прошло', 409)
      if (e.end <= this.now()) throw new EventError('Событие уже закончилось', 409)
      e.status = publish ? 'published' : 'review'
      if (publish) e.publishedBy = by
      delete e.note
    })
  }

  reject(id: string, note: unknown) {
    const why = trim(note, 300)
    if (why.length < 3) throw new EventError('Напишите, что поправить — организатор это увидит')
    return this.update(id, (e) => {
      if (e.status !== 'review' && e.status !== 'published') throw new EventError('Это событие не ждёт решения', 409)
      e.status = 'rejected'
      e.note = why
    })
  }

  async setImage(id: string, on: boolean) {
    return this.update(id, (e) => {
      e.image = on
    })
  }

  async remove(id: string) {
    const list = await this.all()
    if (!list.some((e) => e.id === id)) throw new EventError('Событие не найдено', 404)
    await this.saveAll(list.filter((e) => e.id !== id))
  }

  /** «Пойду» / «Не пойду» */
  async going(id: string, nick: string, on: boolean) {
    const n = nick.toLowerCase()
    const e = await this.update(id, (x) => {
      if (x.status !== 'published' || x.end <= this.now()) throw new EventError('Событие уже прошло или ещё не опубликовано', 409)
      x.going = x.going.filter((g) => g !== n)
      if (on) x.going.push(n)
    })
    return { going: e.going.length, me: on }
  }

  /**
   * Победители: после начала, только призы события, каждый приз — одному, себе нельзя, один раз.
   * Выдаёт предметы воркер (own:<ник>) — здесь только запись.
   */
  setWinners(id: string, winners: unknown, by: { nick: string; staff: boolean }) {
    return this.update(id, (e) => {
      if (e.author !== by.nick.toLowerCase() && !by.staff) throw new EventError('Это событие другого организатора', 403)
      if (e.status !== 'published') throw new EventError('Победителей отмечают у опубликованного события', 409)
      if (e.start > this.now()) throw new EventError('Событие ещё не началось', 409)
      if (e.winners.length) throw new EventError('Победители уже отмечены', 409)
      const list = Array.isArray(winners) ? (winners as { nick?: unknown; item?: unknown }[]) : []
      if (!list.length) throw new EventError('Отметьте хотя бы одного победителя')
      const used = new Set<string>()
      const at = this.now()
      e.winners = list.map((w) => {
        const nick = trim(w.nick, 16)
        const item = String(w.item ?? '')
        if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) throw new EventError('Ник: 3–16 символов, латиница, цифры и _')
        if (nick.toLowerCase() === e.author) throw new EventError('Себе приз выдать нельзя', 403)
        if (!e.prizes.includes(item)) throw new EventError('Такого приза нет в этом событии')
        if (used.has(item)) throw new EventError('Каждый приз — одному победителю')
        used.add(item)
        return { nick, item, at, by: by.nick }
      })
      e.status = 'done'
    })
  }

  /** Крон: кому напомнить за час до начала. Отмечает reminded */
  async dueReminders(): Promise<GameEvent[]> {
    const now = this.now()
    const list = await this.all()
    const due = list.filter((e) => e.status === 'published' && !e.reminded && e.start > now && e.start - now <= REMIND_MS)
    if (!due.length) return []
    for (const e of due) e.reminded = true
    await this.saveAll(list)
    return due
  }

  // ---------- Объявления по расписанию (задача 6) ----------

  async queue(): Promise<ScheduledAnnouncement[]> {
    const q = (await this.storage.get<ScheduledAnnouncement[]>('announce:queue')) ?? []
    // Старое единственное объявление (до очереди) — как бессрочное с момента публикации
    if (!q.length) {
      const legacy = await this.storage.get<{ text: string; by: string; at: number }>('announce')
      if (legacy) return [{ id: 'legacy', text: legacy.text, by: legacy.by, created: legacy.at, start: legacy.at, end: null, sent: true }]
    }
    return q
  }
  private async saveQueue(q: ScheduledAnnouncement[]) {
    const now = this.now()
    await this.storage.put('announce:queue', q.filter((a) => a.end === null || a.end > now).slice(0, MAX_ANNOUNCE_QUEUE))
    await this.storage.delete('announce')
  }

  /** Что показывать сейчас: начавшееся и не закончившееся, с самым поздним началом */
  async current(): Promise<ScheduledAnnouncement | null> {
    const now = this.now()
    return (await this.queue()).filter((a) => a.start <= now && (a.end === null || a.end > now)).sort((a, b) => b.start - a.start)[0] ?? null
  }

  /** Добавить; без start — сейчас. Сразу начавшееся помечается sent — колокольчик даёт вызывающий */
  async addAnnouncement(text: unknown, by: string, start?: unknown, end?: unknown, maxLen = 300): Promise<ScheduledAnnouncement> {
    const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, maxLen) : ''
    if (!clean) throw new EventError('Напишите текст объявления')
    const now = this.now()
    const s = start === undefined || start === null || start === '' ? now : Number(start)
    const e = end === undefined || end === null || end === '' ? null : Number(end)
    if (!Number.isFinite(s)) throw new EventError('Неверное время начала')
    if (e !== null && (!Number.isFinite(e) || e <= Math.max(s, now))) throw new EventError('Конец должен быть позже начала и позже, чем сейчас')
    const a: ScheduledAnnouncement = { id: newId(), text: clean, by, created: now, start: Math.max(s, now - 60_000), end: e, sent: s <= now }
    await this.saveQueue([...(await this.queue()).filter((x) => x.id !== 'legacy' || x.end === null), a])
    return a
  }

  async removeAnnouncement(id: string) {
    const q = await this.queue()
    if (!q.some((a) => a.id === id)) throw new EventError('Объявление не найдено', 404)
    await this.saveQueue(q.filter((a) => a.id !== id))
  }

  /** Убрать то, что идёт сейчас (старая кнопка «Убрать объявление») */
  async endCurrent() {
    const now = this.now()
    await this.saveQueue((await this.queue()).map((a) => (a.start <= now && (a.end === null || a.end > now) ? { ...a, end: now } : a)))
  }

  /** Крон: начавшиеся, о которых ещё не сообщали */
  async dueAnnouncements(): Promise<ScheduledAnnouncement[]> {
    const now = this.now()
    const q = await this.queue()
    const due = q.filter((a) => !a.sent && a.start <= now && (a.end === null || a.end > now))
    if (!due.length) return []
    for (const a of due) a.sent = true
    await this.saveQueue(q)
    return due
  }
}
