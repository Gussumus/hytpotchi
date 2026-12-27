/**
 * Хаб Hytpotchi — один Durable Object на весь сервер: аккаунты, друзья, статусы,
 * приглашения и выдача доступа к туннелю «играть вместе».
 *
 * Аккаунты (POST /api/account/<действие>):
 *   register {nick, password}            → {token, recovery, user}
 *   login    {nick, password}            → {token, user}
 *   recover  {nick, recovery, password}  → {token, recovery, user}   (новый код восстановления)
 *   password {old, password}        [🔑] → {ok}   (остальные сеансы выходят)
 *   logout                          [🔑] → {ok}
 *   me                              [🔑] → {user}
 *   microsoft {mcToken}                  → {token, user, created}   вход лицензией: сервер сам проверяет токен
 *            Minecraft в minecraftservices и находит аккаунт по UUID лицензии или создаёт новый (ник = ник
 *            в игре, без пароля). Ник занят чужим аккаунтом → 409 (решает админ).
 *   link-microsoft {mcToken}        [🔑] → {user}   привязать лицензию к своему аккаунту Hytpotchi. Ник из игры
 *            закрепляется за аккаунтом (если свободен). Автоаккаунт этой лицензии без пароля переезжает сюда.
 *
 * Друзья (POST /api/friends/<действие>, все с токеном 🔑):
 *   sync     {status, activity, host}    → {me, friends, requests, outgoing, invites}
 *   offline                              → {ok}
 *   request  {nick}                      → {ok, accepted}
 *   respond  {id, accept}                → {ok}
 *   remove   {id}                        → {ok}
 *   invite   {to, address?, instance, note} → {ok}
 *   dismiss  {id}                        → {ok}
 *   join     {id}                        → {hostId, ticket, direct?, via?}   (вход в мир друга)
 *            direct — адрес хозяина из интернета (проброс UPnP), via — релей в России {url, ticket}
 *   punch        {id, addr}              → {nonce, key}    гость: «пробить NAT» к миру друга, addr — свой UDP-адрес (STUN)
 *   punch/poll                          → {punches: [{nonce, addr, key}]}   хозяин: кто хочет войти
 *   punch/answer {nonce, addr, cert}    → {ok}            хозяин: свой UDP-адрес и отпечаток сертификата QUIC
 *   punch/wait   {nonce}                → {answer: {addr, cert} | null}     гость: ответ хозяина
 *   pack     {pack}                      → {hash}   (опись модов сборки хозяина, до 1 МБ)
 *   pack/get {id}                        → {pack, hash}   (опись сборки друга — только друзьям)
 *   cf/fingerprints {fingerprints}       → {enabled, matches}   (моды на CurseForge по murmur2)
 *
 * Ник уникален без учёта регистра и совпадает с ником в игре — поэтому скины
 * других игроков не путаются. Пароль хранится как PBKDF2-SHA256 (100 000 итераций, соль),
 * токены и код восстановления — только как SHA-256.
 */

import { signRelay } from './relaytoken.ts'
import { verifyNameProof, verifyProof } from './mojangproof.ts'
import { Inbox, type NoticeKind } from './inbox.ts'
import { Referrals, RefError } from './referral.ts'
import { Smm, SmmError } from './smm.ts'
import { Ratings, RateError } from './rate.ts'
import { Shots, ShotError } from './shots.ts'
import { matchesHistory,type ProfileEntry } from './profile-history.ts'
import {createAward,type Award} from './profile-awards.ts'
import { cleanArt,giftItems } from './profile-custom.ts'
import { calendar,type Season } from './season.ts'
import { checkIn, recordGame, social } from './profile-social.ts'

/** Сколько прошлых обращений показывать игроку */
const MAX_HISTORY = 20
import { cleanFingerprints, lookupFingerprints, type CfMatch } from './curseforge.ts'
import { AdminStore, MAX_MESSAGE, STAFF_LISTS, type JoinPath, type JournalEntry, type StaffList } from './admin.ts'
import type { HolidayConfig } from './holiday.ts'
import { EMPTY_MONITOR, type MonitorState } from './monitor.ts'
import type { SalesConfig } from './sales.ts'
import { ledgerRow } from './money.ts'
import { ServerError, Servers, type PingResult } from './servers.ts'
import { Picks } from './picks.ts'
import { EventError, Events } from './events.ts'
import { ThemeError, Themes } from './themes.ts'
import { MakerError, Makers, type MakerShare } from './makers.ts'
import { MODELER_PERCENT, OrderError, Orders } from './orders.ts'
import { PayClaims } from './payclaim.ts'
import { Chat, CHAT_PREFIX, ChatError } from './chat.ts'
import { MAX_PACK as MAX_SHARE, Packs, PacksError } from './packs.ts'
import { PollError, Polls } from './polls.ts'
import { changeWallet,coinHistory,type WalletRequest } from './wallet.ts'
import { PlusIndex } from './plusindex.ts'

export interface StorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
  /** Все записи с префиксом (для ежедневной копии); у Durable Object есть всегда */
  list?(options: { prefix?: string }): Promise<Map<string, unknown>>
}

/** Доступ к туннелям: хаб сообщает им секреты хозяина и билеты гостей */
export interface TunnelControl {
  init(hostId: string, secretHash: string): Promise<void>
  allow(hostId: string, ticketHash: string, expires: number): Promise<void>
  close(hostId: string): Promise<void>
}

export interface User {
  id: string
  nick: string
  passHash: string
  salt: string
  recoveryHash: string
  created: number
  /** UUID привязанной лицензии Minecraft (без дефисов) */
  ms?: string
  /** Аккаунт создан входом через лицензию и пароля ещё нет */
  msAuto?: boolean
  /** Дополнительные ники, закреплённые за аккаунтом (ник лицензии, если он отличается) */
  aliases?: string[]
  /** Блокировка (ROADMAP 8): нельзя войти, токены не работают, купленное остаётся */
  ban?: Ban
  /** «Пригласи друга» (referral.ts): свой код, кто пригласил, когда получена награда, компьютер уже был */
  refCode?: string
  refBy?: string
  refDone?: number
  refBlocked?: boolean
  /** Код блогера (smm.ts, ROADMAP 31): id блогера и когда введён */
  promoBy?: string
  promoAt?: number
  promoReward?: string
}

export interface Ban {
  reason: string
  /** До какого момента (мс); null — навсегда */
  until: number | null
  by: string
  at: number
}

/** Блокировка ещё действует */
export function banActive(ban: Ban | undefined, now: number): ban is Ban {
  return !!ban && (ban.until === null || ban.until > now)
}

/** Что увидит игрок при входе: причина, срок и куда обжаловать */
export function banMessage(ban: Ban): string {
  const until =
    ban.until === null
      ? 'навсегда'
      : `до ${new Date(ban.until).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })} (МСК)`
  return `Аккаунт заблокирован ${until}. Причина: ${ban.reason}. Не согласны — напишите в поддержку лаунчера.`
}

/** Профиль Minecraft: UUID без дефисов и ник */
export interface McProfile {
  id: string
  name: string
}

/** Проверка лицензии через Mojang; в тестах подменяется */
export interface Mojang {
  /** Профиль по токену Minecraft; null — токен недействителен или игры нет */
  profile(mcToken: string): Promise<McProfile | null>
  /** Профиль лицензии по нику; null — такого нет */
  byName(nick: string): Promise<McProfile | null>
}

