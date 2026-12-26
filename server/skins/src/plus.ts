/**
 * Подписка Hytpotchi Plus (ROADMAP 26). 499 ₽ за 30 дней, продление вручную (без автосписаний), можно подарить.
 * Только косметика и удобство — никаких преимуществ в игре.
 *
 * Пока подписка активна: −20% на косметику (с акциями не складывается — берётся бо́льшая скидка), значок ⭐ Plus и
 * золотой ник, все платные темы лаунчера, плащ Plus (переключатель «Плащ Plus / мой плащ»), красивый профиль на сайте,
 * сохранённые образы (в лаунчере; без подписки — только первый), голос за предмет следующего месяца, пробник другу.
 * Предмет месяца: был подписчиком (оплаченным, не пробником) хотя бы день в месяце — предмет остаётся навсегда.
 *
 * KV:
 *   plus:<ник>       → PlusRecord
 *   plus:config      → PlusConfig (цена, скидка, предметы месяцев, голосование, плащ)
 *   plus:index       → старый список подписчиков; перенесён в хаб (plusindex.ts), больше не пишется
 *   plus:broken:<ник> → исходник повреждённой записи, отложенный перед перезаписью (аудит 1.3);
 *                       plus:config:broken — то же для настроек
 *   plus:dev:<хеш>   → ник: на этом компьютере уже брали пробник (метка компьютера, как в «Пригласи друга»)
 *
 * Покупка — обычный счёт LAVA с товаром plus_30d (shop.ts): после оплаты until = max(until, сейчас) + 30 дней.
 */
import { CATALOG } from './cosmetics.ts'
import { grant, owned, type ShopEnv } from './shop.ts'

export const PLUS_ITEM = 'plus_30d'
export const PLUS_DAYS = 30
export const TRIAL_DAYS = 3
const DAY = 86_400_000

/** Готовые фоны профиля на сайте (id → подпись); картинки — на сайте */
export const PROFILE_BGS = ['aurora', 'sunset', 'night', 'forest', 'nether', 'end'] as const

export interface PlusPeriod {
  from: number
  to: number
  days: number
  /** paid — оплата, gift — подарок (кто), admin — выдал админ, trial — пробник, refund — возврат (минус дни) */
  kind: 'paid' | 'gift' | 'admin' | 'trial' | 'refund' | 'adjust' | 'revoke'
  orderId?: string
  by?: string
}

export interface PlusRecord {
  /** До какого момента работает подписка (с пробником) */
  until: number
  /** До какого момента оплачена (без пробника) — от неё зависит предмет месяца */
  paidUntil: number
  /** Месяцы (YYYY-MM по Москве), в которые был оплаченным подписчиком */
  months: string[]
  history: PlusPeriod[]
  capeMode?: 'plus' | 'own'
  /** Месяц, в котором подписчик уже дарил пробник */
  trialGiven?: string
  /** Пробник от друга ждёт, пока его примут в лаунчере (нужна метка компьютера) */
  trialPending?: { from: string; at: number }
  profile?: { bg: string; caption: string }
  /** Отправленные напоминания: `<until>:3` и `<until>:1` */
  reminded?: string[]
}

export interface PlusConfig {
  price: number
  discount: number
  /** Предмет месяца, выбранный админом: YYYY-MM → id предмета */
  monthItems: Record<string, string>
  /** Голосование за предмет месяца: YYYY-MM (за какой месяц) → варианты и голоса */
  vote: Record<string, { options: string[]; votes: Record<string, string> }>
  /** Статический плащ Plus: хеш текстуры (tex:<хеш>) */
  cape?: string
  /** Анимированный плащ Plus: хеш PNG, где кадры обычного плаща идут сверху вниз (см. validAnimatedCape) */
  animatedCape?: string
}

export class PlusError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

