/**
 * Проверка лицензии Minecraft для сервера Hytpotchi (схема — server/skins/src/mojangproof.ts).
 *
 *   POST /mojang {username, hash} → {profile: {id, name}, proof} | {profile: null, reason: 'not-joined'}
 *
 * Mojang блокирует запросы с Cloudflare, а отсюда (VPS в России) отвечает. Лаунчер уже сообщил Mojang
 * о «входе на сервер» с serverId из hash; релей спрашивает hasJoined и подписывает подтверждение
 * ключом RELAY_KEY. Токен Minecraft сюда не приходит. Не чаще PER_MINUTE запросов в минуту с адреса.
 */
import { serverIdOf, signNameProof, signProof } from '../skins/src/mojangproof.ts'

export const PER_MINUTE = 20

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export class MojangCheck {
  private rate = new Map<string, { minute: number; n: number }>()
  private key: string
  private fetcher: FetchLike
  private now: () => number

  constructor(key: string, fetcher: FetchLike = fetch, now: () => number = Date.now) {
    this.key = key
    this.fetcher = fetcher
    this.now = now
  }

  /** false — с этого адреса слишком часто */
  private allow(ip: string): boolean {
    const minute = Math.floor(this.now() / 60_000)
    const r = this.rate.get(ip)
    if (r && r.minute === minute && r.n >= PER_MINUTE) return false
    this.rate.set(ip, { minute, n: r && r.minute === minute ? r.n + 1 : 1 })
    if (this.rate.size > 10_000) this.rate.clear()
    return true
  }

  /**
   * Ответ на POST /mojang/name {nick}: есть ли лицензия с таким ником → {profile, proof} | {profile: null}.
   * Нужен админке «Аккаунт его — привязать лицензию» (сервер на Cloudflare сам у Mojang не спросит).
   */
  async byName(body: unknown, ip: string): Promise<[number, Record<string, unknown>]> {
    if (!this.allow(ip)) return [429, { error: 'Слишком часто — подождите минуту' }]
    const nick = String((body as { nick?: unknown } | null)?.nick ?? '')
    if (!/^[A-Za-z0-9_]{1,16}$/.test(nick)) return [400, { error: 'Нужен ник' }]
    let res: Response
    try {
      res = await this.fetcher(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(nick)}`, {
        headers: { 'user-agent': 'Hytpotchi-relay' },
        signal: AbortSignal.timeout(10_000),
      })
    } catch {
      return [502, { error: 'Сервис Minecraft не ответил — попробуйте позже' }]
    }
    if (res.status === 204 || res.status === 404) return [200, { profile: null }]
    if (!res.ok) return [502, { error: `Сервис Minecraft ответил ${res.status} — попробуйте позже` }]
    const raw = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null
    const id = String(raw?.id ?? '').replace(/-/g, '').toLowerCase()
    const name = String(raw?.name ?? '')
    if (!/^[0-9a-f]{32}$/.test(id) || !/^[A-Za-z0-9_]{1,16}$/.test(name)) return [200, { profile: null }]
    const profile = { id, name }
    return [200, { profile, proof: await signNameProof(this.key, profile, this.now()) }]
  }

  /** Ответ на POST /mojang: [статус HTTP, тело] */
  async handle(body: unknown, ip: string): Promise<[number, Record<string, unknown>]> {
    if (!this.allow(ip)) return [429, { error: 'Слишком часто — подождите минуту' }]

    const b = (body ?? {}) as { username?: unknown; hash?: unknown }
    const username = String(b.username ?? '')
    const hash = String(b.hash ?? '')
    if (!/^[A-Za-z0-9_]{1,16}$/.test(username) || !/^[0-9a-f]{64}$/.test(hash)) return [400, { error: 'Нужны ник и hash' }]
    const url =
      'https://sessionserver.mojang.com/session/minecraft/hasJoined?username=' +
      encodeURIComponent(username) +
      '&serverId=' +
      serverIdOf(hash)
    let res: Response
    try {
      res = await this.fetcher(url, { headers: { 'user-agent': 'Hytpotchi-relay' }, signal: AbortSignal.timeout(10_000) })
    } catch {
      return [502, { error: 'Сервис Minecraft не ответил — попробуйте позже' }]
    }
    if (res.status === 204) return [200, { profile: null, reason: 'not-joined' }]
    if (!res.ok) return [502, { error: `Сервис Minecraft ответил ${res.status} — попробуйте позже` }]
    const raw = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null
    const id = String(raw?.id ?? '').replace(/-/g, '').toLowerCase()
    const name = String(raw?.name ?? '')
    if (!/^[0-9a-f]{32}$/.test(id) || !/^[A-Za-z0-9_]{1,16}$/.test(name)) return [200, { profile: null, reason: 'not-joined' }]
    const profile = { id, name }
    return [200, { profile, proof: await signProof(this.key, profile, hash, this.now()) }]
  }
}