export const realMojang: Mojang = {
  async profile(mcToken) {
    const res = await fetch('https://api.minecraftservices.com/minecraft/profile', {
      headers: { authorization: `Bearer ${mcToken}` },
    })
    // Страница блокировки Cloudflare вместо ответа Mojang: с Cloudflare Workers проверить нельзя
    // (так с 2026-12) — проверяет релей по просьбе лаунчера (mojangproof.ts)
    if (res.status === 403 && (res.headers.get('content-type') ?? '').includes('text/html')) {
      console.error('Mojang: запрос с Cloudflare заблокирован')
      throw new HttpError(
        502,
        'Проверить лицензию не получилось: Mojang не отвечает серверу Hytpotchi. Обновите лаунчер до последней версии; если уже обновлён — попробуйте через пару минут',
      )
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) return null
    if (!res.ok) throw new HttpError(502, 'Сервис Minecraft недоступен — попробуйте позже')
    return cleanProfile(await res.json())
  },
  async byName(nick) {
    const res = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(nick)}`)
    if (res.status === 204 || res.status === 404) return null
    if (res.status === 403 && (res.headers.get('content-type') ?? '').includes('text/html')) {
      throw new HttpError(502, 'Mojang не отвечает серверу Hytpotchi — обновите лаунчер: он спросит лицензию через релей')
    }
    if (!res.ok) throw new HttpError(502, 'Сервис Mojang недоступен — попробуйте позже')
    return cleanProfile(await res.json())
  },
}

function cleanProfile(raw: unknown): McProfile | null {
  const p = raw as { id?: unknown; name?: unknown } | null
  const id = String(p?.id ?? '').replace(/-/g, '').toLowerCase()
  const name = String(p?.name ?? '')
  return /^[0-9a-f]{32}$/.test(id) && NICK_RE.test(name) ? { id, name } : null
}

export type Status = 'online' | 'busy' | 'invisible'

export interface Activity {
  since?: number
  instance: string
  mc: string
  loader: string | null
  server?: string | null
}

/** Мир, открытый для друзей: адрес (e4mc) или туннель через лаунчер (relay) */
export interface Host {
  address?: string | null
  relay?: boolean
  world?: string | null
  mc: string
  loader: string | null
  /** Хеш описи сборки (загружена через pack) — друг поставит ту же сборку */
  pack?: string | null
  /** Сколько модов в сборке хозяина */
  mods?: number | null
  /** Прямой адрес мира из интернета (ip:порт, проброшен UPnP) — отдаётся только в join */
  direct?: string | null
}

interface Presence {
  status: Status
  activity: Activity | null
  host: Host | null
  /** Туннель хозяина (только для владельца — друзьям не отдаётся) */
  relay?: { hostId: string; secret: string } | null
  lastSeen: number
}

/** Заявка гостя на прямое соединение с хозяином мира */
interface Punch {
  nonce: string
  /** Ключ, которым гость подтверждает каждое соединение хозяину */
  key: string
  guest: string
  host: string
  addr: string
  at: number
  answer: { addr: string; cert: string } | null
}

/** Во входящих from — кто прислал; в исходящих from — кому отправлена */
interface FriendRequest {
  from: string
  at: number
}

export interface Invite {
  id: string
  from: string
  at: number
  address: string | null
  relay: boolean
  instance: { name: string; mc: string; loader: string | null } | null
  /** Хеш описи сборки хозяина на момент приглашения */
  pack: string | null
  note: string | null
}

const ONLINE_MS = 150_000
const PERSIST_MS = 120_000
const INVITE_TTL = 15 * 60_000
const TICKET_TTL = 5 * 60_000
/** Сколько мир ждёт проверки вошедшего игрока (join → hasJoined) */
const JOIN_TTL = 30_000
/** Сколько ждать хозяина при пробитии NAT */
const PUNCH_TTL = 30_000
const MAX_PUNCHES = 200
/** Пропуск хозяина на релее; хаб продлевает его при каждой синхронизации */
const HOST_PASS_TTL = 12 * 60 * 60_000
const MAX_FRIENDS = 200
const MAX_REQUESTS = 50
const MAX_INVITES = 20
const MAX_SESSIONS = 10
const MAX_PACK = 1024 * 1024
const MAX_BODY = 8192
const LOCK_AFTER = 5
const LOCK_MS = 5 * 60_000
const PBKDF2_ITERATIONS = 100_000
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const NICK_RE = /^[A-Za-z0-9_]{3,16}$/

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

function recoveryCode(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  const s = [...b].map((x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('')
  return s.match(/.{4}/g)!.join('-')
}

const normRecovery = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

async function hashPassword(password: string, saltHex: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)))
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256)
  return toHex(bits)
}

/** Сравнение без утечки по времени */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function cleanNick(raw: unknown): string {
  const nick = String(raw ?? '').trim()
  if (!NICK_RE.test(nick)) throw new HttpError(400, 'Ник: 3–16 символов — латиница, цифры и _ (как в Minecraft)')
  return nick
}

function cleanPassword(raw: unknown): string {
  const p = String(raw ?? '')
  if (p.length < 8) throw new HttpError(400, 'Пароль — минимум 8 символов')
  if (p.length > 128) throw new HttpError(400, 'Пароль слишком длинный')
  return p
}

function str(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  return s ? s.slice(0, max) : null
}

/** Адрес сервера: host или host:port, без схемы и пробелов */
function cleanAddress(raw: unknown): string {
  const a = str(raw, 255)
  if (!a || !/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(a)) throw new HttpError(400, 'Некорректный адрес мира')
  return a
}

function cleanActivity(raw: unknown): Activity | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const mc = str(r.mc, 32)
  if (!mc) return null
  return { instance: str(r.instance, 64) ?? 'Minecraft', mc, loader: str(r.loader, 16), server: str(r.server, 255) }
}

/** Публичный IPv4 и порт: друг будет подключаться к нему напрямую, поэтому никаких локальных адресов */
export function cleanDirect(raw: unknown, minPort = 1024): string | null {
  const a = str(raw, 32)
  const m = a ? /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(a) : null
  if (!m) return null
  const [o1, o2, o3, o4, port] = m.slice(1).map(Number)
  if ([o1, o2, o3, o4].some((o) => o > 255) || port < minPort || port > 65535) return null
  const local =
    o1 === 0 || o1 === 10 || o1 === 127 || o1 >= 224 ||
    (o1 === 100 && o2 >= 64 && o2 < 128) || // CGNAT
    (o1 === 169 && o2 === 254) ||
    (o1 === 172 && o2 >= 16 && o2 < 32) ||
    (o1 === 192 && o2 === 168) ||
    (o1 === 192 && o2 === 0 && o3 === 0) ||
    (o1 === 198 && (o2 === 18 || o2 === 19))
  return local ? null : `${o1}.${o2}.${o3}.${o4}:${port}`
}

/** Внешний релей (сервер в России): адрес для лаунчеров и ключ подписи пропусков */
export interface RelayVia {
  url: string
  key: string
}

function cleanHost(raw: unknown): Host | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const mc = str(r.mc, 32)
  if (!mc) return null
  const pack = typeof r.pack === 'string' && /^[0-9a-f]{64}$/.test(r.pack) ? r.pack : null
  const mods = typeof r.mods === 'number' && r.mods >= 0 && r.mods < 10_000 ? Math.floor(r.mods) : null
  const base = { world: str(r.world, 64), mc, loader: str(r.loader, 16), pack, mods }
  if (r.relay === true) return { ...base, relay: true, address: null, direct: cleanDirect(r.direct) }
  try {
    return { ...base, relay: false, address: cleanAddress(r.address) }
  } catch {
    return null
  }
}

export class Hub {
  /** Свежие статусы в памяти (между записями в хранилище) */
  private presence = new Map<string, Presence>()
  /** Входы в миры через authlib-injector (serverId → ник): живут секунды, только в памяти */
  private joins = new Map<string, { nick: string; at: number }>()
  /** Пробитие NAT: заявки гостей живут секунды, поэтому только в памяти */
  private punches = new Map<string, Punch>()
  private storage: StorageLike
  private tunnels: TunnelControl | null
  private now: () => number
  private via: RelayVia | null
  /** Поиск модов на CurseForge (ключ API на сервере); null — не настроен */
  private curseforge: ((fingerprints: number[]) => Promise<CfMatch[]>) | null
  /** Проверка лицензий Minecraft */
  private mojang: Mojang
  /** Админка: админы, объявление, вылеты, статистика */
  admin: AdminStore
  /** Уведомления игроков (колокольчик, ROADMAP 32) */
  inbox: Inbox
  /** «Пригласи друга» (ROADMAP 22) */
  referrals: Referrals
  /** SMM-посты и блогеры (ROADMAP 31) */
  smm: Smm
  ratings: Ratings
  shots: Shots
  /** Партнёрские серверы (ROADMAP 16, 34, 38) */
  servers: Servers
  /** «Рекомендуем» на «Главной» (ROADMAP 12) */
  picks: Picks
  /** События и объявления по расписанию (ROADMAP 37, 6) */
  events: Events
  /** Платные темы лаунчера (ROADMAP 20, 36) */
  themes: Themes
  /** 3D-модельеры: процент с продаж и выплаты */
  makers: Makers
  orders: Orders
  /** Чат с друзьями (ROADMAP 8) */
  chat: Chat
  /** Описи сборок (packs.ts): работает только в экземпляре «packs» */
  packs: Packs
  /** Опросы (ROADMAP 49) */
  polls: Polls
  /** Счёт начисляют один раз (payclaim.ts, аудит 1.1) */
  payClaims: PayClaims
  /** Подписчики Plus: по записи на ник (plusindex.ts, аудит 1.2) */
  plusIndex: PlusIndex

  constructor(
    storage: StorageLike,
    tunnels: TunnelControl | null,
    now: () => number = Date.now,
    via: RelayVia | null = null,
    curseforge: ((fingerprints: number[]) => Promise<CfMatch[]>) | null = null,
    mojang: Mojang = realMojang,
  ) {
    this.storage = storage
    this.tunnels = tunnels
    this.now = now
    this.via = via
    this.curseforge = curseforge
    this.mojang = mojang
    this.admin = new AdminStore(storage, now)
    this.inbox = new Inbox(storage, now)
    this.servers = new Servers(storage, now)
    this.picks = new Picks(storage)
    this.events = new Events(storage, now)
    this.themes = new Themes(storage, now)
    this.makers = new Makers(storage, now)
    this.orders = new Orders(storage, now)
    this.payClaims = new PayClaims(storage, now)
    this.packs = new Packs(storage, now)
    this.chat = new Chat({ storage, now, isFriend: (a, b) => this.isFriend(a, b) })
    this.polls = new Polls(storage, now)
    this.plusIndex = new PlusIndex(storage)
    this.referrals = new Referrals({
      storage,
      now,
      user: (id) => this.user(id),
      save: (u) => storage.put(`acc:${u.id}`, u),
      banned: (u) => banActive((u as User).ban, this.now()),
      befriend: async (a, b) => {
        if (await this.isFriend(a, b)) return
        if ((await this.list<string>(`f:${a}`)).length >= MAX_FRIENDS) return
        if ((await this.list<string>(`f:${b}`)).length >= MAX_FRIENDS) return
        await this.dropRequest(a, b)
        await this.dropRequest(b, a)
        await this.link(a, b)
      },
      notify: (id, text, from) => this.inbox.add(id, 'gift', text, from),
      sha256: sha256Hex,
    })
    this.smm = new Smm({
      storage,
      now,
      user: (id) => this.user(id),
      userByNick: (nick) => this.userByNick(nick),
      save: (u) => storage.put(`acc:${u.id}`, u),
      banned: (u) => banActive((u as User).ban, this.now()),
      notify: (id, text, from) => this.inbox.add(id, 'smm', text, from),
    })
    this.ratings = new Ratings({ storage, now })
    this.shots = new Shots({
      storage,
      now,
      isFriend: (a, b) => this.isFriend(a, b),
      report: async (me, text) => !!(await this.admin.playerMessage(me.id, me.nick, text, null)),
      notify: (id, text) => this.inbox.add(id, 'support', text, 'Hytpotchi'),
      nickOf: async (id) => (await this.user(id))?.nick ?? null,
    })
  }

  /** Игроки для статистики: всего, новые за неделю, были за сутки, в сети сейчас */
  private async playerStats() {
    const list = (this.storage as { list?: (o: { prefix: string }) => Promise<Map<string, unknown>> }).list
    const now = this.now()
    let total: number | null = null
    let week: number | null = null
    let day: number | null = null
    if (list) {
      const accounts = await list.call(this.storage, { prefix: 'acc:' })
      total = accounts.size
      week = [...accounts.values()].filter((u) => now - ((u as User).created ?? 0) < 7 * 86_400_000).length
      const seen = await list.call(this.storage, { prefix: 'p:' })
      day = [...seen.values()].filter((p) => now - ((p as Presence).lastSeen ?? 0) < 86_400_000).length
    }
    const online = [...this.presence.values()].filter((p) => now - p.lastSeen < ONLINE_MS).length
    return { total, week, day, online }
  }

  /** Карточка игрока для админки */
  private async playerInfo(nick: string) {
    const user = await this.userByNick(nick)
    if (!user) return { registered: false }
    const p = await this.presenceOf(user.id)
    return {
      registered: true,
      nick: user.nick,
      created: user.created,
      lastSeen: p?.lastSeen ?? null,
      online: !!p && this.now() - p.lastSeen < ONLINE_MS,
      friends: (await this.list<string>(`f:${user.id}`)).length,
      microsoft: !!user.ms,
      password: !!user.passHash,
      aliases: user.aliases ?? [],
      ban: banActive(user.ban, this.now()) ? user.ban : null,
    }
  }

  /**
   * Админ: заблокировать аккаунт. Ни один запрос с его токеном не проходит, из «в сети» пропадает,
   * купленное остаётся.
   * Сотрудников (админ, поддержка, модельер) блокирует только владелец.
   */
  private async adminBan(nick: string, body: Record<string, unknown>) {
    const user = await this.userByNick(nick)
    if (!user) throw new HttpError(404, 'Такого игрока нет в Hytpotchi')
    const reason = String(body.reason ?? '').trim().slice(0, 300)
    if (reason.length < 3) throw new HttpError(400, 'Напишите причину — игрок её увидит')
    const until = body.until === null || body.until === undefined ? null : Number(body.until)
    if (until !== null && !(Number.isFinite(until) && until > this.now())) throw new HttpError(400, 'Срок блокировки уже прошёл')
    if (!body.byOwner) {
      for (const role of STAFF_LISTS) {
        if ((await this.admin.roleList(role)).includes(user.nick.toLowerCase())) {
          throw new HttpError(403, 'Сотрудника может заблокировать только владелец')
        }
      }
    }
    user.ban = { reason, until, by: String(body.by ?? '').slice(0, 32), at: this.now() }
    await this.storage.put(`acc:${user.id}`, user)
    // Сеансы не удаляем: auth() и так отказывает на каждом запросе, а с токеном игрок может
    // написать в поддержку и обжаловать (supportUser пускает заблокированных)
    await this.offline(user)
    return await this.playerInfo(user.nick)
  }

  private async adminUnban(nick: string) {
    const user = await this.userByNick(nick)
    if (!user) throw new HttpError(404, 'Такого игрока нет в Hytpotchi')
    delete user.ban
    await this.storage.put(`acc:${user.id}`, user)
    return await this.playerInfo(user.nick)
  }

  /**
   * Админ: отдать аккаунт с ником `nick` лицензии с тем же ником (игрок доказал админу, что аккаунт его).
   * Следующий вход этой лицензией попадёт в этот аккаунт.
   */
  private async adminLinkMicrosoft(nick: string, proof: unknown) {
    const user = await this.userByNick(nick)
    if (!user) throw new HttpError(404, 'Такого игрока нет в Hytpotchi')
    let profile: McProfile | null
    if (proof && this.via) {
      // Mojang не отвечает Cloudflare: лицензию по нику нашёл релей, лаунчер админа принёс его подпись
      profile = await verifyNameProof(this.via.key, proof, this.now())
      if (!profile) throw new HttpError(400, 'Подтверждение лицензии не подошло — попробуйте ещё раз')
      if (profile.name.toLowerCase() !== nick.toLowerCase()) throw new HttpError(400, `Лицензия ${profile.name} не совпадает с ником ${nick}`)
    } else if (proof === null) {
      throw new HttpError(404, `Лицензии с ником ${nick} нет`)
    } else {
      profile = await this.mojang.byName(nick)
    }
    if (!profile) throw new HttpError(404, `Лицензии с ником ${nick} нет`)
    await this.attachMicrosoft(user, profile)
    return await this.playerInfo(nick)
  }

  /**
   * Админ: переименовать аккаунт (ник чужой — освободить его для лицензии).
   * Данные под ником в KV (скин, плащ, косметика, покупки) переносит воркер.
   */
  private async adminRename(nick: string, to: string) {
    const user = await this.userByNick(nick)
    if (!user || user.nick.toLowerCase() !== nick.toLowerCase()) throw new HttpError(404, 'Такого игрока нет в Hytpotchi')
    const toKey = `nick:${to.toLowerCase()}`
    const taken = await this.storage.get<string>(toKey)
    if (taken && taken !== user.id) throw new HttpError(409, `Ник ${to} уже занят`)
    await this.storage.put(toKey, user.id)
    if (nick.toLowerCase() !== to.toLowerCase()) await this.storage.delete(`nick:${nick.toLowerCase()}`)
    user.nick = to
    user.aliases = (user.aliases ?? []).filter((a) => a.toLowerCase() !== to.toLowerCase())
    await this.storage.put(`acc:${user.id}`, user)
    // Роли (админ, поддержка, модельер) и переписка поддержки записаны по нику — переносим на новый
    for (const role of STAFF_LISTS) {
      const list = await this.admin.roleList(role)
      if (list.includes(nick.toLowerCase())) {
        await this.admin.setRoleList(role, list.map((a) => (a === nick.toLowerCase() ? to.toLowerCase() : a)))
      }
    }
    const thread = await this.admin.thread(user.id)
    if (thread) await this.storage.put(`sup:${user.id}`, { ...thread, nick: to })
    const blogger = await this.smm.blogger(user.id)
    if (blogger) await this.storage.put(`smm:pr:${user.id}`, { ...blogger, nick: to })
    return { from: nick, to: user.nick }
  }

  /**
   * Кто пишет в поддержку: аккаунт Hytpotchi по токену, а без него — лицензия по токену Minecraft
   * (ник лицензии занят, аккаунта Hytpotchi нет — иначе ему не к кому обратиться).
   */
  private async supportUser(token: string | null, body: Record<string, unknown>): Promise<{ id: string; nick: string }> {
    if (token || !body.mcToken) return (await this.authAny(token)).user
    const profile = await this.verifiedProfile(body)
    const id = await this.storage.get<string>(`ms:${profile.id}`)
    const linked = id ? await this.user(id) : undefined
    if (linked) return linked
    return { id: `ms-${profile.id}`, nick: profile.name }
  }

  /** Внутренние запросы воркера для админки: /internal/admin/<действие> */
  private async adminOp(op: string, body: Record<string, unknown>, ip: string, token: string | null) {
    switch (op) {
      case 'admins':
        return { admins: await this.admin.admins() }
      case 'admins/set':
        return { admins: await this.admin.setAdmins(Array.isArray(body.admins) ? body.admins : []) }
      case 'roles':
        return await this.admin.roles()
      case 'roles/set': {
        const role = STAFF_LISTS.find((r) => r === body.role) as StaffList | undefined
        if (!role) throw new HttpError(400, 'Нет такой роли')
        const list = await this.admin.setRoleList(role, Array.isArray(body.list) ? body.list : [], String(body.by ?? ''))
        if (role === 'promoters') await this.smm.syncBloggers(list, String(body.by ?? ''))
        return await this.admin.roles()
      }
      case 'support/status': {
        // Игрок: сколько админов в сети и его переписка (прочитанная)
        const me = await this.supportUser(token, body)
        let online = 0
        for (const nick of Array.isArray(body.admins) ? body.admins.map(String) : []) {
          const u = await this.userByNick(nick).catch(() => undefined)
          const p = u ? await this.presenceOf(u.id) : null
          if (p && p.status !== 'invisible' && this.now() - p.lastSeen < ONLINE_MS) online++
        }
        const block = await this.admin.block(me.id)
        return {
          adminsOnline: online,
          thread: await this.admin.markRead(me.id, 'player'),
          blocked: block ? { until: block.until, reason: block.reason } : null,
        }
      }
      // Игрок: свои прошлые (решённые и закрытые) обращения, новые первыми — только чтение (ROADMAP 37)
      case 'support/history': {
        const me = await this.supportUser(token, body)
        const tickets = []
        for (const row of (await this.admin.archive({ userId: me.id })).slice(0, MAX_HISTORY)) {
          const t = await this.admin.archived(row.id)
          if (t) tickets.push({ id: t.id, status: t.status, at: t.at, messages: t.messages })
        }
        return { tickets }
      }
      case 'support/send': {
        const me = await this.supportUser(token, body)
        const block = await this.admin.block(me.id)
        if (block) {
          const until = block.until === null ? 'навсегда' : `до ${new Date(block.until + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')} (МСК)`
          throw new HttpError(403, `Вам запрещено писать в поддержку ${until}${block.reason ? `. Причина: ${block.reason}` : ''}`)
        }
        const text = String(body.text ?? '').trim().slice(0, MAX_MESSAGE)
        if (!text) throw new HttpError(400, 'Напишите сообщение')
        const crashId = typeof body.crashId === 'string' && /^[0-9a-z]{6,24}$/.test(body.crashId) ? body.crashId : null
        const thread = await this.admin.playerMessage(me.id, me.nick, text, crashId)
        if (!thread) throw new HttpError(429, 'Слишком много сообщений — подождите немного')
        return { thread }
      }
      case 'support/threads':
        return { threads: await this.admin.threads() }
      case 'support/thread': {
        const userId = String(body.userId ?? '')
        const thread = await this.admin.markRead(userId, 'admin')
        if (!thread) throw new HttpError(404, 'Переписка не найдена')
        // Блокировка и прошлые обращения этого игрока — рядом с перепиской
        return { thread, block: await this.admin.block(userId), history: await this.admin.archive({ userId }) }
      }
      case 'support/escalate': {
        const thread = await this.admin.escalate(String(body.userId ?? ''), body.on !== false, String(body.by ?? ''))
        if (!thread) throw new HttpError(404, 'Открытого обращения нет')
        return { thread }
      }
      case 'support/close': {
        const status = body.status === 'closed' ? 'closed' : 'resolved'
        const ticket = await this.admin.closeTicket(String(body.userId ?? ''), status, String(body.by ?? ''))
        if (!ticket) throw new HttpError(404, 'Открытого обращения нет')
        return { ticket }
      }
      case 'support/archive':
        return {
          tickets: await this.admin.archive({
            status: body.status === 'resolved' || body.status === 'closed' ? body.status : undefined,
            userId: typeof body.userId === 'string' ? body.userId : undefined,
          }),
        }
      case 'support/archived': {
        const ticket = await this.admin.archived(String(body.id ?? ''))
        if (!ticket) throw new HttpError(404, 'Обращение не найдено')
        return { ticket }
      }
      case 'support/block': {
        const userId = String(body.userId ?? '')
        if (!(await this.admin.thread(userId))) throw new HttpError(404, 'Такой переписки нет')
        if (body.on === false) return { block: await this.admin.setBlock(userId, false) }
        const days = body.days === null || body.days === undefined ? null : Number(body.days)
        if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 365)) throw new HttpError(400, 'Срок — от 1 до 365 дней или навсегда')
        return { block: await this.admin.setBlock(userId, { days, reason: String(body.reason ?? ''), by: String(body.by ?? '') }) }
      }
      case 'support/reply': {
        const text = String(body.text ?? '').trim().slice(0, MAX_MESSAGE)
        if (!text) throw new HttpError(400, 'Напишите ответ')
        const thread = await this.admin.adminReply(String(body.userId ?? ''), String(body.by ?? ''), text)
        if (!thread) throw new HttpError(404, 'Переписка не найдена')
        // Лицензия без аккаунта (ms-<uuid>) уведомлений не получает — ответ увидит в окне поддержки
        if (!String(body.userId).startsWith('ms-')) await this.inbox.add(String(body.userId), 'support', `Поддержка ответила: ${text}`)
        return { thread }
      }
      case 'sales':
        return { config: await this.admin.salesConfig() }
      // Админка в Telegram (tgadmin.ts): коды привязки, привязки и сеансы — только ключи tg*,
      // exp — когда запись перестаёт действовать (мс)
      case 'tg/get': {
        const key = String(body.key ?? '')
        if (!key.startsWith('tg')) throw new HttpError(400, 'Не тот ключ')
        const rec = await this.storage.get<{ v: unknown; exp: number | null }>(key)
        if (rec && rec.exp !== null && rec.exp <= this.now()) {
          await this.storage.delete(key)
          return { value: null }
        }
        return { value: rec?.v ?? null }
      }
      case 'tg/put': {
        const key = String(body.key ?? '')
        if (!key.startsWith('tg')) throw new HttpError(400, 'Не тот ключ')
        const ttl = typeof body.ttl === 'number' ? body.ttl : null
        await this.storage.put(key, { v: body.value, exp: ttl === null ? null : this.now() + ttl })
        return { ok: true }
      }
      case 'tg/delete': {
        const key = String(body.key ?? '')
        if (!key.startsWith('tg')) throw new HttpError(400, 'Не тот ключ')
        await this.storage.delete(key)
        return { ok: true }
      }
      case 'journal/add':
        await this.admin.addJournal(body.entry as JournalEntry)
        return { ok: true }
      case 'journal':
        return await this.admin.journal(Number(body.limit) || 100, typeof body.before === 'number' ? body.before : undefined)
      case 'backup/dump': {
        // Ежедневная копия (backup.ts): всё хранилище хаба
        if (!this.storage.list) throw new HttpError(501, 'Хранилище не умеет выдавать список')
        // Личная переписка друзей (chat.ts) в копию не попадает
        return { entries: Object.fromEntries([...(await this.storage.list({ prefix: '' }))].filter(([key]) => !key.startsWith(CHAT_PREFIX))) }
      }
      case 'monitor':
        return { state: { ...EMPTY_MONITOR, ...(await this.storage.get<MonitorState>('monitor')) } }
      case 'monitor/set':
        await this.storage.put('monitor', body.state)
        return { state: body.state }
      case 'referral':
        return { config: await this.referrals.config(), stats: await this.referrals.stats() }
      case 'referral/set':
        return { config: await this.referrals.setConfig(body.config), stats: await this.referrals.stats() }
      case 'holiday':
        return { config: await this.admin.holidayConfig() }
      case 'holiday/set':
        return { config: await this.admin.setHolidayConfig(body.config as HolidayConfig) }
      case 'sales/set':
        return { config: await this.admin.setSalesConfig(body.config as SalesConfig) }
      // Объявления: очередь по расписанию (events.ts, ROADMAP 6); at — начало (по нему лаунчер помнит «скрыто»)
      case 'announce': {
        const a = await this.events.current()
        return { announcement: a ? { text: a.text, by: a.by, at: a.start } : null }
      }
      case 'announce/set': {
        // Старая кнопка: заменить то, что идёт сейчас (пустой текст — убрать)
        await this.events.endCurrent()
        const text = String(body.text ?? '').trim()
        if (!text) return { announcement: null }
        const a = await this.events.addAnnouncement(text, String(body.by ?? ''))
        await this.inbox.addAll('announce', a.text)
        return { announcement: { text: a.text, by: a.by, at: a.start } }
      }
      case 'announce/queue':
        return { queue: await this.events.queue() }
      case 'announce/add': {
        const a = await this.events.addAnnouncement(body.text, String(body.by ?? ''), body.start, body.end)
        if (a.sent) await this.inbox.addAll('announce', a.text)
        return { announcement: a, queue: await this.events.queue() }
      }
      case 'announce/remove':
        await this.events.removeAnnouncement(String(body.id ?? ''))
        return { queue: await this.events.queue() }
      // Крон: начавшиеся объявления — в колокольчик; воркер делает автопост
      case 'announce/due': {
        const due = await this.events.dueAnnouncements()
        for (const a of due) await this.inbox.addAll('announce', a.text)
        return { due }
      }
      // Темы (ROADMAP 20, 36): права проверяет воркер
      case 'themes/all':
        return { themes: await this.themes.all(), designers: await this.themes.designers() }
      case 'themes/published':
        return { themes: await this.themes.published() }
      case 'themes/get':
        return { theme: await this.themes.get(String(body.id ?? '')) }
      case 'themes/save':
        return { theme: await this.themes.save((body.theme ?? {}) as Record<string, unknown>, body.by as { nick: string; staff: boolean }) }
      case 'themes/bg-set':
        return { theme: await this.themes.setBg(String(body.id ?? ''), (body.bg ?? null) as { mime: string; parts: number; size: number } | null) }
      case 'themes/submit':
        return { theme: await this.themes.submit(String(body.id ?? ''), String(body.nick ?? '')) }
      case 'themes/publish':
        return { theme: await this.themes.publish(String(body.id ?? ''), body.price, String(body.by ?? '')) }
      case 'themes/reject':
        return { theme: await this.themes.reject(String(body.id ?? ''), body.note) }
      case 'themes/unpublish':
        return { theme: await this.themes.unpublish(String(body.id ?? '')) }
      case 'themes/remove':
        return { theme: await this.themes.remove(String(body.id ?? ''), body.by as { nick: string; staff: boolean }) }
      case 'themes/designers':
        return { designers: await this.themes.designers() }
      case 'themes/percent':
        return { designer: await this.themes.setPercent(String(body.nick ?? ''), body.percent) }
      // Личные заказы 3D-косметики (orders.ts)
      case 'orders': {
        const orders = await this.orders.list()
        for (const o of orders) o.nick = (await this.user(o.userId))?.nick ?? o.nick
        return { orders }
      }
      case 'orders/staff':
        return { order: await this.orders.staff(body.id, body.action, body) }
      case 'orders/deliverable': {
        const order = await this.orders.deliverable(body.id)
        return { order: { ...order, nick: (await this.user(order.userId))?.nick ?? order.nick } }
      }
      case 'orders/done': {
        const order = await this.orders.done(body.id, String(body.item ?? ''))
        await this.makers.order(`custom:${order.id}`, String(body.modeler ?? ''), order.paid, MODELER_PERCENT)
        return { order }
      }
      case 'makers':
        return { makers: await this.makers.list() }
      case 'makers/percent':
        return { maker: await this.makers.setPercent(String(body.nick ?? ''), body.percent) }
      case 'makers/payout':
        return { maker: await this.makers.payout(String(body.nick ?? ''), body.sum, body.note, String(body.by ?? '')) }
      case 'themes/payout':
        return { designer: await this.themes.payout(String(body.nick ?? ''), body.sum, body.note, String(body.by ?? '')) }
      case 'chat/purge':
        return await this.chat.purge()
      // Опросы (ROADMAP 49): права проверяет воркер
      case 'polls':
        return { polls: await this.polls.list() }
      case 'polls/save':
        return { polls: await this.polls.save(body, String(body.by ?? '')) }
      case 'polls/close':
        return { polls: await this.polls.close(body.id) }
      case 'polls/remove':
        return { polls: await this.polls.remove(body.id) }
      // События (ROADMAP 37): права проверяет воркер
      case 'events/all':
        return { events: await this.events.all(), prizes: await this.events.prizes(), trusted: await this.events.trusted() }
      case 'events/upcoming':
        return { events: await this.events.upcoming() }
      case 'events/get':
        return { event: await this.events.get(String(body.id ?? '')) }
      case 'events/save':
        return { event: await this.events.save((body.event ?? {}) as Record<string, unknown>, body.by as { nick: string; name: string; staff: boolean }, await this.events.prizes()) }
      case 'events/submit':
        return { event: await this.events.submit(String(body.id ?? ''), !!body.publish, String(body.by ?? '')) }
      case 'events/reject':
        return { event: await this.events.reject(String(body.id ?? ''), body.note) }
      case 'events/image':
        return { event: await this.events.setImage(String(body.id ?? ''), !!body.image) }
      case 'events/remove':
        await this.events.remove(String(body.id ?? ''))
        return { ok: true }
      case 'events/winners':
        return { event: await this.events.setWinners(String(body.id ?? ''), body.winners, body.by as { nick: string; staff: boolean }) }
      case 'events/prizes/set':
        return { prizes: await this.events.setPrizes(Array.isArray(body.items) ? body.items.map(String) : []) }
      case 'events/trust':
        return { trusted: await this.events.setTrusted(String(body.nick ?? ''), !!body.trusted) }
      case 'events/remind': {
        const due = await this.events.dueReminders()
        for (const e of due) {
          for (const nick of e.going) {
            const user = await this.userByNick(nick)
            if (user) await this.inbox.add(user.id, 'announce', `⏰ Через час: «${e.title}». Вы отметили «Пойду».`)
          }
        }
        return { due: due.map((e) => ({ id: e.id, title: e.title, start: e.start })) }
      }
      // Подарок всем (ROADMAP 25): список ников — все, заходившие за N дней
      case 'gift/targets': {
        const list = this.storage.list
        if (!list) return { nicks: [] }
        const accounts = (await list.call(this.storage, { prefix: 'acc:' })) as Map<string, User>
        const days = Number(body.days) || 0
        let nicks = [...accounts.values()].filter((u) => !u.ban).map((u) => u.nick)
        if (days > 0) {
          const seen = (await list.call(this.storage, { prefix: 'p:' })) as Map<string, Presence>
          const cut = this.now() - days * 86_400_000
          const active = new Set([...accounts.values()].filter((u) => (seen.get(`p:${u.id}`)?.lastSeen ?? 0) >= cut).map((u) => u.id))
          nicks = [...accounts.values()].filter((u) => active.has(u.id) && !u.ban).map((u) => u.nick)
        }
        return { nicks }
      }
      case 'notify/many': {
        let sent = 0
        for (const nick of Array.isArray(body.nicks) ? body.nicks.slice(0, 200) : []) {
          const user = await this.userByNick(cleanNick(nick))
          if (!user) continue
          await this.inbox.add(user.id, String(body.kind ?? 'gift') as NoticeKind, String(body.text ?? ''))
          sent++
        }
        return { sent }
      }
      // Уведомление игроку от воркера (подарок из магазина и т. п.) — по нику
      case 'notify': {
        const user = await this.userByNick(cleanNick(body.nick))
        if (!user) return { ok: false }
        await this.inbox.add(user.id, String(body.kind ?? '') as NoticeKind, String(body.text ?? ''), typeof body.from === 'string' ? body.from : undefined, body.action)
        return { ok: true }
      }
      // Подписчики Plus (plusindex.ts): plus.ts обновляет запись при каждом сохранении подписки
      case 'plus/index/set':
        return await this.plusIndex.set(body.nick, body.until, body.paidUntil)
      case 'plus/index/all':
        return await this.plusIndex.all()
      case 'plus/index/due':
        return await this.plusIndex.due(body.now, body.daily)
      case 'plus/index/import':
        return await this.plusIndex.import(body.entries)
      // Столб оплаты (payclaim.ts): начисляет только застолбивший первым
      case 'profile/create':
      case 'profile/catalog': {
        const awards=Array.from((await this.storage.list?.({prefix:'profile-award:'}))?.values()??[]) as Award[]
        if(op==='profile/create'){
          let award
          try{award=createAward(body.award,awards)}catch(e){throw new HttpError(400,(e as Error).message)}
          await this.storage.put('profile-award:'+award.id,award)
          awards.push(award)
        }
        return {awards}
      }
      case 'profile/history': {
        const uid=body.nick?(await this.userByNick(cleanNick(body.nick)))?.id:undefined
        if(body.nick&&!uid)throw new HttpError(404,'Игрок не найден')
        const prefix='profile-log:'+(uid??'all')+':'
        const last=await this.storage.get<number>(prefix)??0
        let cursor=typeof body.before==='number'&&Number.isSafeInteger(body.before)?Math.min(last,body.before):last
        const rows:ProfileEntry[]=[]
        const stop=Math.max(0,cursor-200)
        while(cursor>stop&&rows.length<30){
          const row=await this.storage.get<ProfileEntry>(prefix+cursor--)
          if(row&&matchesHistory(row,body.filters))rows.push(row)
        }
        return {rows,before:cursor}
      }
      case 'profile/custom':
      case 'profile/items':
      case 'profile/revoke':
      case 'profile/grant': {
        const user=await this.userByNick(cleanNick(body.nick))
        if(!user||banActive(user.ban,this.now()))throw new HttpError(404,'Игрок недоступен')
        if(op==='profile/custom'){
          if(body.art===null){
            await this.storage.delete('profile-art:'+user.id)
            return {art:null}
          }
          let art
          try{art=cleanArt(body.art)}catch{throw new HttpError(400,'Проверьте оформление профиля')}
          await this.storage.put('profile-art:'+user.id,art)
          return {art}
        }
        const key='season:'+user.id
        const items=body.items
        if(op==='profile/items'){
          const s=calendar(this.now(),await this.storage.get<Season>(key))
          return {nick:user.nick,uid:user.id,owned:s.owned,added:[]}
        }
        const catalog=[...giftItems,...Array.from((await this.storage.list?.({prefix:'profile-award:'}))?.values()??[]) as Award[]]
        if(body.uid!==user.id||!Array.isArray(items)||!items.length||items.length>catalog.length||
          items.some(id=>!catalog.some(item=>item.id===id)))throw new HttpError(400,'Проверьте получателя и предметы')
        const actor=await this.userByNick(cleanNick(body.by))
        if(!actor)throw new HttpError(403,'Администратор не найден')
        const remove=op==='profile/revoke'
        const at=this.now()
        const run=async(tx:StorageLike)=>{
          const s=calendar(at,await tx.get<Season>(key))
          const changed=catalog.filter(x=>items.includes(x.id)&&s.owned.includes(x.id)===remove)
          if(changed.length){
            for(const x of changed){
              if(remove){
                s.owned=s.owned.filter(id=>id!==x.id)
                if(x.kind!=='badge'&&x.kind!=='title'&&s.look[x.kind]===x.id)s.look[x.kind]=''
                s.revoked??={}
                s.revoked[x.id]=(s.revoked[x.id]??0)+1
              }else s.owned.push(x.id)
            }
            const entry:ProfileEntry={at,action:remove?'revoke':'grant',nick:user.nick,uid:user.id,by:actor.nick,actor:actor.id,
              items:changed.map(({id,name})=>({id,name}))}
            for(const id of ['all',user.id]){
              const prefix='profile-log:'+id+':'
              const seq=(await tx.get<number>(prefix)??0)+1
              await tx.put(prefix+seq,entry)
              await tx.put(prefix,seq)
            }
            await tx.put(key,s)
          }
          return {nick:user.nick,uid:user.id,owned:s.owned,added:changed.map(x=>x.name)}
        }
        const db=this.storage as StorageLike & {transaction?<T>(fn:(tx:StorageLike)=>Promise<T>):Promise<T>}
        const result=db.transaction?await db.transaction(run):await run(db)
        if(result.added.length)await this.inbox.add(user.id,'gift',(remove?'Сняты предметы профиля: ':'В коллекцию профиля добавлены: ')+result.added.join(', '),actor.nick)
        return result
      }
      case 'money/coins':
      case 'money/adjust': {
        const target=body.nick?await this.userByNick(cleanNick(body.nick)):undefined
        if(body.nick&&!target)throw new HttpError(404,'Игрок не найден')
        if(op==='money/adjust'){
          const {delta,attempt,reason,by,expected}=body
          if(!target||target.id!==body.uid||typeof by!=='string'||!by||
            typeof delta!=='number'||!Number.isSafeInteger(delta)||!delta||
            typeof expected!=='number'||!Number.isSafeInteger(expected)||
            typeof attempt!=='string'||!/^[a-f0-9-]{36}$/.test(attempt)||
            typeof reason!=='string'||reason.trim().length<3||reason.length>180)throw new HttpError(400,'Проверьте игрока, сумму и причину')
          const result=await changeWallet(this.storage,{uid:target.id,id:'admin-'+attempt,action:delta>0?'credit':'spend',
            item:delta>0?'Выдача HC':'Списание HC',sum:Math.abs(delta),by,reason:reason.trim(),expected})
          if(result.error)throw new HttpError(409,result.error)
        }
        return {...await coinHistory(this.storage,target?.id,body.before),nick:target?.nick,uid:target?.id}
      }
      case 'pay/wallet':
        return changeWallet(this.storage,body as WalletRequest)
      case 'pay/checkout':
        return this.payClaims.checkout(String(body.key),String(body.cart),body.result as {paymentId:string;url:string}|undefined)
      case 'pay/claim':
        return await this.payClaims.claim(body.kind, body.orderId)
      case 'pay/done':
        return await this.payClaims.done(body.kind, body.orderId, body.owner)
      case 'sale': {
        const run = async () => {
          await this.admin.sale(Array.isArray(body.items) ? body.items.map(String) : [], Number(body.sum) || 0)
          // Блогеру — процент, если покупатель пришёл по его коду (ROADMAP 31)
          if (typeof body.nick === 'string' && typeof body.orderId === 'string') await this.smm.sale(body.nick, Number(body.sum) || 0, body.orderId)
          // Тема — процент дизайнеру (ROADMAP 36)
          if (typeof body.orderId === 'string') await this.themes.sale(Array.isArray(body.items) ? body.items.map(String) : [], Number(body.sum) || 0, body.orderId)
          // Предмет 3D-модельера — его процент (makers.ts)
          if (typeof body.orderId === 'string' && Array.isArray(body.makers)) await this.makers.sale(body.orderId, body.makers as MakerShare[])
        }
        // Повтор того же счёта (обработчик упал и счёт забрал другой) статистику не удваивает
        if (typeof body.orderId === 'string' && body.orderId) return { ok: true, first: await this.payClaims.once(`sale:${body.orderId}`, run) }
        await run()
        return { ok: true }
      }
      // Возврат денег (shop.ts, ROADMAP 5): снять начисление блогеру
      case 'refund': {
        const run = async () => {
          if (typeof body.orderId === 'string') await this.smm.refund(body.orderId)
          if (typeof body.orderId === 'string') await this.themes.refund(body.orderId)
          if (typeof body.orderId === 'string') await this.makers.refund(body.orderId)
          await this.admin.refund(Number(body.sum) || 0)
        }
        if (typeof body.orderId === 'string' && body.orderId) return { ok: true, first: await this.payClaims.once(`refund:${body.orderId}`, run) }
        await run()
        return { ok: true }
      }
      // «Деньги» (ROADMAP 35): копия оплаченного счёта; import — пачка старых счетов из KV
      case 'ledger': {
        const row = typeof body.id === 'string' && body.record && typeof body.record === 'object' ? ledgerRow(body.id, body.record as Record<string, unknown>) : null
        if (row) await this.admin.ledgerPut(row)
        return { ok: !!row }
      }
      case 'ledger/import': {
        let added = 0
        for (const x of Array.isArray(body.rows) ? (body.rows as { id: unknown; record: unknown }[]) : []) {
          const row = typeof x.id === 'string' && x.record && typeof x.record === 'object' ? ledgerRow(x.id, x.record as Record<string, unknown>) : null
          if (row) {
            await this.admin.ledgerPut(row)
            added++
          }
        }
        return { added }
      }
      case 'money':
        return { rows: await this.admin.ledger() }
      // «Рекомендуем» (picks.ts): права проверяет воркер
      case 'picks/list':
        return { picks: await this.picks.list() }
      case 'picks/save':
        return { picks: await this.picks.save(body.picks) }
      // Партнёрские серверы (servers.ts): права проверяет воркер
      case 'servers/all': {
        const list = await this.servers.all()
        return { servers: list.map((s) => ({ ...s, stats: this.servers.playStats(s) })), apps: await this.servers.apps() }
      }
      case 'servers/visible':
        return { servers: await this.servers.visible() }
      case 'tg/creator-id':
        return { id: (await this.userByNick(String(body.nick)))?.id }
      case 'servers/tg-mine':
        return { apps: (await this.servers.apps())
          .filter(a => a.from.tg && a.from.tg.id === body.telegramId)
          .map(({ data, at, status, note }) => ({ data, at, status, note })) }
      case 'servers/apply-new':
        return { app: await this.servers.applyNew((body.data ?? {}) as Record<string, unknown>, body.tg as { id: number; name: string }, typeof body.photo === 'string' ? body.photo : undefined) }
      case 'servers/apply-address':
        return { app: await this.servers.applyAddress(String(body.nick ?? ''), body.address) }
      case 'servers/app':
        return { app: await this.servers.app(String(body.id ?? '')) }
      case 'servers/approve':
        return await this.servers.approve(String(body.id ?? ''), String(body.by ?? ''), (body.patch ?? {}) as Record<string, unknown>, !!body.image)
      case 'servers/reject':
        return { app: await this.servers.reject(String(body.id ?? ''), String(body.by ?? ''), body.note) }
      case 'servers/save':
        return { server: await this.servers.save(String(body.id ?? ''), (body.patch ?? {}) as Record<string, unknown>) }
      case 'servers/hide':
        return { server: await this.servers.setHidden(String(body.id ?? ''), !!body.hidden) }
      case 'servers/image':
        return { server: await this.servers.setImage(String(body.id ?? ''), !!body.image) }
      case 'servers/partner':
        return { server: await this.servers.setPartner(String(body.id ?? ''), typeof body.nick === 'string' && body.nick ? body.nick : null) }
      case 'servers/remove':
        await this.servers.remove(String(body.id ?? ''))
        return { ok: true }
      case 'servers/partner/me': {
        const nick = String(body.nick ?? '')
        const server = await this.servers.ofPartner(nick)
        const apps = server ? (await this.servers.apps()).filter((a) => a.serverId === server.id).slice(0, 10) : []
        return { server, stats: server ? this.servers.playStats(server) : null, apps }
      }
      case 'servers/partner/save':
        return { server: await this.servers.savePartner(String(body.nick ?? ''), (body.patch ?? {}) as Record<string, unknown>) }
      case 'servers/play':
        await this.servers.play(String(body.id ?? ''))
        return { ok: true }
      case 'servers/checks':
        return { events: await this.servers.applyChecks((body.results ?? {}) as Record<string, PingResult | null>) }
      // SMM (ROADMAP 31): права проверяет воркер (admin-routes.ts), здесь — только данные
      case 'smm/posts':
        return { posts: await this.smm.posts() }
      case 'smm/save':
        return { post: await this.smm.save(body.post, { nick: String(body.by ?? ''), staff: !!body.staff }) }
      case 'smm/submit':
        return { post: await this.smm.submit(String(body.id ?? ''), { nick: String(body.by ?? ''), staff: !!body.staff }) }
      case 'smm/delete':
        await this.smm.remove(String(body.id ?? ''), { nick: String(body.by ?? ''), staff: !!body.staff })
        return { ok: true }
      case 'smm/reject':
        return { post: await this.smm.reject(String(body.id ?? ''), body.note) }
      case 'smm/lock':
        return { ...(await this.smm.lock(String(body.id ?? ''))), config: await this.smm.channels() }
      case 'smm/published':
        return { post: await this.smm.published(String(body.id ?? ''), (body.results ?? {}) as Record<string, never>, String(body.by ?? '')) }
      case 'smm/channels':
        return { channels: await this.smm.channelsView(), auto: await this.smm.auto() }
      case 'smm/auto/set':
        return { auto: await this.smm.setAuto(body.auto) }
      case 'smm/auto/post':
        return { job: await this.smm.autoPost(body.kind as never, typeof body.key === 'string' ? body.key : null, String(body.text ?? ''), String(body.link ?? ''), typeof body.image === 'string' ? body.image : '') }
      case 'smm/release':
        return { fresh: await this.smm.newRelease(String(body.version ?? '')) }
      case 'smm/channels/set':
        return { channels: await this.smm.setChannels(body.channels) }
      case 'smm/bloggers': {
        const out = []
        for (const b of await this.smm.bloggers()) out.push(await this.smm.bloggerView(b))
        return { bloggers: out }
      }
      case 'smm/me': {
        const u = await this.userByNick(String(body.nick ?? ''))
        const b = u ? await this.smm.blogger(u.id) : null
        return { blogger: b ? await this.smm.bloggerView(b) : null }
      }
      case 'smm/blogger/set':
        return { blogger: await this.smm.bloggerView(await this.smm.setBlogger(String(body.nick ?? ''), body)) }
      case 'smm/payout':
        return { blogger: await this.smm.bloggerView(await this.smm.payout(String(body.nick ?? ''), body.sum, body.note, String(body.by ?? ''))) }
      case 'join': {
        // Путь входа в мир друга — сообщает лаунчер гостя (только вошедшие игроки)
        await this.auth(token)
        await this.admin.join(String(body.path) as JoinPath)
        return { ok: true }
      }
      case 'crash/add': {
        let nick: string | null = null
        if (token) nick = (await this.whoami(token).catch(() => null))?.user?.nick ?? null
        const id = await this.admin.addCrash(body, nick, ip)
        if (!id) throw new HttpError(429, 'Слишком много отчётов — попробуйте через час')
        return { id }
      }
      case 'crash/list':
        return { crashes: await this.admin.crashes(Number(body.limit) || 50) }
      case 'crash/groups':
        return { groups: await this.admin.crashGroups() }
      case 'crash/get': {
        const crash = await this.admin.crash(String(body.id ?? ''))
        if (!crash) throw new HttpError(404, 'Отчёт не найден')
        return { crash }
      }
      case 'stats':
        return { players: await this.playerStats(), days: await this.admin.days(30) }
      // Сводка дня в Telegram (digest.ts): только чтение
      case 'digest':
        return await this.admin.digest()
      case 'ratings':
        return await this.ratings.summary()
      case 'player':
        return await this.playerInfo(cleanNick(body.nick))
      case 'players/created': {
        // Дата регистрации многих ников сразу — для значков (badges.ts): ник → created
        const nicks = Array.isArray(body.nicks) ? body.nicks.filter((n: unknown): n is string => typeof n === 'string').slice(0, 200) : []
        const created: Record<string, number> = {}
        for (const n of nicks) {
          const user = await this.userByNick(cleanNick(n))
          if (user) created[n.toLowerCase()] = user.created ?? 0
        }
        return { created }
      }
      case 'player/achievements': {
        // Факты для значков (achievements.ts): без лишнего — достижения смотрит кто угодно
        const user = await this.userByNick(cleanNick(body.nick))
        if (!user) return { registered: false }
        const refs = (await this.storage.get<{ done?: number }[]>(`refs:${user.id}`)) ?? []
        return {
          registered: true,
          created: user.created,
          friends: (await this.list<string>(`f:${user.id}`)).length,
          microsoft: !!user.ms,
          invited: refs.filter((r) => r.done).length,
          rated: !!(await this.storage.get(`rate:any:${user.id}`)),
          promo: !!user.promoBy,
        }
      }
      case 'player/link-microsoft':
        return await this.adminLinkMicrosoft(cleanNick(body.nick), body.proof)
      case 'player/rename':
        return await this.adminRename(cleanNick(body.nick), cleanNick(body.to))
      case 'player/ban':
        return await this.adminBan(cleanNick(body.nick), body)
      case 'player/unban':
        return await this.adminUnban(cleanNick(body.nick))
      // Скриншоты в профиле игрока (ROADMAP 28)
      case 'shots': {
        const user = await this.userByNick(cleanNick(body.nick))
        if (!user) throw new HttpError(404, 'Игрок не найден')
        return await this.shots.adminList(user.id)
      }
      case 'shots/get':
        return await this.shots.adminGet(body)
      case 'shots/delete':
        return await this.shots.adminDelete(body)
      // Модерация жалоб на скриншоты (ROADMAP 33); права проверяет воркер
      case 'reports':
        return await this.shots.queue()
      case 'reports/get':
        return await this.shots.reportById(body.id)
      case 'reports/shot':
        return await this.shots.reportShot(body)
      case 'reports/resolve':
        return await this.shots.resolve(body, String(body.by ?? ''))
      default:
        throw new HttpError(404, 'Нет такого действия')
    }
  }

  /** Моды хозяина на CurseForge по fingerprint — чтобы друзья качали их с CDN CurseForge */
  private async cfFingerprints(body: Record<string, unknown>) {
    const fingerprints = cleanFingerprints(body.fingerprints)
    if (!this.curseforge || fingerprints.length === 0) return { enabled: !!this.curseforge, matches: [] }
    try {
      return { enabled: true, matches: await this.curseforge(fingerprints) }
    } catch {
      throw new HttpError(502, 'CurseForge недоступен')
    }
  }

  // ---------- Хранилище ----------

  private user(id: string) {
    return this.storage.get<User>(`acc:${id}`)
  }
  private async userByNick(nick: string) {
    const id = await this.storage.get<string>(`nick:${nick.toLowerCase()}`)
    return id ? this.user(id) : undefined
  }
  private async list<T>(key: string): Promise<T[]> {
    return (await this.storage.get<T[]>(key)) ?? []
  }
  private async presenceOf(id: string): Promise<Presence | null> {
    return this.presence.get(id) ?? (await this.storage.get<Presence>(`p:${id}`)) ?? null
  }
  private publicUser(u: User) {
    return { id: u.id, nick: u.nick, microsoft: !!u.ms, password: !!u.passHash, aliases: u.aliases ?? [] }
  }

  // ---------- Сеансы ----------

  private async newSession(userId: string): Promise<string> {
    // Заблокированный не входит ни паролем, ни лицензией, ни кодом восстановления
    const u = await this.user(userId)
    if (u && banActive(u.ban, this.now())) throw new HttpError(403, banMessage(u.ban))
    const token = randomHex(32)
    const hash = await sha256Hex(token)
    await this.storage.put(`tok:${hash}`, userId)
    const sessions = await this.list<string>(`sess:${userId}`)
    const keep = [...sessions, hash]
    // Старые сеансы сверх лимита выходят
    for (const old of keep.slice(0, Math.max(0, keep.length - MAX_SESSIONS))) await this.storage.delete(`tok:${old}`)
    await this.storage.put(`sess:${userId}`, keep.slice(-MAX_SESSIONS))
    return token
  }

  private async revokeSessions(userId: string, exceptHash?: string) {
    const sessions = await this.list<string>(`sess:${userId}`)
    for (const h of sessions) if (h !== exceptHash) await this.storage.delete(`tok:${h}`)
    await this.storage.put(`sess:${userId}`, exceptHash ? [exceptHash] : [])
  }

  /** Владелец токена — даже заблокированный (только для поддержки: обжаловать блокировку) */
  private async authAny(token: string | null): Promise<{ user: User; tokenHash: string }> {
    if (!token || token.length < 32 || token.length > 256) throw new HttpError(401, 'Нужно войти в аккаунт Hytpotchi')
    const tokenHash = await sha256Hex(token)
    const id = await this.storage.get<string>(`tok:${tokenHash}`)
    const user = id ? await this.user(id) : undefined
    if (!user) throw new HttpError(401, 'Сеанс истёк — войдите в аккаунт Hytpotchi заново')
    return { user, tokenHash }
  }

  /** Владелец токена. Заблокированный — 403 на каждом запросе, даже с выданным раньше токеном */
  async auth(token: string | null): Promise<{ user: User; tokenHash: string }> {
    const r = await this.authAny(token)
    if (banActive(r.user.ban, this.now())) throw new HttpError(403, banMessage(r.user.ban))
    return r
  }

  // ---------- Аккаунты ----------

  async register(body: Record<string, unknown>) {
    const nick = cleanNick(body.nick)
    const password = cleanPassword(body.password)
    if (await this.storage.get(`nick:${nick.toLowerCase()}`)) throw new HttpError(409, 'Этот ник уже занят')
    const id = randomHex(8)
    const salt = randomHex(16)
    const recovery = recoveryCode()
    const user: User = {
      id,
      nick,
      salt,
      passHash: await hashPassword(password, salt),
      recoveryHash: await sha256Hex(normRecovery(recovery)),
      created: this.now(),
    }
    // Ник занимаем первым: при гонке второй получит «занят»
    if (await this.storage.get(`nick:${nick.toLowerCase()}`)) throw new HttpError(409, 'Этот ник уже занят')
    await this.storage.put(`nick:${nick.toLowerCase()}`, id)
    await this.storage.put(`acc:${id}`, user)
    await this.admin.registration()
    return { token: await this.newSession(id), recovery, user: this.publicUser(user) }
  }

  /** Ключ блокировки: ник + адрес. Подбор с одного адреса блокируется, а владелец с другого входит */
  private lockKey(nick: string, ip: string) {
    return `fail:${nick.toLowerCase()}:${ip}`
  }

  private async checkLock(nick: string, ip: string) {
    const lock = await this.storage.get<{ fails: number; until: number }>(this.lockKey(nick, ip))
    if (lock && lock.until > this.now()) {
      const min = Math.ceil((lock.until - this.now()) / 60_000)
      throw new HttpError(429, `Слишком много неверных попыток — подождите ${min} мин`)
    }
    return lock
  }

  private async failed(nick: string, ip: string, prev: { fails: number } | undefined) {
    const fails = (prev?.fails ?? 0) + 1
    await this.storage.put(this.lockKey(nick, ip), {
      fails: fails >= LOCK_AFTER ? 0 : fails,
      until: fails >= LOCK_AFTER ? this.now() + LOCK_MS : 0,
    })
  }

  async login(body: Record<string, unknown>, ip = 'local') {
    const nick = cleanNick(body.nick)
    const password = String(body.password ?? '')
    const lock = await this.checkLock(nick, ip)
    const user = await this.userByNick(nick)
    // Хешируем даже для несуществующего ника — время ответа не выдаёт, есть ли аккаунт
    // У аккаунта лицензии без пароля соли нет — хешируем с пустышкой, вход паролем не пройдёт
    const hash = await hashPassword(password, user?.salt || '00'.repeat(16))
    if (!user || !user.passHash || !sameHex(hash, user.passHash)) {
      await this.failed(nick, ip, lock)
      throw new HttpError(401, 'Неверный ник или пароль')
    }
    await this.storage.delete(this.lockKey(nick, ip))
    return { token: await this.newSession(user.id), user: this.publicUser(user) }
  }

  async recover(body: Record<string, unknown>, ip = 'local') {
    const nick = cleanNick(body.nick)
    const password = cleanPassword(body.password)
    const lock = await this.checkLock(nick, ip)
    const user = await this.userByNick(nick)
    const given = await sha256Hex(normRecovery(String(body.recovery ?? '')))
    if (!user || !sameHex(given, user.recoveryHash)) {
      await this.failed(nick, ip, lock)
      throw new HttpError(401, 'Неверный ник или код восстановления')
    }
    const recovery = recoveryCode()
    user.salt = randomHex(16)
    user.passHash = await hashPassword(password, user.salt)
    user.recoveryHash = await sha256Hex(normRecovery(recovery))
    await this.storage.put(`acc:${user.id}`, user)
    await this.storage.delete(this.lockKey(nick, ip))
    await this.revokeSessions(user.id)
    return { token: await this.newSession(user.id), recovery, user: this.publicUser(user) }
  }

  async changePassword(me: User, tokenHash: string, body: Record<string, unknown>) {
    // У аккаунта, созданного входом через лицензию, пароля ещё нет — задаём без старого
    if (me.passHash) {
      const old = await hashPassword(String(body.old ?? ''), me.salt)
      if (!sameHex(old, me.passHash)) throw new HttpError(403, 'Текущий пароль неверный')
    }
    const password = cleanPassword(body.password)
    me.salt = randomHex(16)
    me.passHash = await hashPassword(password, me.salt)
    me.msAuto = false
    await this.storage.put(`acc:${me.id}`, me)
    await this.revokeSessions(me.id, tokenHash)
    return { ok: true }
  }

  async logout(me: User, tokenHash: string) {
    await this.storage.delete(`tok:${tokenHash}`)
    const sessions = await this.list<string>(`sess:${me.id}`)
    await this.storage.put(
      `sess:${me.id}`,
      sessions.filter((h) => h !== tokenHash),
    )
    return { ok: true }
  }

  // ---------- Лицензия Minecraft (Microsoft) ----------

  /**
   * Токен Minecraft из запроса → проверенный у Mojang профиль. Самому токену не верим.
   * Mojang не отвечает серверам Cloudflare, поэтому лаунчер (2.6.1+) сначала проверяет токен у релея
   * в России и присылает подписанное подтверждение (mojangproof.ts) — его и проверяем.
   */
  private async verifiedProfile(body: Record<string, unknown>): Promise<McProfile> {
    if (body.proof !== undefined && this.via) {
      const proved = await verifyProof(this.via.key, body.proof, body.secret, this.now())
      if (proved) return proved
    }
    const mcToken = String(body.mcToken ?? '').trim()
    if (mcToken.length < 20 || mcToken.length > 4096) throw new HttpError(400, 'Нет токена Minecraft')
    const profile = await this.mojang.profile(mcToken)
    if (!profile) throw new HttpError(401, 'Лицензия не подтвердилась — войдите в Microsoft заново')
    return profile
  }

  /** Закрепить ник за аккаунтом, если он свободен (ник лицензии, отличный от ника аккаунта) */
  private async reserveAlias(user: User, nick: string) {
    const key = `nick:${nick.toLowerCase()}`
    if (nick.toLowerCase() === user.nick.toLowerCase()) return
    const owner = await this.storage.get<string>(key)
    if (owner && owner !== user.id) return
    if (!owner) await this.storage.put(key, user.id)
    const aliases = user.aliases ?? []
    if (!aliases.some((a) => a.toLowerCase() === nick.toLowerCase())) user.aliases = [...aliases, nick]
  }

  /**
   * Привязать лицензию к аккаунту. Если она уже у автоаккаунта без пароля — он переезжает сюда:
   * его ники закрепляются за этим аккаунтом, сеансы выходят, сам он удаляется.
   */
  private async attachMicrosoft(user: User, profile: McProfile) {
    if (user.ms && user.ms !== profile.id) throw new HttpError(409, 'К этому аккаунту уже привязана другая лицензия')
    const ownerId = await this.storage.get<string>(`ms:${profile.id}`)
    if (ownerId && ownerId !== user.id) {
      const old = await this.user(ownerId)
      if (old && (old.passHash || !old.msAuto)) {
        throw new HttpError(409, `Эта лицензия уже привязана к аккаунту Hytpotchi ${old.nick} — напишите админу`)
      }
      if (old) {
        await this.revokeSessions(old.id)
        await this.mergeFriends(old.id, user.id)
        for (const n of [old.nick, ...(old.aliases ?? [])]) await this.storage.put(`nick:${n.toLowerCase()}`, user.id)
        user.aliases = [...(user.aliases ?? []), old.nick, ...(old.aliases ?? [])].filter(
          (n) => n.toLowerCase() !== user.nick.toLowerCase(),
        )
        await this.storage.delete(`acc:${old.id}`)
      }
    }
    user.ms = profile.id
    await this.reserveAlias(user, profile.name)
    await this.storage.put(`ms:${profile.id}`, user.id)
    await this.storage.put(`acc:${user.id}`, user)
  }

  /**
   * Удаляемый аккаунт `from` (автоаккаунт лицензии) сливается в `into`: его друзья становятся друзьями
   * `into`, заявки, приглашения и статус удаляются — чтобы никто не ссылался на несуществующий id.
   */
  private async mergeFriends(from: string, into: string) {
    for (const friend of await this.list<string>(`f:${from}`)) {
      const theirs = (await this.list<string>(`f:${friend}`)).filter((f) => f !== from)
      if (friend !== into && !theirs.includes(into)) theirs.push(into)
      await this.storage.put(`f:${friend}`, friend === into ? theirs.filter((f) => f !== into) : theirs)
      if (friend !== into) {
        const mine = await this.list<string>(`f:${into}`)
        if (!mine.includes(friend)) await this.storage.put(`f:${into}`, [...mine, friend])
      }
    }
    // Входящие заявки (у отправителя они в out:) и исходящие (у получателя — в req:)
    for (const r of await this.list<FriendRequest>(`req:${from}`)) await this.dropRequest(from, r.from)
    for (const r of await this.list<FriendRequest>(`out:${from}`)) await this.dropRequest(r.from, from)
    for (const key of [`f:${from}`, `req:${from}`, `out:${from}`, `inv:${from}`, `p:${from}`]) await this.storage.delete(key)
    this.presence.delete(from)
  }

  /** Вход лицензией: свой аккаунт по UUID или новый с ником из игры */
  async microsoftLogin(body: Record<string, unknown>) {
    const profile = await this.verifiedProfile(body)
    const id = await this.storage.get<string>(`ms:${profile.id}`)
    const linked = id ? await this.user(id) : undefined
    if (linked) {
      // Ник в игре сменили — закрепляем и новый
      await this.reserveAlias(linked, profile.name)
      await this.storage.put(`acc:${linked.id}`, linked)
      return { token: await this.newSession(linked.id), user: this.publicUser(linked), created: false }
    }
    const nickKey = `nick:${profile.name.toLowerCase()}`
    if (await this.storage.get(nickKey)) {
      throw new HttpError(
        409,
        `Ник ${profile.name} уже занят аккаунтом Hytpotchi. Если он ваш — привяжите лицензию к нему во вкладке «Аккаунты». Если нет — напишите админу.`,
      )
    }
    const user: User = {
      id: randomHex(8),
      nick: profile.name,
      salt: '',
      passHash: '',
      recoveryHash: '',
      created: this.now(),
      ms: profile.id,
      msAuto: true,
    }
    if (await this.storage.get(nickKey)) throw new HttpError(409, 'Этот ник уже занят')
    await this.storage.put(nickKey, user.id)
    await this.storage.put(`acc:${user.id}`, user)
    await this.storage.put(`ms:${profile.id}`, user.id)
    await this.admin.registration()
    return { token: await this.newSession(user.id), user: this.publicUser(user), created: true }
  }

  /** Привязать лицензию к своему аккаунту Hytpotchi */
  async linkMicrosoft(me: User, body: Record<string, unknown>) {
    const profile = await this.verifiedProfile(body)
    await this.attachMicrosoft(me, profile)
    return { user: this.publicUser(me) }
  }

  /** Для воркера: чей это токен (проверка владельца ника при загрузке скина) */
  async whoami(token: string | null) {
    const { user } = await this.auth(token)
    return { user: this.publicUser(user) }
  }

  // ---------- Статусы ----------

  async sync(me: User, body: Record<string, unknown>) {
    const status: Status = body.status === 'busy' || body.status === 'invisible' ? body.status : 'online'
    const prev = await this.presenceOf(me.id)
    const host = cleanHost(body.host)
    let relay = prev?.relay ?? null

    // Туннель живёт, пока открыт мир через relay; новый — при каждом новом открытии
    if (host?.relay) {
      if (!relay && this.tunnels) {
        relay = { hostId: randomHex(12), secret: randomHex(32) }
        await this.tunnels.init(relay.hostId, await sha256Hex(relay.secret))
      }
    } else if (relay) {
      await this.tunnels?.close(relay.hostId)
      relay = null
    }

    const next: Presence = { status, activity: cleanActivity(body.activity), host, relay, lastSeen: this.now() }
    if (next.activity && status!=='invisible') {
      next.activity.since = prev && this.visible(prev) && prev.activity?.instance === next.activity.instance &&
        prev.activity.mc === next.activity.mc ? prev.activity.since ?? next.lastSeen : next.lastSeen
    }
    this.presence.set(me.id, next)
    const changed =
      !prev ||
      prev.status !== next.status ||
      JSON.stringify(prev.activity) !== JSON.stringify(next.activity) ||
      JSON.stringify(prev.host) !== JSON.stringify(next.host) ||
      prev.relay?.hostId !== next.relay?.hostId
    const stored = await this.storage.get<Presence>(`p:${me.id}`)
    if (changed || !stored || next.lastSeen - stored.lastSeen > PERSIST_MS) {
      await checkIn(this.storage,me.id,next.lastSeen)
      if(prev?.activity && this.visible(prev))await recordGame(this.storage,me.id,prev.activity,next.lastSeen)
      await this.storage.put(`p:${me.id}`, next)
    }
    // Пропуск хозяина на внешний релей — продлевается каждой синхронизацией
    const mine =
      relay && this.via
        ? { ...relay, via: { url: this.via.url, token: await signRelay(this.via.key, 'h', relay.hostId, this.now() + HOST_PASS_TTL) } }
        : relay
    // Колокольчик: сколько непрочитанных — лаунчер подгрузит список, когда last изменится
    return { ...(await this.snapshot(me, mine)), inbox: await this.inbox.summary(me.id, me.created), chat: { unread: await this.chat.unread(me.id) } }
  }

  async offline(me: User) {
    const p = await this.presenceOf(me.id)
    if(p?.activity && this.visible(p))await recordGame(this.storage,me.id,p.activity,this.now())
    if (p?.relay) await this.tunnels?.close(p.relay.hostId)
    this.presence.delete(me.id)
    await this.storage.delete(`p:${me.id}`)
    return { ok: true }
  }

  /**
   * Друзья для кабинета на сайте: только посмотреть — сам игрок «в сети» не становится,
   * адресов миров и туннелей нет. Заявки — только число (принимать — в лаунчере).
   */
  async siteList(me: User) {
    const s = await this.snapshot(me, null)
    return {
      friends: s.friends.map((f) => ({
        nick: f.nick,
        online: f.online,
        status: f.status,
        activity: f.activity ? { instance: f.activity.instance, mc: f.activity.mc, loader: f.activity.loader } : null,
        world: f.host ? (f.host.world ?? null) : null,
        lastSeen: f.lastSeen,
      })),
      requests: s.requests.length,
    }
  }

  private visible(p: Presence | null): p is Presence {
    return !!p && p.status !== 'invisible' && this.now() - p.lastSeen < ONLINE_MS
  }

  async snapshot(me: User, relay?: (NonNullable<Presence['relay']> & { via?: { url: string; token: string } }) | null) {
    const friendIds = await this.list<string>(`f:${me.id}`)
    const friends = []
    for (const id of friendIds) {
      const u = await this.user(id)
      if (!u) continue
      const p = await this.presenceOf(id)
      const online = this.visible(p)
      friends.push({
        id,
        nick: u.nick,
        online,
        status: online ? p.status : 'offline',
        activity: online ? p.activity : null,
        // Прямой адрес (IP хозяина) — не всем друзьям в списке, а только тому, кто заходит (join)
        host: online && p.host ? { ...p.host, direct: undefined } : null,
        lastSeen: p && p.status !== 'invisible' ? p.lastSeen : null,
      })
    }
    friends.sort((a, b) => Number(b.online) - Number(a.online) || a.nick.localeCompare(b.nick))

    const people = async (reqs: FriendRequest[]) =>
      (
        await Promise.all(
          reqs.map(async (r) => {
            const u = await this.user(r.from)
            return u ? { id: u.id, nick: u.nick, at: r.at } : null
          }),
        )
      ).filter(Boolean)

    const now = this.now()
    const invitesRaw = (await this.list<Invite>(`inv:${me.id}`)).filter((i) => now - i.at < INVITE_TTL)
    const invites = (
      await Promise.all(
        invitesRaw.map(async (i) => {
          const u = await this.user(i.from)
          return u ? { ...i, fromNick: u.nick } : null
        }),
      )
    ).filter(Boolean)

    return {
      me: { id: me.id, nick: me.nick, relay: relay ?? null },
      friends,
      requests: await people(await this.list<FriendRequest>(`req:${me.id}`)),
      outgoing: await people(await this.list<FriendRequest>(`out:${me.id}`)),
      invites,
    }
  }

  // ---------- Друзья ----------

  private async isFriend(a: string, b: string) {
    return (await this.list<string>(`f:${a}`)).includes(b)
  }

  private async link(a: string, b: string) {
    for (const [x, y] of [
      [a, b],
      [b, a],
    ]) {
      const list = await this.list<string>(`f:${x}`)
      if (!list.includes(y)) await this.storage.put(`f:${x}`, [...list, y])
    }
  }

  private async dropRequest(to: string, from: string) {
    const incoming = await this.list<FriendRequest>(`req:${to}`)
    await this.storage.put(
      `req:${to}`,
      incoming.filter((r) => r.from !== from),
    )
    const outgoing = await this.list<FriendRequest>(`out:${from}`)
    await this.storage.put(
      `out:${from}`,
      outgoing.filter((r) => r.from !== to),
    )
  }

  async request(me: User, body: Record<string, unknown>) {
    const nick = cleanNick(body.nick)
    const target = await this.userByNick(nick)
    if (!target) throw new HttpError(404, `Игрок ${nick} не зарегистрирован в Hytpotchi`)
    if (target.id === me.id) throw new HttpError(400, 'Это вы :)')
    const friends = await this.list<string>(`f:${me.id}`)
    if (friends.includes(target.id)) throw new HttpError(409, 'Вы уже друзья')
    if (friends.length >= MAX_FRIENDS) throw new HttpError(409, `Не больше ${MAX_FRIENDS} друзей`)

    // Встречная заявка — сразу дружим
    const mine = await this.list<FriendRequest>(`req:${me.id}`)
    if (mine.some((r) => r.from === target.id)) {
      await this.dropRequest(me.id, target.id)
      await this.link(me.id, target.id)
      await this.inbox.add(target.id, 'friend_accept', `${me.nick} теперь ваш друг`, me.nick)
      return { ok: true, accepted: true }
    }
    const theirs = await this.list<FriendRequest>(`req:${target.id}`)
    if (theirs.some((r) => r.from === me.id)) return { ok: true, accepted: false }
    if (theirs.length >= MAX_REQUESTS) throw new HttpError(429, 'У игрока слишком много заявок')
    const at = this.now()
    await this.storage.put(`req:${target.id}`, [...theirs, { from: me.id, at }])
    const out = await this.list<FriendRequest>(`out:${me.id}`)
    await this.storage.put(`out:${me.id}`, [...out, { from: target.id, at }])
    await this.inbox.add(target.id, 'friend_request', `${me.nick} хочет добавить вас в друзья`, me.nick)
    return { ok: true, accepted: false }
  }

  async respond(me: User, body: Record<string, unknown>) {
    const from = String(body.id ?? '')
    const incoming = await this.list<FriendRequest>(`req:${me.id}`)
    if (!incoming.some((r) => r.from === from)) throw new HttpError(404, 'Заявка не найдена')
    await this.dropRequest(me.id, from)
    if (body.accept === true) {
      await this.link(me.id, from)
      await this.inbox.add(from, 'friend_accept', `${me.nick} принял(а) вашу заявку в друзья`, me.nick)
    }
    return { ok: true }
  }

  async remove(me: User, body: Record<string, unknown>) {
    const other = String(body.id ?? '')
    for (const [x, y] of [
      [me.id, other],
      [other, me.id],
    ]) {
      const list = await this.list<string>(`f:${x}`)
      if (list.includes(y))
        await this.storage.put(
          `f:${x}`,
          list.filter((f) => f !== y),
        )
    }
    await this.dropRequest(other, me.id)
    await this.dropRequest(me.id, other)
    await this.chat.forget(me.id, other)
    return { ok: true }
  }

  async invite(me: User, body: Record<string, unknown>) {
    const to = String(body.to ?? '')
    if (!(await this.isFriend(me.id, to))) throw new HttpError(403, 'Приглашать можно только друзей')
    // Без адреса — зовём в свой мир через туннель (он должен быть открыт)
    let address: string | null = null
    let relay = false
    if (body.address) address = cleanAddress(body.address)
    else {
      const p = await this.presenceOf(me.id)
      if (!p?.relay) throw new HttpError(409, 'Сначала откройте мир: Esc → «Открыть для сети»')
      relay = true
    }
    const inst = body.instance && typeof body.instance === 'object' ? (body.instance as Record<string, unknown>) : null
    const instance =
      inst && str(inst.mc, 32) ? { name: str(inst.name, 64) ?? 'Minecraft', mc: str(inst.mc, 32)!, loader: str(inst.loader, 16) } : null
    const now = this.now()
    const list = (await this.list<Invite>(`inv:${to}`)).filter((i) => now - i.at < INVITE_TTL && i.from !== me.id)
    const pack = (await this.presenceOf(me.id))?.host?.pack ?? null
    const invite: Invite = { id: randomHex(6), from: me.id, at: now, address, relay, instance, pack, note: str(body.note, 140) }
    await this.storage.put(`inv:${to}`, [...list, invite].slice(-MAX_INVITES))
    return { ok: true, id: invite.id }
  }

  async dismiss(me: User, body: Record<string, unknown>) {
    const id = String(body.id ?? '')
    const list = await this.list<Invite>(`inv:${me.id}`)
    await this.storage.put(
      `inv:${me.id}`,
      list.filter((i) => i.id !== id),
    )
    return { ok: true }
  }

  /** Билет для входа в мир друга через туннель */
  async join(me: User, body: Record<string, unknown>) {
    const hostUser = String(body.id ?? '')
    if (!(await this.isFriend(me.id, hostUser))) throw new HttpError(403, 'Заходить можно только к друзьям')
    const p = await this.presenceOf(hostUser)
    // Статус «невидимка» не мешает: друг мог позвать по приглашению. Важно лишь, что хозяин в сети.
    const alive = !!p && this.now() - p.lastSeen < ONLINE_MS
    if (!alive || !p.relay || !this.tunnels) throw new HttpError(409, 'Мир друга сейчас закрыт')
    const ticket = randomHex(24)
    const expires = this.now() + TICKET_TTL
    await this.tunnels.allow(p.relay.hostId, await sha256Hex(ticket), expires)
    const via = this.via ? { url: this.via.url, ticket: await signRelay(this.via.key, 'j', p.relay.hostId, expires) } : null
    return { hostId: p.relay.hostId, ticket, direct: p.host?.direct ?? null, via }
  }

  // ---------- Прямое соединение (пробитие NAT) ----------

  private dropOldJoins() {
    const now = this.now()
    for (const [id, j] of this.joins) if (now - j.at > JOIN_TTL) this.joins.delete(id)
  }

  private dropOldPunches() {
    const now = this.now()
    for (const [nonce, p] of this.punches) if (now - p.at > PUNCH_TTL * 2) this.punches.delete(nonce)
  }

  /** Гость хочет войти в мир друга напрямую: его UDP-адрес уходит хозяину */
  async punch(me: User, body: Record<string, unknown>) {
    const hostUser = String(body.id ?? '')
    if (!(await this.isFriend(me.id, hostUser))) throw new HttpError(403, 'Заходить можно только к друзьям')
    const p = await this.presenceOf(hostUser)
    const alive = !!p && this.now() - p.lastSeen < ONLINE_MS
    if (!alive || !p.relay) throw new HttpError(409, 'Мир друга сейчас закрыт')
    const addr = cleanDirect(body.addr, 1)
    if (!addr) throw new HttpError(400, 'Некорректный адрес')
    this.dropOldPunches()
    if (this.punches.size >= MAX_PUNCHES || [...this.punches.values()].filter((x) => x.guest === me.id).length >= 5) {
      throw new HttpError(429, 'Слишком много попыток — подождите немного')
    }
    const punch: Punch = { nonce: randomHex(12), key: randomHex(16), guest: me.id, host: hostUser, addr, at: this.now(), answer: null }
    this.punches.set(punch.nonce, punch)
    return { nonce: punch.nonce, key: punch.key }
  }

  /** Хозяин: заявки на прямое соединение, на которые он ещё не ответил */
  async punchPoll(me: User) {
    this.dropOldPunches()
    const now = this.now()
    const punches = [...this.punches.values()]
      .filter((p) => p.host === me.id && !p.answer && now - p.at < PUNCH_TTL)
      .map((p) => ({ nonce: p.nonce, addr: p.addr, key: p.key }))
    return { punches }
  }

  /** Хозяин: свой UDP-адрес и отпечаток сертификата для гостя */
  async punchAnswer(me: User, body: Record<string, unknown>) {
    const p = this.punches.get(String(body.nonce ?? ''))
    if (!p || p.host !== me.id) throw new HttpError(404, 'Заявка устарела')
    const addr = cleanDirect(body.addr, 1)
    const cert = typeof body.cert === 'string' && /^[0-9a-f]{64}$/.test(body.cert) ? body.cert : null
    if (!addr || !cert) throw new HttpError(400, 'Некорректный ответ')
    p.answer = { addr, cert }
    return { ok: true }
  }

  /** Гость: ответ хозяина (null — ещё ждём) */
  async punchWait(me: User, body: Record<string, unknown>) {
    const p = this.punches.get(String(body.nonce ?? ''))
    if (!p || p.guest !== me.id) throw new HttpError(404, 'Заявка устарела')
    return { answer: p.answer }
  }

  // ---------- Сборки ----------

  /** Хозяин мира кладёт опись своей сборки (моды с Modrinth): друг поставит такую же */
  async putPack(me: User, raw: string) {
    if (raw.length > MAX_PACK) throw new HttpError(413, 'Сборка слишком большая для передачи')
    let pack: Record<string, unknown>
    try {
      pack = (JSON.parse(raw) as { pack: Record<string, unknown> }).pack
    } catch {
      throw new HttpError(400, 'Некорректная опись сборки')
    }
    if (!pack || typeof pack !== 'object' || !str(pack.mc, 32) || !Array.isArray(pack.files)) {
      throw new HttpError(400, 'Некорректная опись сборки')
    }
    const data = JSON.stringify(pack)
    const hash = await sha256Hex(data)
    const prev = await this.storage.get<{ hash: string }>(`pack:${me.id}`)
    if (prev?.hash !== hash) await this.storage.put(`pack:${me.id}`, { hash, data, at: this.now() })
    return { hash }
  }

  async getPack(me: User, body: Record<string, unknown>) {
    const id = String(body.id ?? '')
    if (!(await this.isFriend(me.id, id))) throw new HttpError(403, 'Сборку можно получить только у друга')
    const stored = await this.storage.get<{ hash: string; data: string }>(`pack:${id}`)
    if (!stored) throw new HttpError(404, 'Друг ещё не поделился сборкой')
    return { hash: stored.hash, pack: JSON.parse(stored.data) }
  }

  // ---------- HTTP ----------

  async handle(request: Request): Promise<Response> {
    try {
      const path = new URL(request.url).pathname
      if (request.method !== 'POST') throw new HttpError(405, 'Только POST')
      const text = await request.text()
      // Опись сборки бывает большой; остальные запросы — маленькие
      const limit = path === '/api/friends/pack' ? MAX_PACK : path.startsWith('/internal/packs/') ? MAX_SHARE + 1024 : path === '/internal/admin/crash/add' ? 128 * 1024 : path === '/api/friends/cf/fingerprints' ? 64 * 1024 : path === '/api/friends/shots/part' ? 16 * 1024 : MAX_BODY
      if (text.length > limit) throw new HttpError(413, 'Слишком большой запрос')
      let body: Record<string, unknown> = {}
      if (text) {
        try {
          body = JSON.parse(text)
        } catch {
          throw new HttpError(400, 'Некорректный JSON')
        }
      }
      const authHeader = request.headers.get('authorization') ?? ''
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null
      const ip = request.headers.get('cf-connecting-ip') ?? 'local'

      if (path.startsWith('/internal/admin/')) return json(await this.adminOp(path.slice('/internal/admin/'.length), body, ip, token))

      // Кто просит, проверил воркер (index.ts, packsRoute): снаружи /internal/ недоступно
      if (path.startsWith('/internal/packs/')) {
        const args = (body.body ?? {}) as Record<string, unknown>
        return json(await this.packs.handle(path.slice('/internal/packs/'.length), args, (body.me ?? null) as { id: string; nick: string } | null, String(body.ip ?? 'local')))
      }

      switch (path) {
        case '/api/account/register':
          return json(await this.register(body))
        case '/api/account/login':
          return json(await this.login(body, ip))
        case '/api/account/recover':
          return json(await this.recover(body, ip))
        case '/api/account/microsoft':
          return json(await this.microsoftLogin(body))
        case '/internal/whoami':
          return json(await this.whoami(token))
        case '/internal/avatar-access': {
          const owner = await this.userByNick(cleanNick(body.nick))
          if (!owner) return json({ visibility: 'all', allowed: false })
          const key = 'avatar-visibility:' + owner.id
          const viewer = token ? (await this.auth(token)).user : null
          if (body.set !== undefined) {
            if (viewer?.id !== owner.id) throw new HttpError(403,'Только для своего аккаунта')
            if (!['all','friends','self'].includes(String(body.set)) || typeof body.set !== 'string') throw new HttpError(400,'Проверьте видимость')
            await this.storage.put(key,body.set)
          }
          const visibility = await this.storage.get<string>(key) ?? 'all'
          const allowed = visibility === 'all' || viewer?.id === owner.id ||
            (visibility === 'friends' && !!viewer && (await this.list<string>('f:'+owner.id)).includes(viewer.id))
          return json({ visibility, allowed })
        }
        case '/internal/nick':
          // Для воркера: зарегистрирован ли ник (старые лаунчеры могут публиковать скин только под свободным)
          return json({ registered: !!(await this.storage.get(`nick:${cleanNick(body.nick).toLowerCase()}`)) })
        case '/internal/ygg/join': {
          // authlib-injector: игрок входит в мир (токен уже проверен воркером)
          const serverId = String(body.serverId ?? '').slice(0, 64)
          this.dropOldJoins()
          if (serverId && this.joins.size < 10_000) this.joins.set(serverId, { nick: String(body.nick ?? ''), at: this.now() })
          return json({ ok: true })
        }
        case '/internal/ygg/hasjoined': {
          this.dropOldJoins()
          const j = this.joins.get(String(body.serverId ?? ''))
          return json({ ok: !!j && j.nick.toLowerCase() === String(body.nick ?? '').toLowerCase() })
        }
      }

      const { user: me, tokenHash } = await this.auth(token)
      switch (path) {
        case '/internal/profile-social': {
          const target=await this.userByNick(cleanNick(body.nick))
          if(!target||banActive(target.ban,this.now()))throw new HttpError(404,'Профиль недоступен')
          return social(this.storage,me,target,await this.isFriend(me.id,target.id),body,this.now())
        }
        case '/api/account/me':
          return json({ user: this.publicUser(me) })
        case '/api/account/password':
          return json(await this.changePassword(me, tokenHash, body))
        case '/api/account/logout':
          return json(await this.logout(me, tokenHash))
        case '/api/account/link-microsoft':
          return json(await this.linkMicrosoft(me, body))
        case '/api/account/notices':
          return json(await this.inbox.list(me.id, me.created))
        case '/api/account/notices/read':
          return json(await this.inbox.markRead(me.id, body.at, me.created))
        case '/api/orders/mine':
          return json({ orders: await this.orders.mine(me.id) })
        case '/api/orders/create':
          return json({ order: await this.orders.create(me, body) })
        case '/api/orders/accept':
          if(body.coins===true)return json({order:await this.orders.pay(me.id,body.id,body.price)})
          return json({ order: await this.orders.accept(me.id, body.id, body.price) })
        case '/api/orders/cancel':
          return json({ order: await this.orders.cancel(me.id, body.id) })
        case '/api/friends/sync':
          return json(await this.sync(me, body))
        case '/api/friends/offline':
          return json(await this.offline(me))
        case '/api/friends/list':
          return json(await this.siteList(me))
        case '/api/friends/chat/list':
          return json(await this.chat.list(me.id, body))
        case '/api/friends/chat/send':
          return json(await this.chat.send(me.id, body))
        case '/api/friends/chat/block':
          return json(await this.chat.block(me.id, body))
        // Жалоба уходит в поддержку обращением от самого игрока; команду предупреждает воркер (index.ts)
        case '/api/friends/chat/report': {
          const text = await this.chat.report(me, body, async (id) => (await this.user(id))?.nick ?? null)
          if (await this.admin.block(me.id)) throw new HttpError(403, 'Вам запрещено писать в поддержку')
          if (!(await this.admin.playerMessage(me.id, me.nick, text, null))) throw new HttpError(429, 'Слишком много обращений, подождите немного')
          return json({ ok: true, text })
        }
        case '/api/polls/current':
          return json({ poll: await this.polls.current(me.id) })
        case '/api/polls/vote':
          return json({ poll: await this.polls.vote(me.id, body.id, body.option) })
        case '/api/friends/request':
          return json(await this.request(me, body))
        case '/api/friends/respond':
          return json(await this.respond(me, body))
        case '/api/friends/remove':
          return json(await this.remove(me, body))
        case '/api/friends/invite':
          return json(await this.invite(me, body))
        case '/api/friends/dismiss':
          return json(await this.dismiss(me, body))
        case '/api/friends/join':
          return json(await this.join(me, body))
        case '/api/friends/punch':
          return json(await this.punch(me, body))
        case '/api/friends/punch/poll':
          return json(await this.punchPoll(me))
        case '/api/friends/punch/answer':
          return json(await this.punchAnswer(me, body))
        case '/api/friends/punch/wait':
          return json(await this.punchWait(me, body))
        case '/api/friends/pack':
          return json(await this.putPack(me, text))
        case '/api/friends/pack/get':
          return json(await this.getPack(me, body))
        case '/api/friends/cf/fingerprints':
          return json(await this.cfFingerprints(body))
        case '/api/friends/shots/begin':
          return json(await this.shots.begin(me, body))
        case '/api/friends/shots/part':
          return json(await this.shots.part(me, body))
        case '/api/friends/shots/finish':
          return json(await this.shots.finish(me, body))
        case '/api/friends/shots/list':
          return json(await this.shots.view(me, body))
        case '/api/friends/shots/get':
          return json(await this.shots.get(me, body))
        case '/api/friends/shots/remove':
          return json(await this.shots.remove(me, body))
        case '/api/friends/shots/report':
          return json(await this.shots.report(me, body))
        case '/api/referral/me':
          return json(await this.referrals.view(me))
        case '/api/referral/enter':
          return json(await this.referrals.enter(me, body.code))
        case '/api/referral/device':
          return json(await this.referrals.device(me, body))
        case '/api/promo/me':
          return json(await this.smm.promoView(me))
        case '/api/promo/enter':
          return json(await this.smm.enter(me, body.code, typeof body.rewardItem === 'string' ? body.rewardItem : undefined))
        case '/internal/promo/claim':
          return json(await this.smm.claimPromoReward(me))
        case '/internal/promo/finish':
          return json(await this.smm.finishPromoReward(me, body.lease))
        case '/api/rate/me':
          return json(await this.ratings.mine(me.id, body.version))
        case '/api/rate/vote':
          return json(await this.ratings.vote(me, body.version, body.vote, body.text))
        // «Пойду» на событие (ROADMAP 37)
        case '/api/events/going':
          return json(await this.events.going(String(body.id ?? ''), me.nick, !!body.going))
        // «Пожаловаться» на партнёрский сервер (ROADMAP 38): раз в сутки на сервер от игрока;
        // текст уведомления админам серверов отправляет воркер (index.ts)
        case '/api/servers/report': {
          const srv = await this.servers.get(String(body.id ?? ''))
          const reason = String(body.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
          if (reason.length < 3) throw new HttpError(400, 'Напишите, что не так, — хотя бы пару слов')
          const key = `srvrep:${me.nick.toLowerCase()}:${srv.id}`
          const last = (await this.storage.get<number>(key)) ?? 0
          if (Date.now() - last < 86_400_000) throw new HttpError(429, 'Вы уже жаловались на этот сервер сегодня — админы разберутся')
          await this.storage.put(key, Date.now())
          return json({ ok: true, text: `🚩 Жалоба на сервер «${srv.name}» (${srv.address}) от ${me.nick}: ${reason}` })
        }
        default:
          throw new HttpError(404, 'Нет такого действия')
      }
    } catch (e) {
      if (e instanceof HttpError || e instanceof RefError || e instanceof SmmError || e instanceof RateError || e instanceof ShotError || e instanceof ServerError || e instanceof EventError || e instanceof ThemeError || e instanceof MakerError || e instanceof OrderError || e instanceof ChatError || e instanceof PacksError || e instanceof PollError) return json({ error: e.message }, e.status)
      return json({ error: 'Внутренняя ошибка сервера' }, 500)
    }
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

interface DONamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(req: Request): Promise<Response> }
}

