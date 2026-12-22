/**
 * Чат с друзьями (ROADMAP 8). Живёт в хабе: дружба проверяется при каждом запросе.
 *
 *   POST /api/friends/chat/list   {id, after?}   [🔑] → {messages, blocked}   и отмечает прочитанным
 *   POST /api/friends/chat/send   {id, text}     [🔑] → то же
 *   POST /api/friends/chat/block  {id, on}       [🔑] → то же   не принимать сообщения от друга
 *   POST /api/friends/chat/report {id, reason}   [🔑] → {ok, text}   жалоба: обращение в поддержку с концом переписки
 *   /api/friends/sync отдаёт ещё chat: {unread: {<id друга>: сколько}} — отдельных запросов ради счётчика нет.
 *   Поля chat нет — сервер старый, лаунчер чат не показывает.
 *
 * Храним мало: последние MAX_MESSAGES и не дольше KEEP_MS; удалили из друзей — переписка стирается у обоих.
 * В ежедневную копию сервера переписка не попадает (hub.ts, backup/dump).
 * Хранилище: chat:<id>|<id> — переписка пары, chatu:<id> — непрочитанные, chatb:<id> — кого не слушаю.
 */

export const CHAT_PREFIX = 'chat:'
/** Значение Durable Object — до 128 КБ: 100 сообщений по 400 символов помещаются с запасом */
export const MAX_MESSAGES = 100
export const MAX_TEXT = 400
export const KEEP_MS = 30 * 86_400_000
const PER_MINUTE = 20
const REPORT_LINES = 10

export interface ChatMessage {
  id: string
  from: string
  text: string
  at: number
}

interface Storage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
  list?(options: { prefix?: string }): Promise<Map<string, unknown>>
}

export class ChatError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Unread = Record<string, number>

export class Chat {
  private storage: Storage
  private now: () => number
  private isFriend: (a: string, b: string) => Promise<boolean>
  /** Отправлено за текущую минуту: в памяти — ради ограничения частоты в хранилище не пишем */
  private rate = new Map<string, { minute: number; n: number }>()

  constructor(d: { storage: Storage; now: () => number; isFriend: (a: string, b: string) => Promise<boolean> }) {
    this.storage = d.storage
    this.now = d.now
    this.isFriend = d.isFriend
  }

  private key(a: string, b: string) {
    return `${CHAT_PREFIX}${[a, b].sort().join('|')}`
  }

  private async messages(a: string, b: string): Promise<ChatMessage[]> {
    const since = this.now() - KEEP_MS
    return ((await this.storage.get<ChatMessage[]>(this.key(a, b))) ?? []).filter((m) => m.at > since)
  }

  private async blocked(by: string): Promise<string[]> {
    return (await this.storage.get<string[]>(`chatb:${by}`)) ?? []
  }

  async unread(user: string): Promise<Unread> {
    return (await this.storage.get<Unread>(`chatu:${user}`)) ?? {}
  }

  private async setUnread(user: string, friend: string, count: number) {
    const all = await this.unread(user)
    if ((all[friend] ?? 0) === count) return
    if (count) all[friend] = count
    else delete all[friend]
    await this.storage.put(`chatu:${user}`, all)
  }

  private async friend(me: string, raw: unknown): Promise<string> {
    const id = String(raw ?? '')
    if (!(await this.isFriend(me, id))) throw new ChatError(403, 'Писать можно только друзьям')
    return id
  }

  private async read(me: string, friend: string, after?: unknown) {
    const all = await this.messages(me, friend)
    await this.setUnread(me, friend, 0)
    // after — id последнего известного сообщения: открытое окно докачивает только новое
    const i = typeof after === 'string' ? all.findIndex((m) => m.id === after) : -1
    return { messages: all.slice(i + 1), blocked: (await this.blocked(me)).includes(friend) }
  }

  async list(me: string, body: Record<string, unknown>) {
    return this.read(me, await this.friend(me, body.id), body.after)
  }

  async send(me: string, body: Record<string, unknown>) {
    const friend = await this.friend(me, body.id)
    const text = String(body.text ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    if (!text) throw new ChatError(400, 'Напишите сообщение')
    if (text.length > MAX_TEXT) throw new ChatError(400, `Сообщение — до ${MAX_TEXT} символов`)
    if ((await this.blocked(me)).includes(friend)) throw new ChatError(409, 'Вы не принимаете сообщения от этого друга. Включите их, чтобы написать')
    if ((await this.blocked(friend)).includes(me)) throw new ChatError(403, 'Друг не принимает сообщения')
    const minute = Math.floor(this.now() / 60_000)
    const r = this.rate.get(me)
    const n = r?.minute === minute ? r.n + 1 : 1
    if (n > PER_MINUTE) throw new ChatError(429, 'Слишком много сообщений, подождите минуту')
    if (this.rate.size > 10_000) this.rate.clear()
    this.rate.set(me, { minute, n })
    const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('')
    const list = [...(await this.messages(me, friend)), { id, from: me, text, at: this.now() }].slice(-MAX_MESSAGES)
    await this.storage.put(this.key(me, friend), list)
    await this.setUnread(friend, me, Math.min(99, ((await this.unread(friend))[me] ?? 0) + 1))
    return this.read(me, friend, body.after)
  }

  async block(me: string, body: Record<string, unknown>) {
    const friend = await this.friend(me, body.id)
    const rest = (await this.blocked(me)).filter((x) => x !== friend)
    await this.storage.put(`chatb:${me}`, body.on === true ? [...rest, friend] : rest)
    return this.read(me, friend)
  }

  /** Текст жалобы: причина и конец переписки. Отправляет его в поддержку хаб */
  async report(me: { id: string; nick: string }, body: Record<string, unknown>, nickOf: (id: string) => Promise<string | null>) {
    const friend = await this.friend(me.id, body.id)
    const reason = String(body.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
    if (reason.length < 3) throw new ChatError(400, 'Напишите, что случилось, хотя бы пару слов')
    const nick = (await nickOf(friend)) ?? '?'
    const tail = (await this.messages(me.id, friend)).slice(-REPORT_LINES)
    if (!tail.some((m) => m.from === friend)) throw new ChatError(400, 'В переписке нет сообщений от этого друга')
    // Длинные сообщения режем, чтобы жалоба поместилась в одно обращение
    const lines = tail.map((m) => `${m.from === friend ? nick : me.nick}: ${m.text.replace(/\s+/g, ' ').slice(0, 140)}`)
    return `Жалоба на сообщения от ${nick}: ${reason}\n\nКонец переписки:\n${lines.join('\n')}`
  }

  /** Больше не друзья: стереть переписку и счётчики у обоих */
  async forget(a: string, b: string) {
    await this.storage.delete(this.key(a, b))
    await this.setUnread(a, b, 0)
    await this.setUnread(b, a, 0)
    for (const [x, y] of [[a, b], [b, a]]) {
      const list = await this.blocked(x)
      if (list.includes(y)) await this.storage.put(`chatb:${x}`, list.filter((i) => i !== y))
    }
  }

  /** Раз в сутки: стереть сообщения старше KEEP_MS, даже если переписку никто не открывает */
  async purge() {
    const since = this.now() - KEEP_MS
    let removed = 0
    for (const [key, value] of (await this.storage.list?.({ prefix: CHAT_PREFIX })) ?? []) {
      const list = value as ChatMessage[]
      const fresh = list.filter((m) => m.at > since)
      if (fresh.length === list.length) continue
      removed += list.length - fresh.length
      if (fresh.length) await this.storage.put(key, fresh)
      else await this.storage.delete(key)
    }
    return { removed }
  }
}