/** Месяц по Москве: YYYY-MM */
export const monthOf = (ms: number) => new Date(ms + 3 * 3_600_000).toISOString().slice(0, 7)
/** Следующий месяц после YYYY-MM */
export function nextMonth(m: string): string {
  const [y, mo] = m.split('-').map(Number)
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`
}
/** Голосование за следующий месяц открыто в последние 14 дней месяца (по Москве) */
export function voteOpen(now: number): boolean {
  const d = new Date(now + 3 * 3_600_000)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  return d.getUTCDate() > last - 14
}

const emptyRecord = (): PlusRecord => ({ until: 0, paidUntil: 0, months: [], history: [] })

/** Номер записи для лога — без ника (аудит 1.3: в логах Cloudflare не должно быть персональных данных) */
function logId(key: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * Повреждённые записи (аудит 1.3): не разобрался JSON или не тот вид. Читаем как «Plus нет», чтобы не падали
 * друзья, магазин и игра; перед первой перезаписью исходник откладываем в plus:broken:<ник> — владелец
 * восстановит по нему и по ежедневной копии. Исходник держим здесь, а не в самой записи (её отдаём наружу).
 */
const brokenRaw = new WeakMap<object, string>()

const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v)

/** Запись подписки из KV: null — повреждена */
function parseRecord(raw: string): PlusRecord | null {
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const r = { ...emptyRecord(), ...(v as Partial<PlusRecord>) }
  if (!finite(r.until) || !finite(r.paidUntil) || !Array.isArray(r.months) || !Array.isArray(r.history)) return null
  if (r.history.some((h) => !h || typeof h !== 'object' || !finite(h.from) || !finite(h.to))) return null
  if (r.reminded !== undefined && !Array.isArray(r.reminded)) return null
  return r
}

export async function plusRecord(env: ShopEnv, nick: string): Promise<PlusRecord> {
  const key = `plus:${nick.toLowerCase()}`
  const raw = await env.SKINS.get(key)
  if (!raw) return emptyRecord()
  const rec = parseRecord(raw)
  if (rec) return rec
  console.error(`Plus: повреждённая запись подписки #${logId(key)} — читаю как «нет подписки»`)
  const empty = emptyRecord()
  brokenRaw.set(empty, raw)
  return empty
}

/** Отложить повреждённый исходник перед перезаписью в to (один раз: первая копия — самая ценная) */
async function keepBroken(env: ShopEnv, key: string, to: string, obj: object) {
  const raw = brokenRaw.get(obj)
  if (raw === undefined) return
  if ((await env.SKINS.get(to)) === null) await env.SKINS.put(to, raw)
  brokenRaw.delete(obj)
  console.error(`Plus: повреждённая запись #${logId(key)} отложена и перезаписана`)
}

async function saveRecord(env: ShopEnv, nick: string, rec: PlusRecord) {
  const key = `plus:${nick.toLowerCase()}`
  rec.history = rec.history.slice(-60)
  await keepBroken(env, key, `plus:broken:${nick.toLowerCase()}`, rec)
  await env.SKINS.put(key, JSON.stringify(rec))
  // Список подписчиков в хабе (plusindex.ts): только у кого Plus хоть раз был
  if (rec.history.length) await indexSet(env, nick, rec)
}

const DEFAULT_CONFIG = (): PlusConfig => ({ price: 499, discount: 20, monthItems: {}, vote: {} })

export async function plusConfig(env: ShopEnv): Promise<PlusConfig> {
  const raw = await env.SKINS.get('plus:config')
  let c: Partial<PlusConfig> = {}
  let broken = false
  if (raw) {
    try {
      const v = JSON.parse(raw) as unknown
      if (v && typeof v === 'object' && !Array.isArray(v)) c = v as Partial<PlusConfig>
      else broken = true
    } catch {
      broken = true
    }
  }
  const d = DEFAULT_CONFIG()
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)
  const out: PlusConfig = {
    price: finite(c.price) ? c.price! : d.price,
    discount: finite(c.discount) ? c.discount! : d.discount,
    monthItems: (obj(c.monthItems) as PlusConfig['monthItems']) ?? {},
    vote: (obj(c.vote) as PlusConfig['vote']) ?? {},
    cape: typeof c.cape === 'string' ? c.cape : undefined,
    animatedCape: typeof c.animatedCape === 'string' ? c.animatedCape : undefined,
  }
  if (broken) {
    console.error('Plus: повреждены настройки plus:config — цена и скидка по умолчанию')
    brokenRaw.set(out, raw!)
  }
  return out
}

