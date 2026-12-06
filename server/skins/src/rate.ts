/**
 * Оценка обновления (ROADMAP 30). Живёт в хабе, рядом с аккаунтами.
 *
 * В окне «Что нового» игрок ставит 👍 или 👎 версии и может оставить комментарий. Передумал — голос
 * меняется, а не добавляется. В админке («Статистика») — итоги по версиям, новые первыми.
 *   POST /api/rate/me   {version}               [🔑] → {vote, text}
 *   POST /api/rate/vote {version, vote, text?}  [🔑] → то же
 *   Хранилище: rate:t:<версия> — итог {up, down, comments}, rate:u:<версия>:<userId> — голос игрока,
 *   rate:versions — версии, новые первыми (до MAX_VERSIONS).
 */

export const MAX_COMMENT = 500
export const MAX_COMMENTS = 300
export const MAX_VERSIONS = 30

export type Vote = 'up' | 'down'

export interface RateComment {
  /** id аккаунта — чтобы заменить комментарий при повторном голосе; наружу не отдаём */
  user: string
  nick: string
  vote: Vote
  text: string
  at: number
}

interface Tally {
  up: number
  down: number
  comments: RateComment[]
}

interface Mine {
  vote: Vote
  text: string
  at: number
}

interface Storage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
}

export class RateError extends Error {
  status = 400
}

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/

function cleanVersion(v: unknown): string {
  const s = String(v ?? '').trim()
  if (!VERSION.test(s)) throw new RateError('Неизвестная версия')
  return s
}

function compare(a: string, b: string) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  return 0
}

export class Ratings {
  private deps: { storage: Storage; now: () => number }

  constructor(deps: { storage: Storage; now: () => number }) {
    this.deps = deps
  }

  async mine(userId: string, version: unknown) {
    const v = cleanVersion(version)
    const m = await this.deps.storage.get<Mine>(`rate:u:${v}:${userId}`)
    return { vote: m?.vote ?? null, text: m?.text ?? '' }
  }

  async vote(user: { id: string; nick: string }, version: unknown, vote: unknown, text: unknown) {
    const v = cleanVersion(version)
    if (vote !== 'up' && vote !== 'down') throw new RateError('Выберите 👍 или 👎')
    const note = String(text ?? '').trim().slice(0, MAX_COMMENT)
    const { storage, now } = this.deps
    const key = `rate:u:${v}:${user.id}`
    const prev = await storage.get<Mine>(key)
    const tally = (await storage.get<Tally>(`rate:t:${v}`)) ?? { up: 0, down: 0, comments: [] }
    if (prev) tally[prev.vote] = Math.max(0, tally[prev.vote] - 1)
    tally[vote]++
    tally.comments = tally.comments.filter((c) => c.user !== user.id)
    if (note) tally.comments.unshift({ user: user.id, nick: user.nick, vote, text: note, at: now() })
    tally.comments = tally.comments.slice(0, MAX_COMMENTS)
    await storage.put(`rate:t:${v}`, tally)
    await storage.put(key, { vote, text: note, at: now() } satisfies Mine)
    // Значок «Критик» (achievements.ts)
    await storage.put(`rate:any:${user.id}`, 1)
    const versions = (await storage.get<string[]>('rate:versions')) ?? []
    if (!versions.includes(v)) {
      versions.push(v)
      versions.sort((a, b) => compare(b, a))
      await storage.put('rate:versions', versions.slice(0, MAX_VERSIONS))
    }
    return { vote, text: note }
  }

  /** Для админки: итоги по версиям, новые первыми */
  async summary() {
    const versions = (await this.deps.storage.get<string[]>('rate:versions')) ?? []
    const out = []
    for (const version of versions) {
      const t = await this.deps.storage.get<Tally>(`rate:t:${version}`)
      if (!t) continue
      out.push({ version, up: t.up, down: t.down, comments: t.comments.map(({ nick, vote, text, at }) => ({ nick, vote, text, at })) })
    }
    return { versions: out }
  }
}
