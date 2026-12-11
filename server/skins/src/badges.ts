/**
 * Значки у ника (ROADMAP 39): Основатель, Ветеран, Спонсор, Plus.
 * Это не достижения и не роли: значок виден у ника в друзьях, в поддержке и в карточке игрока,
 * прав не даёт. Если значков несколько, игрок выбирает главный — его показываем рядом с ником.
 *
 * Считает сервер сам:
 *   Основатель — зарегистрировался до 31 декабря 2026 включительно (по Москве), навсегда;
 *   Ветеран / Ветеран II — аккаунту год / два;
 *   Спонсор — оплаченные покупки на 1000 ₽ и больше за всё время (подарки другим тоже считаются);
 *   Plus — пока активна подписка (plus:<ник> → {until}, ROADMAP 26).
 * Владелец может выдать или снять любой значок вручную (карточка игрока в админке).
 *
 * KV: badge:<ник> → {grant, revoke, main, spent}. spent — сумма оплаченных покупок; при первом
 * обращении собирается из истории покупок, дальше растёт при каждой оплате (shop.ts → addSpent).
 */
import { hubAdmin, owners, ROLE_DEFS, roleKeysOf, type AdminEnv, type Roles } from './admin-routes.ts'
import { paymentRecord, paymentsOf, type ShopEnv } from './shop.ts'

export const BADGES = [
  { id: 'plus', icon: '⭐', name: 'Plus', desc: 'Подписчик Hytpotchi Plus' },
  { id: 'sponsor', icon: '💎', name: 'Спонсор', desc: 'Поддержал Hytpotchi покупками на 1000 ₽ и больше' },
  { id: 'founder', icon: '🏛️', name: 'Основатель', desc: 'Пришёл в Hytpotchi в первый год — до 31 декабря 2026' },
  { id: 'veteran2', icon: '🏅', name: 'Ветеран II', desc: 'Два года с Hytpotchi' },
  { id: 'veteran', icon: '🎖️', name: 'Ветеран', desc: 'Год с Hytpotchi' },
] as const

export type BadgeId = (typeof BADGES)[number]['id']
/** Значок: обычный (BADGES) или значок роли команды (role_<роль>) */
export type Badge = { id: string; icon: string; name: string; desc: string }

/**
 * Значки ролей (решено с владельцем 2026-12-08): у каждой роли свой. Есть, пока есть роль; стоят
 * впереди обычных и по умолчанию главные, но игрок может выбрать другой главный или не показывать никакой.
 */
export const OWNER_BADGE: Badge = { id: 'role_owner', icon: '👑', name: 'Владелец', desc: 'Владелец Hytpotchi' }
/** Все значки ролей. Функцией, а не константой: admin-routes.ts и этот файл импортируют друг друга */
export function roleBadges(): Badge[] {
  return [
    OWNER_BADGE,
    ...ROLE_DEFS.map((d) => ({ id: `role_${d.key}`, icon: d.icon, name: d.name, desc: d.key === 'promoter' ? 'Партнёр-блогер Hytpotchi' : `Команда Hytpotchi: ${d.name.toLowerCase()}` })),
  ]
}

/** Значки ролей ника (порядок — по важности роли) */
export function roleBadgesOf(env: AdminEnv, roles: Partial<Roles> | null, nick: string): Badge[] {
  const out: Badge[] = []
  if (owners(env).includes(nick.toLowerCase())) out.push(OWNER_BADGE)
  const all = roleBadges()
  for (const key of roleKeysOf(roles, nick)) out.push(all.find((b) => b.id === `role_${key}`)!)
  return out
}

/** Списки ролей из хаба; нет хаба — пусто (значки ролей не покажем) */
async function rolesNow(env: AdminEnv): Promise<Roles | null> {
  if (!env.FRIENDS) return null
  try {
    return await hubAdmin<Roles>(env, 'roles')
  } catch {
    return null
  }
}

/** 1 января 2027, 00:00 по Москве: кто зарегистрировался раньше — Основатель */
export const FOUNDER_UNTIL = Date.UTC(2026, 11, 31, 21)
/** С какой суммы покупок значок «Спонсор» */
export const SPONSOR_FROM = 1000
const YEAR = 365 * 86_400_000
/** Сколько ников за раз отдаём списком (друзья, обращения) */
export const MAX_BATCH = 200