async function saveConfig(env: ShopEnv, c: PlusConfig) {
  await keepBroken(env, 'plus:config', 'plus:config:broken', c)
  await env.SKINS.put('plus:config', JSON.stringify(c))
}

// ── Список подписчиков (plusindex.ts в хабе) ────────────────────────────────

async function hubPlus<T>(env: ShopEnv, op: string, body: Record<string, unknown>): Promise<T> {
  const res = await env.FRIENDS!.get(env.FRIENDS!.idFromName('hub')).fetch(
    new Request(`https://hub/internal/admin/plus/index/${op}`, { method: 'POST', body: JSON.stringify(body) }),
  )
  if (!res.ok) throw new Error(`Список подписчиков Plus: хаб ответил ${res.status}`)
  return (await res.json()) as T
}

/** Записать подписчика в список хаба. Не вышло — не мешаем покупке: крон всё равно перечитывает подписку из KV */
async function indexSet(env: ShopEnv, nick: string, rec: PlusRecord) {
  if (!env.FRIENDS) return
  try {
    await hubPlus(env, 'set', { nick: nick.toLowerCase(), until: rec.until, paidUntil: rec.paidUntil })
  } catch (e) {
    console.error(`Plus: список подписчиков не обновлён (#${logId(nick.toLowerCase())})`, e)
  }
}

/** Старый список plus:index (до хаба): только для переноса */
async function oldIndex(env: ShopEnv): Promise<string[]> {
  const raw = await env.SKINS.get('plus:index')
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  } catch {
    /* ниже — в лог */
  }
  console.error('Plus: старый список plus:index повреждён — переносить нечего')
  return []
}

/** Перенести старый plus:index в хаб (один раз; потом хаб помнит, что перенос был) */
async function migrateIndex(env: ShopEnv) {
  const entries = []
  for (const nick of await oldIndex(env)) {
    const rec = await plusRecord(env, nick)
    entries.push({ nick, until: rec.until, paidUntil: rec.paidUntil })
  }
  const r = await hubPlus<{ added: number }>(env, 'import', { entries })
  console.log('Plus: список подписчиков перенесён в хаб', JSON.stringify(r))
}

/** Все, у кого Plus хоть раз был (админка) */
export async function plusIndex(env: ShopEnv): Promise<string[]> {
  if (!env.FRIENDS) return oldIndex(env)
  let r = await hubPlus<{ entries: { nick: string }[]; migrated: boolean }>(env, 'all', {})
  if (!r.migrated) {
    await migrateIndex(env)
    r = await hubPlus(env, 'all', {})
  }
  return r.entries.map((e) => e.nick)
}

/** Кому пора: подписка кончается в ближайшие 3 дня; daily — ещё оплаченные за последние 40 дней */
async function dueIndex(env: ShopEnv, now: number, daily: boolean): Promise<string[]> {
  if (!env.FRIENDS) return oldIndex(env)
  let r = await hubPlus<{ nicks: string[]; migrated: boolean }>(env, 'due', { now, daily })
  if (!r.migrated) {
    await migrateIndex(env)
    r = await hubPlus(env, 'due', { now, daily })
  }
  return r.nicks
}

/** Предмет месяца: выбранный админом, иначе победитель голосования (при равенстве — первый вариант) */
export function monthItemFor(c: PlusConfig, month: string): string | null {
  if (c.monthItems[month]) return c.monthItems[month]
  const v = c.vote[month]
  if (!v || !v.options.length || !Object.keys(v.votes).length) return null
  const count = new Map(v.options.map((o) => [o, 0]))
  for (const id of Object.values(v.votes)) if (count.has(id)) count.set(id, count.get(id)! + 1)
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0][0]
}

export const plusActive = (rec: PlusRecord, now = Date.now()) => rec.until > now

/** Предметы месяца (выбранные и победители голосований): в магазине не продаются ни поштучно, ни в наборе */
export function exclusiveItems(c: PlusConfig): Set<string> {
  return new Set([...Object.values(c.monthItems), ...Object.keys(c.vote).map((m) => monthItemFor(c, m))].filter((x): x is string => !!x))
}

