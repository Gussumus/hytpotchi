/**
 * «Пригласи друга» (ROADMAP 22). Живёт в хабе (Durable Object), рядом с аккаунтами.
 *
 *   POST /api/referral/me              [🔑]                  → вид для «Аккаунтов» (код, приглашённые, награды)
 *   POST /api/referral/enter {code}    [🔑]                  → то же   ввести код друга (первые 7 дней после регистрации)
 *   POST /api/referral/device {device, played} [🔑]          → {pending, rewarded, blocked}
 *        лаунчер сообщает метку компьютера: при входе (played: false) и после первого запуска игры (played: true).
 *        Награда — после первого запуска игры: приглашённому и пригласившему по предмету «за друга», пригласившему
 *        за 3 друзей — ещё «за 3 друзей». Выдаёт index.ts (купленное лежит в KV) — хаб возвращает grants.
 *
 * Админка: referral → {config, stats}, referral/set {config}. Пока предмет «за друга» не выбран — раздел скрыт.
 *
 * Защита от накрутки (IP не храним — решение владельца): метка компьютера — случайная строка, которую
 * лаунчер создаёт один раз; храним только её SHA-256 и первый аккаунт, который с ней пришёл. Награду за
 * приглашение получает только первый аккаунт этого компьютера. Код — только новым аккаунтам (до 7 дней),
 * у одного игрока не больше 20 приглашённых.
 *
 * Хранилище: refc:<КОД> → id владельца, refs:<id> → приглашённые, refdev:<sha256> → id, ref:cfg, ref:stats.
 * В аккаунте: refCode, refBy (кто пригласил), refDone (когда получена награда), refBlocked (компьютер уже был).
 */

export interface ReferralConfig {
  /** Предмет обоим за каждого друга */
  friend: string | null
  /** Предмет пригласившему за 3 друзей */
  three: string | null
}

export const EMPTY_REFERRAL: ReferralConfig = { friend: null, three: null }
export const ENTER_DAYS = 7
export const MAX_INVITED = 20
export const FOR_THREE = 3
const DAY = 86_400_000
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export interface RefStats {
  entered: number
  rewarded: number
  blocked: number
}

interface Invited {
  id: string
  at: number
  done?: number
  blocked?: boolean
}

/** Поля аккаунта, нужные приглашениям (User из hub.ts) */
export interface RefUser {
  id: string
  nick: string
  created: number
  refCode?: string
  refBy?: string
  refDone?: number
  refBlocked?: boolean
}

/** Кому выдать предметы (выдаёт index.ts в KV own:<ник>) */
export interface Grant {
  nick: string
  items: string[]
}

export class RefError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

interface Storage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
}

export interface RefDeps {
  storage: Storage
  now: () => number
  user(id: string): Promise<RefUser | undefined>
  save(user: RefUser): Promise<void>
  banned(user: RefUser): boolean
  /** Сделать друзьями (если ещё нет и есть место) */
  befriend(a: string, b: string): Promise<void>
  notify(userId: string, text: string, from: string): Promise<void>
  sha256(text: string): Promise<string>
}

/** Код как ввёл игрок → вид в хранилище: заглавные, без пробелов и дефисов */
export function cleanCode(raw: unknown): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .slice(0, 16)
}

export function cleanConfig(raw: unknown): ReferralConfig {
  const r = (raw ?? {}) as Record<string, unknown>
  const id = (v: unknown) => (typeof v === 'string' && /^[a-z0-9_]{1,32}$/.test(v) ? v : null)
  return { friend: id(r.friend), three: id(r.three) }
}

export class Referrals {
  private d: RefDeps

  constructor(deps: RefDeps) {
    this.d = deps
  }

  async config(): Promise<ReferralConfig> {
    return (await this.d.storage.get<ReferralConfig>('ref:cfg')) ?? EMPTY_REFERRAL
  }

  async setConfig(raw: unknown): Promise<ReferralConfig> {
    const cfg = cleanConfig(raw)
    await this.d.storage.put('ref:cfg', cfg)
    return cfg
  }

  async stats(): Promise<RefStats> {
    return (await this.d.storage.get<RefStats>('ref:stats')) ?? { entered: 0, rewarded: 0, blocked: 0 }
  }

  private async bump(key: keyof RefStats) {
    const s = await this.stats()
    s[key]++
    await this.d.storage.put('ref:stats', s)
  }

  /** Свой код игрока: создаётся при первом обращении */
  private async codeOf(me: RefUser): Promise<string> {
    if (me.refCode) return me.refCode
    for (let attempt = 0; attempt < 20; attempt++) {
      const bytes = crypto.getRandomValues(new Uint8Array(6))
      const code = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')
      if (await this.d.storage.get(`refc:${code}`)) continue
      await this.d.storage.put(`refc:${code}`, me.id)
      me.refCode = code
      await this.d.save(me)
      return code
    }
    throw new RefError(500, 'Не получилось создать код — попробуйте ещё раз')
  }

  private async invited(id: string): Promise<Invited[]> {
    return (await this.d.storage.get<Invited[]>(`refs:${id}`)) ?? []
  }