const IDS = BADGES.map((b) => b.id) as string[]

interface Stored {
  /** Выдано владельцем вручную */
  grant?: string[]
  /** Снято владельцем вручную (даже если положено автоматически) */
  revoke?: string[]
  /** Главный значок, который выбрал игрок; 'none' — не показывать никакой */
  main?: string | null
  /** Сумма оплаченных покупок, ₽ */
  spent?: number
  /** Счета, уже учтённые в spent (последние SPENT_ORDERS): повтор счёта сумму не удваивает */
  orders?: string[]
}

const SPENT_ORDERS = 100

const key = (nick: string) => `badge:${nick.toLowerCase()}`

async function stored(env: ShopEnv, nick: string): Promise<Stored> {
  return JSON.parse((await env.SKINS.get(key(nick))) ?? '{}') as Stored
}

async function save(env: ShopEnv, nick: string, s: Stored) {
  await env.SKINS.put(key(nick), JSON.stringify(s))
}

/** Сумма оплаченных покупок игрока по истории (только где он платил сам) */
async function spentFromHistory(env: ShopEnv, nick: string): Promise<number> {
  const lower = nick.toLowerCase()
  let sum = 0
  for (const id of await paymentsOf(env, nick)) {
    const r = await paymentRecord(env, id)
    if (r && r.status === 'succeeded' && r.nick.toLowerCase() === lower) sum += r.sum
  }
  return sum
}

/**
 * Сумма покупок: из записи значков, а если её ещё нет — собрать из истории и запомнить.
 * Ноль не запоминаем: иначе список друзей писал бы в KV по записи на каждого нового игрока
 * (запись на бесплатном тарифе — 1000 в сутки), а пересчёт без покупок — одно чтение.
 */
async function spentOf(env: ShopEnv, nick: string, s: Stored): Promise<number> {
  if (typeof s.spent === 'number') return s.spent
  const spent = await spentFromHistory(env, nick)
  if (spent > 0) {
    s.spent = spent
    await save(env, nick, s)
  }
  return spent
}

/**
 * Оплата прошла: прибавить к сумме покупок (возврат — минус). Вызывать до того, как счёт помечен
 * оплаченным в KV, иначе при первом сборе из истории этот же счёт посчитается дважды.
 * key — номер счёта (у возврата — «-номер»): повтор того же счёта сумму не меняет.
 */
export async function addSpent(env: ShopEnv, nick: string, sum: number, key?: string) {
  const s = await stored(env, nick)
  if (key && s.orders?.includes(key)) return
  const before = typeof s.spent === 'number' ? s.spent : await spentFromHistory(env, nick)
  s.spent = before + sum
  if (key) s.orders = [...(s.orders ?? []), key].slice(-SPENT_ORDERS)
  await save(env, nick, s)
}

async function plusUntil(env: ShopEnv, nick: string): Promise<number> {
  const raw = await env.SKINS.get(`plus:${nick.toLowerCase()}`)
  if (!raw) return 0
  try {
    return Number((JSON.parse(raw) as { until?: unknown }).until) || 0
  } catch {
    return 0
  }
}

/** Какие значки положены сами по себе — без ручных правок владельца */
export function autoBadges(facts: { created?: number; spent: number; plusUntil: number }, now: number): BadgeId[] {
  const out: BadgeId[] = []
  if (facts.plusUntil > now) out.push('plus')
  if (facts.spent >= SPONSOR_FROM) out.push('sponsor')
  if (facts.created && facts.created < FOUNDER_UNTIL) out.push('founder')
  const age = facts.created ? now - facts.created : 0
  if (age >= 2 * YEAR) out.push('veteran2')
  else if (age >= YEAR) out.push('veteran')
  return out
}

export interface PlayerBadges {
  /** Значки по порядку важности */
  badges: Badge[]
  /** Главный: выбранный игроком, иначе самый важный */
  main: Badge | null
}