/** Скидка подписчика в % (0 — подписки нет) */
export async function plusDiscountFor(env: ShopEnv, nick: string, now = Date.now()): Promise<number> {
  const rec = await plusRecord(env, nick)
  return plusActive(rec, now) ? (await plusConfig(env)).discount : 0
}

/** Цена для подписчика: бо́льшая из скидок (акция или Plus), не складывая */
export function plusPrice(base: number, sale: number, discount: number): number {
  if (discount <= 0 || base <= 0) return sale
  return Math.min(sale, Math.max(1, Math.round((base * (100 - discount)) / 100)))
}

/** Выдать предметы месяцев, в которые игрок был оплаченным подписчиком (если у месяца уже есть предмет) */
async function grantMonthItems(env: ShopEnv, nick: string, rec: PlusRecord, c: PlusConfig): Promise<string[]> {
  const have = await owned(env, nick)
  const add = rec.months.map((m) => monthItemFor(c, m)).filter((id): id is string => !!id && !have.includes(id) && CATALOG.some((x) => x.id === id))
  if (add.length) await grant(env, nick, [...new Set(add)])
  return add
}

/**
 * Месяцы, которые покрыты оплаченными периодами (покупка, подарок, выдача админом) до «сейчас».
 * Считаем по истории, а не по входам: игрок мог не открывать лаунчер весь оплаченный месяц, но предмет ему положен.
 * Конец периода — не позже paidUntil (возврат укорачивает его).
 */
function paidMonths(rec: PlusRecord, now: number): string[] {
  const out = new Set<string>()
  for (const h of rec.history) {
    if (h.kind !== 'paid' && h.kind !== 'gift' && h.kind !== 'admin' && h.kind !== 'adjust') continue
    const end = Math.min(h.to, rec.paidUntil, now)
    if (end <= h.from) continue
    const last = monthOf(end)
    for (let m = monthOf(h.from); m <= last; m = nextMonth(m)) out.add(m)
  }
  return [...out]
}

/** Отметить оплаченные месяцы, которых ещё нет в списке, и выдать их предметы */
export async function ensureMonth(env: ShopEnv, nick: string, now = Date.now()): Promise<PlusRecord> {
  const rec = await plusRecord(env, nick)
  const missing = paidMonths(rec, now).filter((m) => !rec.months.includes(m))
  if (missing.length) {
    rec.months = [...rec.months, ...missing].sort()
    await saveRecord(env, nick, rec)
  }
  if (rec.months.length) await grantMonthItems(env, nick, rec, await plusConfig(env))
  return rec
}

/** Продлить подписку на days дней. Продление раньше срока не сгорает: от max(until, сейчас) */
export async function extendPlus(
  env: ShopEnv,
  nick: string,
  days: number,
  info: { kind: PlusPeriod['kind']; orderId?: string; by?: string },
  now = Date.now(),
): Promise<PlusRecord> {
  const rec = await plusRecord(env, nick)
  if (info.orderId && rec.history.some((h) => h.orderId === info.orderId && h.kind !== 'refund')) return rec
  const from = Math.max(rec.until, now)
  rec.until = from + days * DAY
  if (info.kind !== 'trial') {
    rec.paidUntil = Math.max(rec.paidUntil, now) + days * DAY
    const cur = monthOf(now)
    if (!rec.months.includes(cur)) rec.months.push(cur)
  }
  rec.history.push({ from, to: rec.until, days, kind: info.kind, ...(info.orderId && { orderId: info.orderId }), ...(info.by && { by: info.by }) })
  await saveRecord(env, nick, rec)
  if (info.kind !== 'trial') await grantMonthItems(env, nick, rec, await plusConfig(env))
  return rec
}