  async view(me: RefUser) {
    const cfg = await this.config()
    const enterUntil = me.created + ENTER_DAYS * DAY
    const list = await this.invited(me.id)
    const people = []
    for (const i of list) {
      const u = await this.d.user(i.id)
      if (u) people.push({ nick: u.nick, at: i.at, done: i.done ?? null, blocked: !!i.blocked })
    }
    const inviter = me.refBy ? await this.d.user(me.refBy) : undefined
    return {
      enabled: !!cfg.friend,
      code: cfg.friend ? await this.codeOf(me) : null,
      rewards: cfg,
      forThree: FOR_THREE,
      maxInvited: MAX_INVITED,
      invited: people,
      done: list.filter((i) => i.done).length,
      inviter: inviter?.nick ?? null,
      /** Своя награда: ждёт первого запуска игры / получена / не положена (компьютер уже был) */
      mine: !me.refBy ? null : me.refDone ? 'done' : me.refBlocked ? 'blocked' : 'waiting',
      canEnter: !!cfg.friend && !me.refBy && this.d.now() < enterUntil,
      enterUntil,
    }
  }

  async enter(me: RefUser, raw: unknown) {
    const cfg = await this.config()
    if (!cfg.friend) throw new RefError(409, 'Приглашения сейчас выключены')
    if (me.refBy) throw new RefError(409, 'Вы уже ввели код друга')
    if (this.d.now() >= me.created + ENTER_DAYS * DAY) {
      throw new RefError(409, `Код друга можно ввести только в первые ${ENTER_DAYS} дней после регистрации`)
    }
    const code = cleanCode(raw)
    if (!/^[A-Z0-9]{6}$/.test(code)) throw new RefError(400, 'Код — 6 букв и цифр')
    const ownerId = await this.d.storage.get<string>(`refc:${code}`)
    const inviter = ownerId ? await this.d.user(ownerId) : undefined
    if (!inviter || this.d.banned(inviter)) throw new RefError(404, 'Нет такого кода — проверьте, нет ли опечатки')
    if (inviter.id === me.id) throw new RefError(400, 'Это ваш собственный код — отправьте его другу')
    if (inviter.refBy === me.id) throw new RefError(409, 'Этот игрок сам пришёл по вашему приглашению')
    const list = await this.invited(inviter.id)
    if (list.length >= MAX_INVITED) throw new RefError(409, `У ${inviter.nick} уже ${MAX_INVITED} приглашённых`)
    me.refBy = inviter.id
    await this.d.save(me)
    await this.d.storage.put(`refs:${inviter.id}`, [...list, { id: me.id, at: this.d.now() }])
    await this.bump('entered')
    await this.d.befriend(me.id, inviter.id)
    await this.d.notify(
      inviter.id,
      `${me.nick} ввёл(а) ваш код приглашения. Награда придёт, когда друг первый раз запустит игру`,
      me.nick,
    )
    return this.view(me)
  }

  /**
   * Метка компьютера от лаунчера. played — игра запущена: тогда, если игрок пришёл по коду, выдаём награду.
   * Возвращает и grants — кому выдать предметы (index.ts выдаёт и убирает их из ответа).
   */
  async device(me: RefUser, body: Record<string, unknown>): Promise<{ pending: boolean; rewarded: boolean; blocked: boolean; grants: Grant[] }> {
    const device = String(body.device ?? '')
    if (!/^[0-9a-f]{32,64}$/.test(device)) throw new RefError(400, 'Нет метки компьютера')
    const key = `refdev:${await this.d.sha256(`hytpotchi-device:${device}`)}`
    const first = await this.d.storage.get<string>(key)
    if (!first) await this.d.storage.put(key, me.id)
    const pending = !!me.refBy && !me.refDone && !me.refBlocked
    const none = { pending, rewarded: false, blocked: false, grants: [] as Grant[] }
    if (body.played !== true || !pending || !me.refBy) return none
    const cfg = await this.config()
    // Награды выключили — ждём, пока админ снова выберет предмет
    if (!cfg.friend) return none

    const inviterId = me.refBy
    const list = await this.invited(inviterId)
    const mark = (patch: Partial<Invited>) => list.map((i) => (i.id === me.id ? { ...i, ...patch } : i))

    // На этом компьютере уже был другой аккаунт (в том числе сам пригласивший) — награды нет
    if (first && first !== me.id) {
      me.refBlocked = true
      await this.d.save(me)
      await this.d.storage.put(`refs:${inviterId}`, mark({ blocked: true }))
      await this.bump('blocked')
      return { pending: false, rewarded: false, blocked: true, grants: [] }
    }

    me.refDone = this.d.now()
    await this.d.save(me)
    const next = mark({ done: me.refDone })
    await this.d.storage.put(`refs:${inviterId}`, next)
    await this.bump('rewarded')
    const grants: Grant[] = [{ nick: me.nick, items: [cfg.friend] }]
    const inviter = await this.d.user(inviterId)
    if (inviter && !this.d.banned(inviter)) {
      const done = next.filter((i) => i.done).length
      const items = [cfg.friend]
      const three = !!cfg.three && done >= FOR_THREE
      if (three && cfg.three) items.push(cfg.three)
      grants.push({ nick: inviter.nick, items })
      await this.d.notify(
        inviterId,
        three && done === FOR_THREE
          ? `${me.nick} начал(а) играть — это ваш ${FOR_THREE}-й друг! Награды уже в «Косметике»`
          : `${me.nick} начал(а) играть по вашему приглашению — награда уже в «Косметике»`,
        me.nick,
      )
    }
    return { pending: false, rewarded: true, blocked: false, grants }
  }
}