function view(auto: BadgeId[], s: Stored, roles: Badge[] = []): PlayerBadges {
  const have = new Set<string>(auto)
  for (const id of s.grant ?? []) have.add(id)
  for (const id of s.revoke ?? []) have.delete(id)
  const badges: Badge[] = [...roles, ...BADGES.filter((b) => have.has(b.id))]
  const main = s.main === 'none' ? null : (badges.find((b) => b.id === s.main) ?? badges[0] ?? null)
  return { badges, main }
}

/** Дата регистрации ников — одним запросом к хабу */
async function createdOf(env: AdminEnv, nicks: string[]): Promise<Record<string, number>> {
  if (!env.FRIENDS || nicks.length === 0) return {}
  return (await hubAdmin<{ created: Record<string, number> }>(env, 'players/created', { nicks })).created ?? {}
}

/** Значки одного игрока (свои — в «Аккаунтах», чужие — в карточке игрока в админке) */
export async function badgesOf(env: AdminEnv, nick: string, now = Date.now()) {
  const lower = nick.toLowerCase()
  const [created, s, plus, roles] = await Promise.all([createdOf(env, [nick]), stored(env, nick), plusUntil(env, nick), rolesNow(env)])
  const spent = await spentOf(env, nick, s)
  const mine = roleBadgesOf(env, roles, nick)
  return {
    ...view(autoBadges({ created: created[lower], spent, plusUntil: plus }, now), s, mine),
    /** Все значки, которые можно получить, — первыми свои значки ролей */
    all: [...mine, ...BADGES] as Badge[],
    hidden: s.main === 'none',
    /** Когда зарегистрирован (null — нет такого аккаунта): профиль друга в лаунчере */
    created: created[lower] ?? null,
    /** Ручные правки владельца — для карточки игрока */
    grant: s.grant ?? [],
    revoke: s.revoke ?? [],
  }
}

/** Главные значки многих игроков: список друзей, обращения в поддержке. Ник → значок или null */
export async function mainBadges(env: AdminEnv, nicks: string[], now = Date.now()): Promise<Record<string, Badge | null>> {
  const unique = [...new Set(nicks.map((n) => n.toLowerCase()))].slice(0, MAX_BATCH)
  const [created, roles] = await Promise.all([createdOf(env, unique), rolesNow(env)])
  const out: Record<string, Badge | null> = {}
  await Promise.all(
    unique.map(async (nick) => {
      if (created[nick] === undefined) {
        out[nick] = null
        return
      }
      const [s, plus] = await Promise.all([stored(env, nick), plusUntil(env, nick)])
      const spent = await spentOf(env, nick, s)
      out[nick] = view(autoBadges({ created: created[nick], spent, plusUntil: plus }, now), s, roleBadgesOf(env, roles, nick)).main
    }),
  )
  return out
}

export class BadgeError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Игрок выбрал главный значок (null — самый важный сам) */
export async function setMain(env: AdminEnv, nick: string, id: unknown, now = Date.now()) {
  const s = await stored(env, nick)
  if (id === null || id === undefined || id === '') {
    s.main = null
  } else if (id === 'none') {
    s.main = 'none'
  } else {
    const mine = await badgesOf(env, nick, now)
    if (typeof id !== 'string' || !mine.badges.some((b) => b.id === id)) throw new BadgeError(400, 'Такого значка у вас нет')
    s.main = id
  }
  await save(env, nick, s)
  return badgesOf(env, nick, now)
}

/** Владелец: выдать (grant), снять (revoke) или вернуть как положено само (auto) */
export async function setManual(env: AdminEnv, nick: string, id: unknown, mode: unknown, now = Date.now()) {
  if (typeof id !== 'string' || !IDS.includes(id)) throw new BadgeError(400, 'Нет такого значка')
  if (mode !== 'grant' && mode !== 'revoke' && mode !== 'auto') throw new BadgeError(400, 'mode: grant, revoke или auto')
  const s = await stored(env, nick)
  s.grant = (s.grant ?? []).filter((x) => x !== id)
  s.revoke = (s.revoke ?? []).filter((x) => x !== id)
  if (mode === 'grant') s.grant.push(id)
  if (mode === 'revoke') s.revoke.push(id)
  await save(env, nick, s)
  return badgesOf(env, nick, now)
}