/** Возврат денег за подписку: укоротить на оплаченные дни (не раньше «сейчас»). Предметы месяцев остаются */
export async function shortenPlus(env: ShopEnv, nick: string, days: number, orderId: string, now = Date.now()): Promise<PlusRecord> {
  const rec = await plusRecord(env, nick)
  if (rec.history.some((h) => h.orderId === orderId && h.kind === 'refund')) return rec
  rec.until = Math.max(now, rec.until - days * DAY)
  rec.paidUntil = Math.max(now, rec.paidUntil - days * DAY)
  rec.history.push({ from: now, to: rec.until, days: -days, kind: 'refund', orderId })
  await saveRecord(env, nick, rec)
  return rec
}

/** Что видит игрок на экране «Plus» */
export async function plusView(env: ShopEnv, nick: string, now = Date.now()) {
  const rec = await ensureMonth(env, nick, now)
  const c = await plusConfig(env)
  const cur = monthOf(now)
  const next = nextMonth(cur)
  const active = plusActive(rec, now)
  const paid = rec.paidUntil > now
  const vote = c.vote[next]
  return {
    active,
    until: rec.until || null,
    paid,
    trialOnly: active && !paid,
    price: c.price,
    discount: c.discount,
    monthItem: monthItemFor(c, cur),
    months: rec.months,
    capeMode: rec.capeMode ?? 'plus',
    cape: !!c.cape,
    animatedCape: !!c.animatedCape,
    everHad: rec.history.length > 0,
    trial: {
      canGive: paid && rec.trialGiven !== cur,
      pending: rec.trialPending ?? null,
    },
    vote: vote && vote.options.length ? { month: next, open: voteOpen(now), options: vote.options, my: vote.votes[nick.toLowerCase()] ?? null } : null,
    profile: rec.profile ?? null,
    bgs: PROFILE_BGS,
  }
}

/** Подписчик дарит другу пробник на 3 дня: раз в месяц, только тем, у кого Plus никогда не было */
export async function giveTrial(env: ShopEnv, nick: string, to: string, now = Date.now()) {
  if (nick.toLowerCase() === to.toLowerCase()) throw new PlusError('Себе пробник подарить нельзя')
  const me = await plusRecord(env, nick)
  if (me.paidUntil <= now) throw new PlusError('Дарить пробник могут подписчики Plus', 403)
  const cur = monthOf(now)
  if (me.trialGiven === cur) throw new PlusError('В этом месяце вы уже дарили пробник — следующий в начале месяца', 409)
  const them = await plusRecord(env, to)
  if (them.history.length || them.trialPending) throw new PlusError(`У ${to} уже был Plus или пробник — пробник только для новых`, 409)
  them.trialPending = { from: nick, at: now }
  me.trialGiven = cur
  await saveRecord(env, to, them)
  await saveRecord(env, nick, me)
  return { ok: true }
}

/** Принять пробник: одна на аккаунт и на компьютер (хеш метки компьютера) */
export async function claimTrial(env: ShopEnv, nick: string, device: unknown, now = Date.now()) {
  if (typeof device !== 'string' || !/^[0-9a-f]{32}$/.test(device)) throw new PlusError('Обновите лаунчер, чтобы принять пробник')
  const rec = await plusRecord(env, nick)
  if (!rec.trialPending) throw new PlusError('Пробника нет', 404)
  if (rec.history.length) throw new PlusError('Пробник — только для тех, у кого Plus ещё не было', 409)
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`plus:${device}`))), (b) => b.toString(16).padStart(2, '0')).join('')
  const used = await env.SKINS.get(`plus:dev:${hash}`)
  if (used && used !== nick.toLowerCase()) throw new PlusError('На этом компьютере пробник уже брали', 409)
  await env.SKINS.put(`plus:dev:${hash}`, nick.toLowerCase())
  const from = rec.trialPending.from
  const r = await plusRecord(env, nick)
  delete r.trialPending
  await saveRecord(env, nick, r)
  await extendPlus(env, nick, TRIAL_DAYS, { kind: 'trial', by: from }, now)
  return { ok: true, from }
}