/** Управление туннелями через их Durable Object */
export function tunnelControl(ns: DONamespace | undefined): TunnelControl | null {
  if (!ns) return null
  const call = async (hostId: string, action: string, body: unknown) => {
    const res = await ns.get(ns.idFromName(hostId)).fetch(
      new Request(`https://tunnel/internal/${action}`, { method: 'POST', body: JSON.stringify(body) }),
    )
    if (!res.ok) throw new HttpError(502, 'Туннель недоступен')
  }
  return {
    init: (hostId, secretHash) => call(hostId, 'init', { secretHash }),
    allow: (hostId, ticketHash, expires) => call(hostId, 'allow', { ticketHash, expires }),
    close: (hostId) => call(hostId, 'close', {}),
  }
}

/** Внешний релей включён, если заданы адрес (wrangler.toml [vars]) и ключ (wrangler secret) */
export function relayVia(env: { RELAY_URL?: string; RELAY_KEY?: string } | undefined): RelayVia | null {
  const url = env?.RELAY_URL?.trim().replace(/\/+$/, '')
  const key = env?.RELAY_KEY?.trim()
  if (!url || !key || !/^wss?:\/\/[^\s/]+$/.test(url) || key.length < 32) return null
  return { url, key }
}

/**
 * Durable Object хаба. Один экземпляр на весь сервер (idFromName('hub')): единая точка
 * избавляет от гонок при регистрации ников и заявках.
 * Имя класса осталось FriendsHub — так оно привязано в wrangler.toml с первой версии.
 */
export class FriendsHub {
  private hub: Hub

  constructor(
    state: { storage: StorageLike },
    env: { TUNNEL?: DONamespace; RELAY_URL?: string; RELAY_KEY?: string; CURSEFORGE_API_KEY?: string },
  ) {
    const cfKey = env?.CURSEFORGE_API_KEY?.trim()
    const curseforge = cfKey ? (fp: number[]) => lookupFingerprints(cfKey, fp) : null
    this.hub = new Hub(state.storage, tunnelControl(env?.TUNNEL), Date.now, relayVia(env), curseforge)
  }

  fetch(request: Request): Promise<Response> {
    return this.hub.handle(request)
  }
}
