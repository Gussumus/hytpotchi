/**
 * Ответы моду в памяти воркера: мод в игре спрашивает, что надето у каждого видимого игрока,
 * раз в 1–3 минуты. На людном сервере это сотни запросов в час с одного игрока, и каждый — четыре
 * чтения KV (ник лицензии, блокировка, надетое, купленное); на бесплатном тарифе Cloudflare чтений
 * 100 000 в сутки. Повтор того же ника в этом же экземпляре воркера за MOD_CACHE_MS — из памяти.
 *
 * Только мод (его User-Agent) и только без токена: лаунчер после покупки и смены косметики видит
 * свежее. Свою смену игрок сбрасывает здесь же (forget), другие увидят её в пределах минуты — как и было.
 * Запросы мода без VPN кэширует ещё и релей на VPS (server/relay/link.ts, ModCache).
 */
export const MOD_CACHE_MS = 30_000
const MOD_CACHE_MAX = 2000
const MOD_UA = 'HytpotchiCosmetics/'

export const isModRequest = (request: Request) =>
  request.method === 'GET' && !request.headers.get('authorization') && (request.headers.get('user-agent') ?? '').startsWith(MOD_UA)

export class MemoCache<T> {
  private readonly saved = new Map<string, { at: number; value: T }>()

  private readonly ttl: number
  private readonly max: number

  constructor(ttl = MOD_CACHE_MS, max = MOD_CACHE_MAX) {
    this.ttl = ttl
    this.max = max
  }

  get(key: string, now = Date.now()): T | undefined {
    const hit = this.saved.get(key)
    if (!hit) return undefined
    if (now - hit.at < this.ttl) return hit.value
    this.saved.delete(key)
    return undefined
  }

  set(key: string, value: T, now = Date.now()) {
    this.saved.delete(key)
    this.saved.set(key, { at: now, value })
    // Самые старые — первыми в Map: убираем их, пока не влезем в предел
    for (const old of this.saved.keys()) {
      if (this.saved.size <= this.max) break
      this.saved.delete(old)
    }
  }

  forget(key: string) {
    this.saved.delete(key)
  }
}