/** Голос подписчика за предмет следующего месяца */
export async function votePlus(env: ShopEnv, nick: string, item: unknown, now = Date.now()) {
  const rec = await plusRecord(env, nick)
  if (rec.paidUntil <= now) throw new PlusError('Голосуют подписчики Plus', 403)
  if (!voteOpen(now)) throw new PlusError('Голосование открывается за две недели до конца месяца')
  const c = await plusConfig(env)
  const month = nextMonth(monthOf(now))
  const v = c.vote[month]
  if (!v || typeof item !== 'string' || !v.options.includes(item)) throw new PlusError('Нет такого варианта')
  if (c.monthItems[month]) throw new PlusError('Предмет этого месяца уже выбран')
  v.votes[nick.toLowerCase()] = item
  await saveConfig(env, c)
  return { ok: true, my: item }
}

export async function setCapeMode(env: ShopEnv, nick: string, mode: unknown) {
  if (mode !== 'plus' && mode !== 'own') throw new PlusError('Плащ: plus или own')
  const rec = await plusRecord(env, nick)
  rec.capeMode = mode
  await saveRecord(env, nick, rec)
  return { capeMode: mode }
}

export async function setProfile(env: ShopEnv, nick: string, bg: unknown, caption: unknown, now = Date.now()) {
  const rec = await plusRecord(env, nick)
  if (!plusActive(rec, now)) throw new PlusError('Красивый профиль — для подписчиков Plus', 403)
  if (typeof bg !== 'string' || !(PROFILE_BGS as readonly string[]).includes(bg)) throw new PlusError('Нет такого фона')
  // Strip control characters from the public caption.
  // oxlint-disable-next-line no-control-regex
  const text = (typeof caption === 'string' ? caption : '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60)
  rec.profile = { bg, caption: text }
  await saveRecord(env, nick, rec)
  return { profile: rec.profile }
}

/** Плащ для игры и сайта: Plus-плащ, если подписка активна и игрок его не выключил; иначе свой */
export async function capeFor(env: ShopEnv, nick: string, own: string | null, now = Date.now()): Promise<string | null> {
  const rec = await plusRecord(env, nick)
  if (!plusActive(rec, now) || rec.capeMode === 'own') return own
  return (await plusConfig(env)).cape ?? own
}

/**
 * Анимированный плащ для мода: хеш текстуры, если подписка активна, игрок не выбрал свой плащ и
 * анимированный плащ загружен в админке; иначе null (мод рисует обычный плащ из профиля)
 */
export async function animatedCapeFor(env: ShopEnv, nick: string, now = Date.now()): Promise<string | null> {
  const rec = await plusRecord(env, nick)
  if (!plusActive(rec, now) || rec.capeMode === 'own') return null
  return (await plusConfig(env)).animatedCape ?? null
}

/** Для сайта: золотой ник и красивый профиль */
export async function publicPlus(env: ShopEnv, nick: string, now = Date.now()) {
  const rec = await plusRecord(env, nick)
  if (!plusActive(rec, now)) return null
  return { bg: rec.profile?.bg ?? null, caption: rec.profile?.caption ?? '' }
}

/** Из списка ников — у кого Plus сейчас (золотой ник в друзьях и в поддержке) */
export async function plusOf(env: ShopEnv, nicks: string[], now = Date.now()): Promise<string[]> {
  const out: string[] = []
  for (const n of nicks) if (plusActive(await plusRecord(env, n), now)) out.push(n)
  return out
}

/**
 * Крон раз в день: напомнить за 3 дня и в последний день — «Plus заканчивается».
 * notify(nick, text, action) — колокольчик и Windows в лаунчере; action — кнопка «Продлить» / «Оформить» (вкладка «Plus»).
 */
export async function plusReminders(
  env: ShopEnv,
  notify: (nick: string, text: string, action: { go: 'plus'; label: string }) => Promise<void>,
  now = Date.now(),
) {
  let sent = 0
  // Раз в сутки (в 03:00 МСК) — выдать предметы месяцев тем, кто был оплаченным подписчиком, даже если они не заходили
  const daily = new Date(now).getUTCHours() === 0
  // Хаб отдаёт только тех, кому пора (plusindex.ts): не читаем каждого подписчика каждый час
  for (const nick of await dueIndex(env, now, daily)) {
    let rec = await plusRecord(env, nick)
    if (daily && rec.paidUntil > now - 40 * DAY) {
      try {
        rec = await ensureMonth(env, nick, now)
      } catch (e) {
        console.error('Plus: предметы месяца', nick, e)
      }
    }
    if (!plusActive(rec, now)) continue
    const left = rec.until - now
    const key = left <= DAY ? `${rec.until}:1` : left <= 3 * DAY ? `${rec.until}:3` : null
    if (!key || rec.reminded?.includes(key)) continue
    const what = rec.paidUntil > now ? 'Plus' : 'Пробник Plus'
    const act = rec.paidUntil > now ? 'продлить' : 'оформить подписку'
    const text = `⭐ ${what} ${left <= DAY ? 'заканчивается сегодня' : 'закончится через 3 дня'} — ${act} можно во вкладке «Plus» в лаунчере`
    try {
      await notify(nick, text, { go: 'plus', label: rec.paidUntil > now ? 'Продлить' : 'Оформить' })
      rec.reminded = [...(rec.reminded ?? []), key].slice(-6)
      await saveRecord(env, nick, rec)
      sent++
    } catch (e) {
      console.error('Plus: напоминание', nick, e)
    }
  }
  return { sent }
}

// ── Админка ─────────────────────────────────────────────────────────────────

/** Plus в карточке игрока (админка → «Игроки»): null — подписки и пробника никогда не было */
export async function plusAdminCard(env: ShopEnv, nick: string, now = Date.now()) {
  const rec = await plusRecord(env, nick)
  if (!rec.history.length && !rec.trialPending) return null
  const active = plusActive(rec, now)
  return {
    active,
    trial: active && rec.paidUntil <= now,
    until: rec.until,
    paidUntil: rec.paidUntil,
    months: rec.months,
    trialPending: rec.trialPending ?? null,
    // Последние 20 периодов, новые сверху
    history: rec.history.slice(-20).reverse(),
  }
}

export async function plusAdminList(env: ShopEnv, now = Date.now()) {
  const subs = []
  let active = 0
  let renewed = 0
  let lapsed = 0
  for (const nick of await plusIndex(env)) {
    const rec = await plusRecord(env, nick)
    const on = plusActive(rec, now)
    const paidPeriods = rec.history.filter((h) => h.kind === 'paid' || h.kind === 'gift' || h.kind === 'admin').length
    if (on) active++
    if (on && paidPeriods > 1) renewed++
    if (!on && paidPeriods > 0) lapsed++
    subs.push({ nick, until: rec.until, paidUntil: rec.paidUntil, active: on, trialOnly: on && rec.paidUntil <= now, months: rec.months.length, periods: paidPeriods })
  }
  subs.sort((a, b) => Number(b.active) - Number(a.active) || b.until - a.until)
  const c = await plusConfig(env)
  const cur = monthOf(now)
  const months = [cur, nextMonth(cur), nextMonth(nextMonth(cur))]
  return {
    subs,
    stats: { active, renewed, lapsed, total: subs.length },
    config: { price: c.price, discount: c.discount, cape: c.cape ?? null, animatedCape: c.animatedCape ?? null },
    months: months.map((m) => ({
      month: m,
      item: c.monthItems[m] ?? null,
      winner: c.monthItems[m] ? null : monthItemFor(c, m),
      vote: c.vote[m] ? { options: c.vote[m].options, counts: Object.fromEntries(c.vote[m].options.map((o) => [o, Object.values(c.vote[m].votes).filter((v) => v === o).length])) } : null,
    })),
  }
}

export async function plusAdminGrant(env: ShopEnv, nick: string, days: unknown, by: string, now = Date.now()) {
  const d = Number(days)
  if (!Number.isInteger(d) || d < 1 || d > 365) throw new PlusError('Дней: от 1 до 365')
  return extendPlus(env, nick, d, { kind: 'admin', by }, now)
}

export async function plusAdminAdjust(env: ShopEnv, nick: string, days: unknown, expected: unknown, by: string, now = Date.now()) {
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 365) throw new PlusError('Остаток должен быть от 0 до 365 дней')
  const rec = await plusRecord(env, nick)
  if (rec.until !== expected || rec.until <= now) throw new PlusError('Срок изменился. Обновите список подписчиков', 409)
  const until = now + days * DAY
  if (rec.paidUntil > now) rec.paidUntil = Math.min(until, rec.paidUntil + Math.max(0, until - rec.until))
  rec.until = until
  rec.history.push({ kind: days ? 'adjust' : 'revoke', from: now, to: until, by, days })
  await saveRecord(env, nick, rec)
  return rec
}

