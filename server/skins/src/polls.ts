/**
 * Опросы в лаунчере (ROADMAP 49). Живут в хабе, рядом с аккаунтами: KV не тратят.
 *
 *   POST /api/polls/current {}            [🔑] → {poll}   идущий опрос или null
 *   POST /api/polls/vote    {id, option}  [🔑] → {poll}   голос; пока опрос идёт, можно передумать
 *   Админ: polls → {polls}, polls/save {question, options, end}, polls/close {id}, polls/remove {id} → то же
 *
 * Идёт всегда не больше одного опроса: новый закрывает прежний. Итоги игрок видит только после своего
 * голоса, чтобы они на него не влияли.
 * Хранилище: polls — опросы со счётом, новые первыми; pollv:<опрос>:<игрок> — номер варианта.
 */

export const MAX_POLLS = 20
const MAX_DAYS = 60

export interface Poll {
  id: string
  question: string
  options: string[]
  votes: number[]
  by: string
  at: number
  /** Когда закончится сам; null — пока не закроют */
  end: number | null
  closed: boolean
}

/** Что видит игрок */
export interface PollView {
  id: string
  question: string
  options: string[]
  end: number | null
  /** Мой вариант; null — ещё не голосовал */
  mine: number | null
  /** Голоса по вариантам — только проголосовавшему */
  votes: number[] | null
}

interface Storage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
  list?(options: { prefix?: string }): Promise<Map<string, unknown>>
}

export class PollError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

export class Polls {
  private storage: Storage
  private now: () => number
  constructor(storage: Storage, now: () => number) {
    this.storage = storage
    this.now = now
  }

  async all(): Promise<Poll[]> {
    return (await this.storage.get<Poll[]>('polls')) ?? []
  }

  private running(p: Poll) {
    return !p.closed && (p.end === null || p.end > this.now())
  }

  /** Для админки: закрытые по времени — тоже closed */
  async list(): Promise<Poll[]> {
    return (await this.all()).map((p) => ({ ...p, closed: !this.running(p) }))
  }

  private view(p: Poll, mine: number | null): PollView {
    return { id: p.id, question: p.question, options: p.options, end: p.end, mine, votes: mine === null ? null : p.votes }
  }

  async current(user: string): Promise<PollView | null> {
    const p = (await this.all()).find((x) => this.running(x))
    return p ? this.view(p, (await this.storage.get<number>(`pollv:${p.id}:${user}`)) ?? null) : null
  }

  async vote(user: string, id: unknown, option: unknown): Promise<PollView> {
    const list = await this.all()
    const p = list.find((x) => x.id === id)
    if (!p) throw new PollError('Опрос не найден', 404)
    if (!this.running(p)) throw new PollError('Опрос уже закончился', 409)
    if (typeof option !== 'number' || !Number.isInteger(option) || option < 0 || option >= p.options.length) throw new PollError('Такого варианта нет')
    const key = `pollv:${p.id}:${user}`
    const old = await this.storage.get<number>(key)
    if (old !== option) {
      if (old !== undefined) p.votes[old]--
      p.votes[option]++
      await this.storage.put('polls', list)
      await this.storage.put(key, option)
    }
    return this.view(p, option)
  }

  async save(body: Record<string, unknown>, by: string): Promise<Poll[]> {
    const question = clean(body.question, 160)
    if (question.length < 5) throw new PollError('Вопрос: от 5 до 160 символов')
    const options = (Array.isArray(body.options) ? body.options : []).map((o) => clean(o, 60)).filter(Boolean)
    if (options.length < 2 || options.length > 6) throw new PollError('Нужно от 2 до 6 вариантов ответа')
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw new PollError('Варианты повторяются')
    const now = this.now()
    const end = body.end === null || body.end === undefined ? null : Number(body.end)
    if (end !== null && (!Number.isFinite(end) || end <= now)) throw new PollError('Конец опроса должен быть позже, чем сейчас')
    if (end !== null && end > now + MAX_DAYS * 86_400_000) throw new PollError(`Опрос может идти не дольше ${MAX_DAYS} дней`)
    const poll: Poll = { id: Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join(''), question, options, votes: options.map(() => 0), by, at: now, end, closed: false }
    const list = [poll, ...(await this.all()).map((p) => ({ ...p, closed: true }))]
    for (const old of list.slice(MAX_POLLS)) await this.dropVotes(old.id)
    await this.storage.put('polls', list.slice(0, MAX_POLLS))
    return this.list()
  }

  async close(id: unknown): Promise<Poll[]> {
    const list = await this.all()
    const p = list.find((x) => x.id === id)
    if (!p) throw new PollError('Опрос не найден', 404)
    p.closed = true
    await this.storage.put('polls', list)
    return this.list()
  }

  async remove(id: unknown): Promise<Poll[]> {
    const list = await this.all()
    if (!list.some((x) => x.id === id)) throw new PollError('Опрос не найден', 404)
    await this.storage.put('polls', list.filter((x) => x.id !== id))
    await this.dropVotes(String(id))
    return this.list()
  }

  private async dropVotes(id: string) {
    for (const key of (await this.storage.list?.({ prefix: `pollv:${id}:` }))?.keys() ?? []) await this.storage.delete(key)
  }
}