export async function plusAdminConfig(env: ShopEnv, body: Record<string, unknown>, now = Date.now()) {
  const c = await plusConfig(env)
  if (body.price !== undefined) {
    const p = Number(body.price)
    if (!Number.isInteger(p) || p < 49 || p > 5000) throw new PlusError('Цена: от 49 до 5000 ₽')
    c.price = p
  }
  if (body.discount !== undefined) {
    const d = Number(body.discount)
    if (!Number.isInteger(d) || d < 0 || d > 50) throw new PlusError('Скидка: от 0 до 50%')
    c.discount = d
  }
  const cur = monthOf(now)
  const allowed = [cur, nextMonth(cur), nextMonth(nextMonth(cur))]
  const known = (id: unknown) => typeof id === 'string' && CATALOG.some((x) => x.id === id && !x.draft)
  if (body.month !== undefined) {
    const m = String(body.month)
    if (!allowed.includes(m)) throw new PlusError('Месяц: текущий или два следующих')
    if (body.item !== undefined) {
      if (body.item === null || body.item === '') delete c.monthItems[m]
      else if (!known(body.item)) throw new PlusError('Нет такого предмета')
      else c.monthItems[m] = String(body.item)
    }
    if (body.options !== undefined) {
      const opts = Array.isArray(body.options) ? [...new Set(body.options.map(String))] : []
      if (opts.length && (opts.length < 2 || opts.length > 3 || !opts.every(known))) throw new PlusError('Вариантов для голосования: 2 или 3 предмета')
      if (!opts.length) delete c.vote[m]
      else c.vote[m] = { options: opts, votes: Object.fromEntries(Object.entries(c.vote[m]?.votes ?? {}).filter(([, v]) => opts.includes(v))) }
    }
  }
  if (typeof body.capeHash === 'string' || body.capeHash === null) c.cape = body.capeHash ?? undefined
  if (typeof body.animatedCapeHash === 'string' || body.animatedCapeHash === null) c.animatedCape = body.animatedCapeHash ?? undefined
  await saveConfig(env, c)
  return plusAdminList(env, now)
}

/** Самая большая высота PNG анимированного плаща: выше многие видеокарты текстуру не примут */
export const MAX_ANIMATED_CAPE_HEIGHT = 8192

/**
 * PNG анимированного плаща Plus: кадры — обычные плащи (ширина 64/128/256/512, высота кадра =
 * ширина / 2), сложенные сверху вниз, как анимированные текстуры Minecraft. Кадров 2…64,
 * высота всей картинки до 8192, файл до 512 КБ
 */
export function validAnimatedCape(bytes: Uint8Array): boolean {
  if (bytes.length < 33 || bytes.length > 512 * 1024) return false
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (!sig.every((b, i) => bytes[i] === b)) return false
  const v = new DataView(bytes.buffer, bytes.byteOffset)
  const w = v.getUint32(16)
  const h = v.getUint32(20)
  if (![64, 128, 256, 512].includes(w) || h > MAX_ANIMATED_CAPE_HEIGHT) return false
  const frame = w / 2
  if (h % frame !== 0) return false
  const frames = h / frame
  return frames >= 2 && frames <= 64
}

/** PNG обычного плаща Plus: 64×32 … 512×256 (2:1), до 256 КБ */
export function validCapePng(bytes: Uint8Array): boolean {
  if (bytes.length < 33 || bytes.length > 256 * 1024) return false
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (!sig.every((b, i) => bytes[i] === b)) return false
  const v = new DataView(bytes.buffer, bytes.byteOffset)
  const w = v.getUint32(16)
  const h = v.getUint32(20)
  return [64, 128, 256, 512].includes(w) && h * 2 === w
}
