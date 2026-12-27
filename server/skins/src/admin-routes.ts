/**
 * Админка и служебные запросы лаунчера.
 *
 * Для всех (лаунчер и сайт):
 *   GET  /api/announcement                 → {announcement: {text, at} | null}
 *   POST /api/crash {report}          [🔑?] → {id}      отчёт о вылете игры (токен необязателен)
 *   POST /api/stats/join {path}        [🔑] → {ok}      каким путём гость вошёл в мир друга
 *   POST /api/support/status           [🔑] → {adminsOnline, thread}   «Написать админу»
 *   POST /api/support/send {text, crashId?} [🔑] → {thread}
 *
 * Админке (POST /api/admin/<действие>, токен аккаунта Hytpotchi). Роли:
 *   владелец (ADMIN_NICKS) и админ — всё; «Поддержка» — обращения игроков и карточка игрока
 *   (только смотреть); 3D-модельер — свои черновики моделей (models*, кроме approve/reject).
 *   me                                 → {admin, owner, role, access, nick, unread, review}
 *       access — разделы вкладки «Админ», которые ему видны; review — модели на рассмотрении
 *   support                            → {threads}                переписки игроков
 *   support/thread {userId}            → {thread}                 (отмечается прочитанной)
 *   support/reply {userId, text}       → {thread}
 *   support/escalate {userId, on?}     → {thread}                 «Поддержка» передаёт админу (on: false — вернуть)
 *   support/close {userId, status}     → {ticket}                 resolved | closed: в архив, у игрока — надпись
 *   support/archive {status?, userId?} → {tickets}                решённые и закрытые обращения
 *   support/archived {id}              → {ticket}
 *   support/block {userId, on?, days?, reason?} → {block}         запрет писать в поддержку (days нет — навсегда)
 *   admins {add?, remove?, role?}      → {owners, admins, support, modelers}
 *       role: admin (по умолчанию; менять — только владельцам) | support | modeler | smm (владельцы и админы)
 *             | promoter (ещё и SMM; ему отвечаем только {promoters})
 *   stats                              → {players, day, week, month, chart}
 *   crashes {id?, limit?, groups?}     → {crashes} | {crash} | {groups}  groups: одинаковые причины вместе (ROADMAP 3)
 *   player {nick}                      → карточка игрока: аккаунт, купленное, счета
 *   shots {nick} → {userId, shots}; shots/get {userId, id, kind, n} → {data}; shots/delete {userId, id}
 *                                      скриншоты в профиле игрока (shots.ts; убирать — только админы)
 *   payment/recheck {id}               → {status}                 перепроверить счёт у LAVA
 *   announce {text}                    → {announcement}           пустой text — убрать
 *   sales                              → {holidays, custom}
 *   sales/save {sale}                  → {holidays, custom}       создать или изменить свою акцию
 *   sales/delete {id}                  → {holidays, custom}
 *   sales/holiday {id, enabled}        → {holidays, custom}       включить / отключить праздник
 *   sales/window {id, from, to}        → то же   даты продажи предмета; обе пустые — продаётся всегда
 *   sales/set {set}, sales/unset {id}  → то же   постоянный набор: сохранить / удалить
 *   holiday                            → {config, active}         праздничное оформление (см. holiday.ts)
 *   holiday/set {mode?, gift?}         → {config, active}
 *   referral                           → {config, stats}          «Пригласи друга»: награды (referral.ts)
 *   referral/set {friend, three}       → {config, stats}          id предметов; friend: null — приглашения выключены
 *   polls                              → {polls}   опросы (polls.ts); polls/save {question, options, end}, polls/close {id}, polls/remove {id}
 *   server                             → {backups, monitor, telegram, backupReady}   только владельцу
 *   server/backup                      → {snapshot}               сделать копию сейчас
 *   server/link {date}                 → {url}                    одноразовая ссылка на скачивание (10 мин)
 *   server/test                        → {sent}                   пробное сообщение в Telegram
 *   cosmetics …                        — см. index.ts (выдача и изъятие предметов)
 *   models, models/save, models/delete — 3D-модели косметики из лаунчера (см. cosmetics-custom.ts)
 *   models/submit {id}                 — модельер отправляет черновик на рассмотрение
 *   models/approve {id, name?, price?} — админ: в магазин, автору — бесплатно
 *   models/reject {id, note}           — админ: вернуть автору с комментарием
 *   models/publish {id}                — админ: свой черновик (models/save {draft: true}) — сразу в магазин
 *   models/wear {id, on}               → {items}   модельер надевает свой черновик, чтобы проверить в игре
 *   models/states                      → {retired, removed}  сняты с продажи / убраны полностью
 *   models/state {id, state}           → то же   state: sale | retired (у купивших остаётся) | removed (нет ни у кого)
 *   SMM и блогеры (ROADMAP 31, smm.ts): роль smm — свои посты и список блогеров, promoter — своя статистика
 *   smm/posts                          → {posts}
 *   smm/save {post: {id?, text, link, channels}} → {post}   smm/submit {id}, smm/delete {id}
 *   smm/reject {id, note}              — админ: вернуть на доработку
 *   smm/publish {id}                   → {post}   админ: отправить в Telegram/Discord/VK (smm-publish.ts)
 *   smm/channels, smm/channels/set {channels} — каналы (менять — только владелец)
 *   smm/bloggers                       → {bloggers}   smm/me → {blogger} (сам блогер)
 *   smm/blogger/set {nick, percent?, code?}, smm/payout {nick, sum, note} — только владелец
 *
 * Владельцы — ники из секрета ADMIN_NICKS, их нельзя убрать из лаунчера. Остальных админов
 * добавляют владельцы; список хранится в хабе.
 */
import { summarize, type DayStats, type JoinPath, type JournalEntry } from './admin.ts'
import { CATALOG, cleanSelection, isRemoved, isRetired } from './cosmetics.ts'
import { cleanConfig } from './referral.ts'
import {
  approveModel,
  deleteModel,
  exclusiveIds,
  publishForOrder,
  listModels,
  ModelError,
  ownDraft,
  publishModel,
  rejectModel,
  renameAuthor,
  saveModel,
  itemStates,
  setItemState,
  submitModel,
  type ModelActor,
} from './cosmetics-custom.ts'
import type { Order } from './orders.ts'
import { activeSales, applyShopConfig, cleanCustomSale, cleanSet, cleanWindow, EMPTY_SALES, salesOverview, type SalesConfig } from './sales.ts'
import { activeHoliday, cleanHolidayConfig, EMPTY_HOLIDAY, type HolidayConfig } from './holiday.ts'
import { downloadToken, listSnapshots, runBackup, type BackupEnv } from './backup.ts'
import { EMPTY_MONITOR, telegram, type MonitorEnv, type MonitorState } from './monitor.ts'
import { botName, linkCode, linkOf, LINK_TTL, notifyTeam, setup as setupTelegram, unlink, teamRole } from './tgadmin.ts'
import { cleanDigest, digestConfig, saveDigest } from './digest.ts'
import { approveApp, health, imageType, MAX_IMAGE_BYTES, notifyServerAdmins, putImage, rejectApp } from './partners.ts'
import { ServerError } from './servers.ts'
import type { GameEvent } from './events.ts'
import { BG_PART, BG_TYPES, MAX_BG, type Designer, type Theme } from './themes.ts'
import { cleanFilter, filterRows, toCsv, totals, type LedgerRow } from './money.ts'
import { cancelRefund, finishRefund, owned, paymentRecord, paymentsOf, setOwned, settle, ShopError, startRefund, type ShopEnv } from './shop.ts'
import { publishPost } from './smm-publish.ts'
import { plusAdminAdjust, plusAdminCard, plusAdminConfig, plusAdminGrant, plusAdminList, PlusError, plusOf, validAnimatedCape, validCapePng } from './plus.ts'
import { autoShare } from './smm-auto.ts'
import { BadgeError, badgesOf, setManual } from './badges.ts'
import type { Channel, ChannelConfig, Post } from './smm.ts'

interface DONamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(req: Request): Promise<Response> }
}

export interface AdminEnv extends ShopEnv, BackupEnv, MonitorEnv {
  FRIENDS?: DONamespace
  ADMIN_NICKS?: string
}

const NAME_RE = /^[A-Za-z0-9_]{3,16}$/

export class AdminError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

function json(body: unknown, status = 200, cache = 'no-store'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache, 'access-control-allow-origin': '*' },
  })
}

/** Запрос к хабу: /internal/admin/<op>. Токен и адрес игрока передаём дальше */
export async function hubAdmin<T = Record<string, unknown>>(
  env: AdminEnv,
  op: string,
  body: unknown = {},
  request?: Request,
): Promise<T> {
  if (!env.FRIENDS) throw new AdminError('Аккаунты на этом сервере не включены', 501)
  const headers: Record<string, string> = {}
  const auth = request?.headers.get('authorization')
  if (auth) headers.authorization = auth
  const ip = request?.headers.get('cf-connecting-ip')
  if (ip) headers['cf-connecting-ip'] = ip
  const res = await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
    new Request(`https://hub/internal/admin/${op}`, { method: 'POST', headers, body: JSON.stringify(body) }),
  )
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new AdminError(data.error ?? 'Ошибка сервера', res.status)
  return data
}

/** Акции, которые идут сейчас (с настройками админа) */
export async function currentSales(env: AdminEnv) {
  let config: SalesConfig = EMPTY_SALES
  if (env.FRIENDS) {
    try {
      config = (await hubAdmin<{ config: SalesConfig }>(env, 'sales')).config
      applyShopConfig(config)
    } catch (e) {
      console.error('Акции: настройки недоступны', e)
    }
  }
  return activeSales(config)
}

/** Праздник, который идёт сейчас (с настройками админа) — для лаунчера и сайта */
export async function currentHoliday(env: AdminEnv) {
  let config: HolidayConfig = EMPTY_HOLIDAY
  if (env.FRIENDS) {
    try {
      config = (await hubAdmin<{ config: HolidayConfig }>(env, 'holiday')).config
    } catch (e) {
      console.error('Праздник: настройки недоступны', e)
    }
  }
  return activeHoliday(config, await currentSales(env))
}

/** Копия данных сейчас: всё хранилище хаба + KV (backup.ts) */
export async function backupNow(env: AdminEnv) {
  const { entries } = await hubAdmin<{ entries: Record<string, unknown> }>(env, 'backup/dump')
  return runBackup(env, entries)
}

export async function monitorState(env: AdminEnv): Promise<MonitorState> {
  if (!env.FRIENDS) return EMPTY_MONITOR
  return (await hubAdmin<{ state: MonitorState }>(env, 'monitor')).state
}

export async function saveMonitorState(env: AdminEnv, state: MonitorState) {
  if (env.FRIENDS) await hubAdmin(env, 'monitor/set', { state })
}

/** Сообщение владельцу в Telegram (если бот подключён и чат найден); ошибки не мешают основному действию */
export async function notifyOwner(env: AdminEnv, text: string) {
  if (!env.TELEGRAM_TOKEN) return
  try {
    const { chat } = await monitorState(env)
    await telegram(env, chat?.id, text)
  } catch (e) {
    console.error('Telegram: не отправлено', e)
  }
}

/** Сообщение владельцу о спорном подарке (магазин, shop.ts): в Telegram и в журнал админов */
export function shopNotify(env: AdminEnv) {
  return async (text: string) => {
    await notifyOwner(env, text)
    // ↩️ — возврат завершён (finishRefund), остальное — спорный подарок, деньги надо вернуть
    const refund = text.startsWith('↩️')
    await addJournal(env, {
      at: Date.now(), by: 'сервер', role: 'server', op: refund ? 'shop/refund' : 'shop/gift', target: null, details: text, before: null,
      ok: refund, error: refund ? null : 'Нужно вернуть деньги в LAVA', source: 'server',
    })
  }
}

/** Данные игрока в KV, привязанные к нику: скин, плащ, право на ник, косметика, покупки */
const NICK_KEYS = ['design', 'avatar', 'profile', 'claim', 'cape', 'cos', 'own', 'pays', 'ban', 'gnew', 'badge', 'plus'] as const

/** Переименование аккаунта: переносим данные со старого ника на новый (новый ник пустой) */
export async function moveNickData(env: AdminEnv, from: string, to: string) {
  const a = from.toLowerCase()
  const b = to.toLowerCase()
  if (a === b) return
  for (const prefix of NICK_KEYS) {
    const value = await env.SKINS.get(`${prefix}:${a}`)
    if (value === null) continue
    await env.SKINS.put(`${prefix}:${b}`, value)
    await env.SKINS.delete(`${prefix}:${a}`)
  }
}

/**
 * Ники лицензии, закреплённые за аккаунтом с другим ником: alias:<ник из игры> → ник Hytpotchi.
 * Мод в игре спрашивает косметику по нику из игры, а хранится она под ником Hytpotchi.
 */
export async function saveAliases(env: AdminEnv, nick: string, aliases: unknown) {
  if (!Array.isArray(aliases)) return
  for (const a of aliases) {
    if (typeof a !== 'string' || !NAME_RE.test(a) || a.toLowerCase() === nick.toLowerCase()) continue
    // Вход через Microsoft бывает часто, а запись в KV на бесплатном тарифе — 1000 в сутки
    if ((await env.SKINS.get(`alias:${a.toLowerCase()}`)) === nick) continue
    await env.SKINS.put(`alias:${a.toLowerCase()}`, nick)
  }
}

/**
 * Заблокирован ли ник (ROADMAP 8): косметику такого игрока не показываем ни в игре, ни на сайте.
 * Сам аккаунт блокирует хаб; здесь — копия в KV, чтобы не спрашивать хаб на каждый запрос мода.
 */
export async function nickBanned(env: AdminEnv, nick: string): Promise<boolean> {
  const raw = await env.SKINS.get(`ban:${nick.toLowerCase()}`)
  if (!raw) return false
  const until = (JSON.parse(raw) as { until: number | null }).until
  return until === null || until > Date.now()
}

/** Ник, под которым хранится косметика игрока с ником `name` (свой или через закреплённый ник лицензии) */
export async function cosmeticsNick(env: AdminEnv, name: string): Promise<string> {
  return (await env.SKINS.get(`alias:${name.toLowerCase()}`)) ?? name
}

export const owners = (env: AdminEnv) =>
  (env.ADMIN_NICKS ?? '')
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean)

/** Списки ников по ролям в хабе (admin.ts) */
export type RoleList =
  | 'admins'
  | 'support'
  | 'modelers'
  | 'smm'
  | 'promoters'
  | 'moderators'
  | 'serveradmins'
  | 'accountants'
  | 'designers'
  | 'organizers'
  | 'partners'

/** Кто и когда выдал роль: meta[список][ник] */
export type RoleMeta = Partial<Record<RoleList, Record<string, { by: string; at: number }>>>

export type Roles = { [K in RoleList]: string[] } & { meta?: RoleMeta }

/** Роли команды, кроме владельца (владельцы — секрет ADMIN_NICKS) */
export type RoleKey =
  | 'admin'
  | 'support'
  | 'modeler'
  | 'smm'
  | 'promoter'
  | 'moderator'
  | 'serveradmin'
  | 'accountant'
  | 'designer'
  | 'organizer'
  | 'partner'

export type RoleName = 'owner' | RoleKey

/** Кто во вкладке «Админ»: staff — владелец или админ (всё), остальные — разделы своих ролей */
export interface StaffRole {
  nick: string
  /** Главная роль (для журнала и подписи) */
  role: RoleName
  /** Все роли человека, кроме владельца (ROADMAP 32: их может быть несколько) */
  roles: RoleKey[]
  owner: boolean
  staff: boolean
  support: boolean
  modeler: boolean
  /** SMM-специалист: посты в каналы (с одобрения), блогеры (ROADMAP 31) */
  smm: boolean
  /** Блогер: своя статистика по коду */
  promoter: boolean
}

/** Разделы вкладки «Админ» (у владельца и админов — все) */
const ALL_TABS = [
  'support', 'stats', 'sales', 'models', 'smm', 'players', 'crashes', 'admins', 'announce', 'journal',
  'moderation', 'servers', 'money', 'payouts', 'themes', 'events', 'plus', 'picks', 'orders',
]
/** Действия «Поддержки»: обращения, карточка игрока (смотреть, блокировать) и отчёт о вылете из обращения */
const SUPPORT_OPS = [
  'telegram',
  'telegram/code',
  'telegram/unlink',
  'support',
  'support/thread',
  'support/reply',
  'support/escalate',
  'support/close',
  'support/archive',
  'support/archived',
  'support/block',
  'player',
  // Блокировка аккаунта: поддержка тоже (владелец, 2026-12-05); сотрудников — только владелец
  'player/ban',
  'player/unban',
  'crashes',
  // Скриншоты игрока — смотреть (по жалобе); убирать — админы
  'shots',
  'shots/get',
]
/** Действия 3D-модельера: только свои черновики */
const MODELER_OPS = ['models', 'models/save', 'models/delete', 'models/submit', 'models/wear', 'makers/me']
/** Действия SMM: свои посты (публикует владелец/админ), блогеры — смотреть и добавлять/убирать (admins с role: promoter) */
const SMM_OPS = ['smm/posts', 'smm/save', 'smm/submit', 'smm/delete', 'smm/bloggers', 'admins']
/** Действия блогера: своя статистика */
const PROMOTER_OPS = ['smm/me']
/** Действия модератора (ROADMAP 33): жалобы на скриншоты, временные блокировки */
const MODERATOR_OPS = ['moderation/reports', 'moderation/shot', 'moderation/resolve', 'moderation/ban', 'moderation/unban']
/** Сроки временной блокировки модератора: 1 час, 1 день, 7 дней */
const MOD_BAN_HOURS = [1, 24, 168]
/** Telegram-бот — у каждого сотрудника */
const TG_OPS = ['telegram', 'telegram/code', 'telegram/unlink']
/** Админ серверов (ROADMAP 34): серверы, заявки, проверка, «Состояние Hytpotchi» */
const SERVERADMIN_OPS = [
  'servers', 'servers/approve', 'servers/reject', 'servers/save', 'servers/hide', 'servers/remove',
  'servers/partner', 'servers/image', 'servers/health',
]
/** Партнёр-сервер (ROADMAP 38): только своя карточка */
const PARTNER_OPS = ['partner', 'partner/save', 'partner/address', 'partner/image']
/** Организатор (ROADMAP 37): свои события, призы из призового списка, объявления по расписанию */
const ORGANIZER_OPS = ['events', 'events/save', 'events/submit', 'events/image', 'events/remove', 'events/winners', 'announce/queue', 'announce/add', 'announce/remove']
/** Дизайнер тем (ROADMAP 36): свои темы, фон, на рассмотрение. Цены и публикация — нет */
const DESIGNER_OPS = ['themes', 'themes/save', 'themes/bg', 'themes/submit', 'themes/remove']
/** Бухгалтер (ROADMAP 35): «Деньги», возвраты, выплаты блогерам. Цены, скидки и роли — нет */
const ACCOUNTANT_OPS = [
  'money', 'money/csv', 'money/import',
  'payment/refund', 'payment/refund/done', 'payment/refund/cancel',
  'smm/bloggers', 'smm/payout',
  'themes/designers', 'themes/payout',
  'makers', 'makers/payout',
]

/**
 * Таблица ролей (ROADMAP 32): список в хабе, подпись, значок, разделы и действия. Новая роль — строка
 * здесь, а не правки по всему коду. Порядок — по важности: первая роль человека — главная.
 * owner — может ли роль выдавать кто-то кроме владельца: 'staff' — владелец и админы, 'smm' — ещё и SMM.
 */
export interface RoleDef {
  key: RoleKey
  list: RoleList
  name: string
  icon: string
  tabs: string[]
  ops: string[]
  grantBy: 'owner' | 'staff' | 'smm'
}
export const ROLE_DEFS: RoleDef[] = [
  { key: 'admin', list: 'admins', name: 'Админ', icon: '🛡️', tabs: [], ops: [], grantBy: 'owner' },
  { key: 'accountant', list: 'accountants', name: 'Бухгалтер', icon: '🧾', tabs: ['money', 'payouts', 'telegram'], ops: [...TG_OPS, ...ACCOUNTANT_OPS], grantBy: 'owner' },
  { key: 'moderator', list: 'moderators', name: 'Модератор', icon: '⚖️', tabs: ['moderation', 'telegram'], ops: [...TG_OPS, ...MODERATOR_OPS], grantBy: 'owner' },
  { key: 'support', list: 'support', name: 'Поддержка', icon: '💬', tabs: ['support', 'players', 'telegram'], ops: SUPPORT_OPS, grantBy: 'staff' },
  { key: 'serveradmin', list: 'serveradmins', name: 'Админ серверов', icon: '🖥️', tabs: ['servers', 'telegram'], ops: [...TG_OPS, ...SERVERADMIN_OPS], grantBy: 'owner' },
  { key: 'organizer', list: 'organizers', name: 'Организатор', icon: '🎉', tabs: ['events', 'telegram'], ops: [...TG_OPS, ...ORGANIZER_OPS], grantBy: 'owner' },
  { key: 'modeler', list: 'modelers', name: '3D-модельер', icon: '🧊', tabs: ['models', 'telegram'], ops: [...TG_OPS, ...MODELER_OPS], grantBy: 'staff' },
  { key: 'designer', list: 'designers', name: 'Дизайнер тем', icon: '🎨', tabs: ['themes', 'telegram'], ops: [...TG_OPS, ...DESIGNER_OPS], grantBy: 'owner' },
  { key: 'smm', list: 'smm', name: 'SMM', icon: '📣', tabs: ['smm', 'telegram'], ops: [...TG_OPS, ...SMM_OPS], grantBy: 'staff' },
  { key: 'partner', list: 'partners', name: 'Партнёр-сервер', icon: '🤝', tabs: ['partner', 'telegram'], ops: [...TG_OPS, ...PARTNER_OPS], grantBy: 'owner' },
  { key: 'promoter', list: 'promoters', name: 'Блогер', icon: '🎥', tabs: ['promo', 'telegram'], ops: [...TG_OPS, ...PROMOTER_OPS], grantBy: 'smm' },
]
export const ROLE_LIST_NAMES: RoleList[] = ROLE_DEFS.map((d) => d.list)
export const roleDef = (key: unknown) => ROLE_DEFS.find((d) => d.key === key)

/** Добавить действия роли (задачи 33–38 добавляют свои при подключении) */
export function addRoleOps(key: RoleKey, ops: string[], tabs: string[] = []) {
  const d = roleDef(key)!
  for (const op of ops) if (!d.ops.includes(op)) d.ops.push(op)
  for (const t of tabs) if (!d.tabs.includes(t)) d.tabs.push(t)
}

/** Роль владельца токена: owner — из ADMIN_NICKS, остальные — из списков в хабе. null — никто */
export async function adminRole(request: Request, env: AdminEnv): Promise<StaffRole | null> {
  if (request.headers.has('x-hyt-team')) return teamRole(env, request)
  if (!env.FRIENDS) return null
  const who = await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
    new Request('https://hub/internal/whoami', {
      method: 'POST',
      headers: { authorization: request.headers.get('authorization') ?? '' },
    }),
  )
  if (!who.ok) return null
  const { user } = (await who.json()) as { user: { nick: string } }
  return roleOfNick(env, user.nick)
}

/** Роли ника по спискам (без владельца) */
export function roleKeysOf(roles: Partial<Roles> | null | undefined, nick: string): RoleKey[] {
  const lower = nick.toLowerCase()
  return ROLE_DEFS.filter((d) => roles?.[d.list]?.includes(lower)).map((d) => d.key)
}

/** Роль по нику аккаунта (для входа через Telegram — там нет токена лаунчера). null — не в команде */
export async function roleOfNick(env: AdminEnv, displayNick: string, cached?: Roles): Promise<StaffRole | null> {
  const nick = displayNick.toLowerCase()
  const owner = owners(env).includes(nick)
  const roles = cached ?? (await hubAdmin<Roles>(env, 'roles'))
  const keys = roleKeysOf(roles, nick)
  if (!owner && keys.length === 0) return null
  const admin = owner || keys.includes('admin')
  const role: RoleName = owner ? 'owner' : keys[0]
  return {
    nick: displayNick,
    role,
    roles: keys,
    owner,
    staff: admin,
    support: admin || keys.includes('support'),
    modeler: admin || keys.includes('modeler'),
    smm: admin || keys.includes('smm'),
    promoter: keys.includes('promoter'),
  }
}

/** Какие разделы вкладки «Админ» видны */
function accessOf(role: StaffRole): string[] {
  // «Сервер» (копии данных, оповещения) — только владельцу: в копии все аккаунты
  if (role.owner) return [...ALL_TABS, 'server', 'telegram']
  if (role.staff) return [...ALL_TABS, 'telegram', ...(role.promoter ? ['promo'] : [])]
  return [...new Set(role.roles.flatMap((k) => roleDef(k)!.tabs))]
}

export function mayRun(role: StaffRole, op: string, body: Record<string, unknown>) {
  if (op === 'me' || role.staff) return true
  for (const key of role.roles) {
    const d = roleDef(key)!
    if (!d.ops.includes(op)) continue
    // «Поддержка» открывает отчёт о вылете из обращения, но не весь список вылетов
    if (op === 'crashes' && key === 'support' && typeof body.id !== 'string') continue
    return true
  }
  return false
}

/** Сотрудник ли ник (любая роль или владелец): их трогает только владелец (ROADMAP 32) */
export async function isTeamNick(env: AdminEnv, nick: string): Promise<boolean> {
  if (owners(env).includes(nick.toLowerCase())) return true
  return roleKeysOf(await hubAdmin<Roles>(env, 'roles'), nick).length > 0
}

/** Ответ на запросы админки и служебные запросы лаунчера; null — путь не наш */
/** Самый большой отчёт о вылете после распаковки, байт */
const MAX_CRASH_BYTES = 256 * 1024

/**
 * Тело отчёта о вылете: обычный JSON или сжатый gzip (лаунчер с 2.6.1). Сжатие нужно, потому что
 * у части российских провайдеров соединение с Cloudflare обрывается после ~16 КБ, а лог — до 60 КБ.
 * Сжатое узнаём по первым байтам, а не по заголовку. null — больше MAX_CRASH_BYTES или битый gzip.
 */
async function crashBody(request: Request): Promise<string | null> {
  const raw = new Uint8Array(await request.arrayBuffer())
  if (raw.length > MAX_CRASH_BYTES) return null
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return new TextDecoder().decode(raw)
  try {
    const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      // Защита от «бомбы»: маленький архив, огромный текст
      if (size > MAX_CRASH_BYTES) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
    const out = new Uint8Array(size)
    let at = 0
    for (const c of chunks) {
      out.set(c, at)
      at += c.length
    }
    return new TextDecoder().decode(out)
  } catch {
    return null
  }
}

export async function handleAdmin(request: Request, env: AdminEnv, path: string): Promise<Response | null> {
  try {
    if (path === '/api/announcement' && request.method === 'GET') {
      const a = env.FRIENDS ? (await hubAdmin<{ announcement: { text: string; at: number } | null }>(env, 'announce')).announcement : null
      return json({ announcement: a ? { text: a.text, at: a.at } : null }, 200, 'public, max-age=60')
    }
    if (path === '/api/crash' && request.method === 'POST') {
      const text = await crashBody(request)
      if (text === null || text.length > 128 * 1024) return json({ error: 'Слишком большой отчёт' }, 413)
      let body: Record<string, unknown>
      try {
        body = JSON.parse(text)
      } catch {
        return json({ error: 'Некорректный JSON' }, 400)
      }
      return json(await hubAdmin(env, 'crash/add', body, request))
    }
    if (path === '/api/stats/join' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { path?: unknown }
      return json(await hubAdmin(env, 'join', { path: String(body.path ?? '') as JoinPath }, request))
    }

    // mcToken — игрок с лицензией без аккаунта Hytpotchi (ник занят): пишет в поддержку по токену Minecraft
    if (path === '/api/support/status' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
      // «В сети» — все, кто отвечает игрокам: владельцы, админы и «Поддержка»
      const { admins, support } = await hubAdmin<Roles>(env, 'roles')
      return json(
        await hubAdmin(env, 'support/status', { admins: [...new Set([...owners(env), ...admins, ...support])], mcToken: body.mcToken, proof: body.proof, secret: body.secret }, request),
      )
    }
    // Свои прошлые обращения (ROADMAP 37)
    if (path === '/api/support/history' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
      return json(await hubAdmin(env, 'support/history', { mcToken: body.mcToken, proof: body.proof, secret: body.secret }, request))
    }
    if (path === '/api/support/send' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
      const r = await hubAdmin<{ thread: { nick: string; unreadAdmin: number; messages: { text: string; crashId: string | null }[] } }>(
        env,
        'support/send',
        { text: body.text, crashId: body.crashId, mcToken: body.mcToken, proof: body.proof, secret: body.secret },
        request,
      )
      // Владельцу в Telegram — одно уведомление, пока обращение не прочитали (не на каждое сообщение)
      if (r.thread.unreadAdmin === 1) {
        const last = r.thread.messages.at(-1)
        const text = (last?.text ?? '').slice(0, 300)
        await notifyTeam(
          env,
          new URL(request.url).origin,
          `💬 Новое обращение от ${r.thread.nick}${last?.crashId ? ' (с отчётом о вылете)' : ''}:\n${text}\n\nОтветить — в админке (кнопка ниже) или в лаунчере: «Админ» → «Поддержка».`,
        )
      }
      return json(r)
    }

    if (!path.startsWith('/api/admin/') || path === '/api/admin/cosmetics' || request.method !== 'POST') return null
    const role = await adminRole(request, env)
    if (!role) return json({ error: 'Нет доступа' }, 403)
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const op = path.slice('/api/admin/'.length)
    if (!mayRun(role, op, body)) return json({ error: 'Этот раздел вашей роли недоступен' }, 403)
    return await journaled(env, role, op, body, request.headers.has('x-hyt-team') ? 'telegram' : 'launcher', () => adminOp(request, env, role, op, body))
  } catch (e) {
    if (e instanceof AdminError || e instanceof ShopError || e instanceof ModelError || e instanceof PlusError) return json({ error: e.message }, e.status)
    throw e
  }
}

/** Действия админки, которые только смотрят, — в журнал не пишутся */
const READ_OPS = new Set([
  'me',
  'server/digest',
  'plus',
  'themes',
  'themes/designers',
  'makers',
  'makers/me',
  'orders',
  'events',
  'announce/queue',
  'polls',
  'gift/targets',
  'servers',
  'servers/health',
  'picks',
  'partner',
  'money',
  'money/csv',
  'shots',
  'shots/get',
  'ratings',
  'support',
  'support/thread',
  'support/archive',
  'support/archived',
  'stats',
  'crashes',
  'player',
  'sales',
  'holiday',
  'referral',
  'server',
  'models',
  'models/states',
  'journal',
  'telegram',
  'moderation/reports',
  'moderation/shot',
  'smm/posts',
  'smm/channels',
  'smm/bloggers',
  'smm/me',
])

/** Пишется ли действие в журнал: всё, что меняет данные (admins — только с add/remove) */
export function isLogged(op: string, body: Record<string, unknown>): boolean {
  if (READ_OPS.has(op)) return false
  if (op === 'admins') return !!(body.add || body.remove)
  return true
}

/** Над кем или чем действие: ник, игрок, предмет, акция, счёт */
function targetOf(body: Record<string, unknown>): string | null {
  for (const k of ['nick', 'userId', 'add', 'remove', 'id', 'item', 'date']) {
    const v = body[k]
    if (typeof v === 'string' && v) return v.slice(0, 64)
  }
  const sale = body.sale as Record<string, unknown> | undefined
  if (sale && typeof sale.id === 'string') return sale.id
  return null
}

/** Тело запроса кратко: длинные строки обрезаны, файлы и картинки (base64) не сохраняются */
export function brief(value: unknown, limit = 400): string {
  const cut = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return v.length > 120 ? `${v.slice(0, 120)}… (${v.length} симв.)` : v
    if (Array.isArray(v)) return v.length > 12 ? [...v.slice(0, 12).map((x) => cut(x, depth + 1)), `… ещё ${v.length - 12}`] : v.map((x) => cut(x, depth + 1))
    if (v && typeof v === 'object') {
      if (depth > 2) return '{…}'
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => !/^(files?|data|image|png|textures?|mesh|glb|mcToken|token|password|webhook)$/i.test(k))
          .map(([k, x]) => [k, cut(x, depth + 1)]),
      )
    }
    return v
  }
  const s = JSON.stringify(cut(value, 0)) ?? ''
  return s.length > limit ? `${s.slice(0, limit)}…` : s
}

/** Как было до действия — для настроек, где «стало» видно из запроса */
async function beforeOf(env: AdminEnv, op: string, body: Record<string, unknown>): Promise<string | null> {
  try {
    if (op === 'announce') return brief((await hubAdmin<{ announcement: { text: string } | null }>(env, 'announce')).announcement?.text ?? null)
    if (op === 'picks/save') return brief((await hubAdmin<{ picks: { title: string }[] }>(env, 'picks/list')).picks.map((p) => p.title))
    if (op === 'holiday/set') return brief((await hubAdmin<{ config: unknown }>(env, 'holiday')).config)
    if (op === 'referral/set') return brief((await hubAdmin<{ config: unknown }>(env, 'referral')).config)
    if (['sales/save', 'sales/delete', 'sales/holiday', 'sales/window', 'sales/set', 'sales/unset'].includes(op)) {
      const { config } = await hubAdmin<{ config: SalesConfig }>(env, 'sales')
      const id = op === 'sales/save' ? (body.sale as Record<string, unknown> | undefined)?.id : body.id
      if (op === 'sales/window') return brief(config.windows?.[String(id)] ?? null)
      if (op === 'sales/set' || op === 'sales/unset')
        return brief(config.sets?.find((s) => s.id === (op === 'sales/set' ? (body.set as Record<string, unknown> | undefined)?.id : id)) ?? null)
      if (op === 'sales/holiday') return brief({ enabled: !config.disabled.includes(String(id)) })
      return brief(config.custom.find((s) => s.id === id) ?? null)
    }
  } catch {
    /* «было» не узнали — запишем без него */
  }
  return null
}

/** Записать действие в журнал (ошибка записи не мешает самому действию) */
export async function addJournal(env: AdminEnv, entry: JournalEntry): Promise<void> {
  if (!env.FRIENDS) return
  try {
    await hubAdmin(env, 'journal/add', { entry })
  } catch (e) {
    console.error('Журнал админов', e)
  }
}

/** Выполнить действие и, если оно меняет данные, записать в журнал: кто, что, было, получилось ли */
export async function journaled(
  env: AdminEnv,
  role: StaffRole,
  op: string,
  body: Record<string, unknown>,
  source: string,
  run: () => Promise<Response>,
): Promise<Response> {
  if (!isLogged(op, body)) return run()
  const before = await beforeOf(env, op, body)
  let res: Response
  try {
    res = await run()
  } catch (e) {
    const known = e instanceof AdminError || e instanceof ShopError || e instanceof ModelError || e instanceof PlusError
    await addJournal(env, {
      at: Date.now(), by: role.nick, role: role.role, op, target: targetOf(body), details: brief(body), before,
      ok: false, error: known ? (e as Error).message : 'Ошибка сервера', source,
    })
    throw e
  }
  let error: string | null = null
  if (!res.ok) error = ((await res.clone().json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`
  await addJournal(env, {
    at: Date.now(), by: role.nick, role: role.role, op, target: targetOf(body), details: brief(body), before,
    ok: res.ok, error, source,
  })
  return res
}

/** Ник заказчика сейчас (мог смениться после заявки) */
async function orderNick(env: AdminEnv, order: Order): Promise<string> {
  const { orders } = await hubAdmin<{ orders: Order[] }>(env, 'orders')
  return orders.find((o) => o.id === order.id)?.nick ?? order.nick
}

/** Действие админки (права уже проверены) */
export async function adminOp(request: Request, env: AdminEnv, role: StaffRole, op: string, body: Record<string, unknown>): Promise<Response> {
  const actor: ModelActor = { nick: role.nick, staff: role.staff }
  {
    switch (op) {
      case 'journal': {
        // Журнал видят владелец и админы (ROADMAP 32)
        if (!role.staff) return json({ error: 'Только для владельца и админов' }, 403)
        return json(await hubAdmin(env, 'journal', { limit: body.limit, before: body.before }))
      }
      case 'me': {
        let unread = 0
        if (role.support) {
          const { threads } = await hubAdmin<{ threads: { unreadAdmin: number }[] }>(env, 'support/threads')
          unread = threads.reduce((n, t) => n + (t.unreadAdmin ? 1 : 0), 0)
        }
        const review = role.staff ? (await listModels(env)).items.filter((m) => m.status === 'review').length : 0
        // Посты SMM, ждущие одобрения (ROADMAP 31)
        const smmReview = role.staff ? (await hubAdmin<{ posts: Post[] }>(env, 'smm/posts')).posts.filter((p) => p.status === 'review').length : 0
        // Открытые жалобы на скриншоты — модераторам и админам (ROADMAP 33)
        const reports = role.staff || role.roles.includes('moderator') ? (await hubAdmin<{ open: unknown[] }>(env, 'reports')).open.length : 0
        return json({ admin: true, owner: role.owner, role: role.role, roles: role.roles, access: accessOf(role), nick: role.nick, unread, review, smmReview, reports })
      }

      case 'support': {
        // Обращения подписчиков Plus — с пометкой (лаунчер и Telegram ставят их выше)
        const r = await hubAdmin<{ threads: { nick: string }[] }>(env, 'support/threads')
        const plus = new Set((await plusOf(env, (r.threads ?? []).map((t) => t.nick))).map((n) => n.toLowerCase()))
        return json({ ...r, threads: (r.threads ?? []).map((t) => (plus.has(t.nick.toLowerCase()) ? { ...t, plus: true } : t)) })
      }
      case 'support/thread':
        return json(await hubAdmin(env, 'support/thread', { userId: body.userId }))
      case 'support/reply':
        return json(await hubAdmin(env, 'support/reply', { userId: body.userId, text: body.text, by: role.nick }))
      case 'support/escalate':
      case 'support/close':
      case 'support/block':
        return json(await hubAdmin(env, op, { ...body, by: role.nick }))
      case 'support/archive':
      case 'support/archived':
        return json(await hubAdmin(env, op, body))

      case 'admins': {
        let roles = await hubAdmin<Roles>(env, 'roles')
        const add = typeof body.add === 'string' ? body.add.trim() : ''
        const remove = typeof body.remove === 'string' ? body.remove.trim().toLowerCase() : ''
        const def = roleDef(body.role === undefined ? 'admin' : body.role)
        if (!def) return json({ error: 'Нет такой роли' }, 400)
        // SMM-специалист (не админ) видит и меняет только блогеров
        if (!role.staff && def.key !== 'promoter') return json({ error: 'Вы можете добавлять только блогеров' }, 403)
        if (add || remove) {
          // Админов и новые роли (32–38) назначают владельцы; поддержку, модельеров, SMM — ещё и админы;
          // блогеров — ещё и SMM
          if (def.grantBy === 'owner' && !role.owner) {
            return json({ error: def.key === 'admin' ? 'Добавлять и убирать админов могут только владельцы' : `Роль «${def.name}» выдаёт только владелец` }, 403)
          }
          let list = roles[def.list] ?? []
          if (add) {
            if (!NAME_RE.test(add)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
            const info = await hubAdmin<{ registered: boolean }>(env, 'player', { nick: add })
            if (!info.registered) return json({ error: 'Такого игрока нет в Hytpotchi' }, 404)
            list = [...list, add.toLowerCase()]
          }
          if (remove) list = list.filter((n) => n !== remove)
          roles = await hubAdmin<Roles>(env, 'roles/set', { role: def.list, list, by: role.nick })
        }
        if (!role.staff) return json({ promoters: roles.promoters ?? [] })
        const lists = Object.fromEntries(ROLE_LIST_NAMES.map((l) => [l, roles[l] ?? []]))
        return json({
          owners: owners(env),
          ...lists,
          meta: roles.meta ?? {},
          defs: ROLE_DEFS.map((d) => ({ key: d.key, list: d.list, name: d.name, icon: d.icon, grantBy: d.grantBy })),
        })
      }

      case 'ratings':
        return json(await hubAdmin(env, 'ratings', {}))

      case 'stats': {
        const r = await hubAdmin<{ players: unknown; days: { day: string; stats: DayStats }[] }>(env, 'stats')
        return json({ players: r.players, ...summarize(r.days) })
      }

      case 'crashes': {
        if (typeof body.id === 'string') return json(await hubAdmin(env, 'crash/get', { id: body.id }))
        if (body.groups === true) return json(await hubAdmin(env, 'crash/groups', {}))
        return json(await hubAdmin(env, 'crash/list', { limit: Number(body.limit) || 50 }))
      }

      case 'player': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        const info = await hubAdmin(env, 'player', { nick })
        const payments = []
        for (const id of await paymentsOf(env, nick)) {
          const r = await paymentRecord(env, id)
          if (r) payments.push({ id, ...r })
        }
        return json({ ...info, owned: await owned(env, nick), payments, badges: await badgesOf(env, nick), plus: await plusAdminCard(env, nick) })
      }

      // Значки игрока (ROADMAP 39): выдать, снять или вернуть как положено — только владелец
      case 'player/badges': {
        if (!role.owner) return json({ error: 'Значки выдаёт только владелец' }, 403)
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        try {
          return json({ badges: await setManual(env, nick, body.id, body.mode) })
        } catch (e) {
          if (e instanceof BadgeError) return json({ error: e.message }, e.status)
          throw e
        }
      }

      // Ник лицензии занят аккаунтом Hytpotchi. Аккаунт его → привязать лицензию; чужой → переименовать.
      case 'player/link-microsoft': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        const info = await hubAdmin<{ nick?: string; aliases?: string[] }>(env, 'player/link-microsoft', { nick, proof: body.proof })
        if (info.nick) await saveAliases(env, info.nick, info.aliases)
        return json(info)
      }
      case 'player/rename': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        const to = typeof body.to === 'string' ? body.to.trim() : ''
        if (!NAME_RE.test(nick) || !NAME_RE.test(to)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        // Владельцы заданы в настройках сервера (ADMIN_NICKS) по нику — после переименования доступ пропал бы
        if (owners(env).includes(nick.toLowerCase())) {
          return json({ error: 'Владельца так не переименовать — сначала поменяйте ADMIN_NICKS в настройках сервера' }, 400)
        }
        const r = await hubAdmin<{ from: string; to: string }>(env, 'player/rename', { nick, to })
        await moveNickData(env, r.from, r.to)
        await renameAuthor(env, r.from, r.to)
        // Закреплённые ники лицензии теперь ведут на новый ник
        const info = await hubAdmin<{ aliases?: string[] }>(env, 'player', { nick: r.to })
        await saveAliases(env, r.to, info.aliases)
        return json(r)
      }

      // Блокировка аккаунта (ROADMAP 8): войти нельзя, косметика не видна, купленное остаётся
      case 'player/ban': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        if (owners(env).includes(nick.toLowerCase())) return json({ error: 'Владельца заблокировать нельзя' }, 400)
        if (nick.toLowerCase() === role.nick.toLowerCase()) return json({ error: 'Себя заблокировать нельзя' }, 400)
        // Сотрудников блокирует только владелец (ROADMAP 32)
        if (!role.owner && (await isTeamNick(env, nick))) return json({ error: 'Сотрудника блокирует только владелец' }, 403)
        const until = body.until === null || body.until === undefined ? null : Number(body.until)
        const info = await hubAdmin<{ nick: string; ban: { until: number | null } | null }>(env, 'player/ban', {
          nick,
          reason: body.reason,
          until,
          by: role.nick,
          byOwner: role.owner,
        })
        if (info.ban) {
          const ttl = info.ban.until === null ? undefined : Math.max(60, Math.ceil((info.ban.until - Date.now()) / 1000))
          await env.SKINS.put(`ban:${info.nick.toLowerCase()}`, JSON.stringify({ until: info.ban.until }), ttl ? { expirationTtl: ttl } : undefined)
        }
        return json(info)
      }
      case 'player/unban': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        const info = await hubAdmin<{ nick: string }>(env, 'player/unban', { nick })
        await env.SKINS.delete(`ban:${info.nick.toLowerCase()}`)
        return json(info)
      }

      // Возврат денег (ROADMAP 5): начать → вернуть в кабинете LAVA → предмет заберётся сам
      // (или «Деньги вернул»). Деньги сотрудника возвращает только владелец.
      case 'payment/refund':
      case 'payment/refund/done':
      case 'payment/refund/cancel': {
        const id = typeof body.id === 'string' ? body.id : ''
        const record = await paymentRecord(env, id)
        if (!record) return json({ error: 'Счёт не найден' }, 404)
        if (!role.owner && (await roleOfNick(env, record.nick))) return json({ error: 'Деньги сотрудника возвращает только владелец' }, 403)
        try {
          if (op === 'payment/refund') {
            const r = await startRefund(env, id, role.nick, body.reason)
            if (!role.owner) await notifyOwner(env, `↩️ ${role.nick} начал(а) возврат: счёт ${id}, ${r.sum} ₽, ${r.fromName ?? r.nick}. Причина: ${r.refund?.reason}`)
            return json({ payment: { id, ...r } })
          }
          if (op === 'payment/refund/cancel') return json({ payment: { id, ...(await cancelRefund(env, id)) } })
          return json({ payment: { id, ...(await finishRefund(env, id, 'manual', role.nick, shopNotify(env))) } })
        } catch (e) {
          if (e instanceof ShopError) return json({ error: e.message }, e.status)
          throw e
        }
      }

      // ---------- Темы лаунчера (ROADMAP 20, 36; themes.ts) ----------
      case 'themes': {
        const r = await hubAdmin<{ themes: Theme[]; designers: Designer[] }>(env, 'themes/all')
        const me = role.nick.toLowerCase()
        return json(role.staff ? r : { themes: r.themes.filter((t) => t.author === me), designers: r.designers.filter((d) => d.nick === me) })
      }
      case 'themes/save':
        return json(await hubAdmin(env, 'themes/save', { theme: body.theme, by: { nick: role.nick, staff: role.staff } }))
      // Фон кусками по 512 КБ: n = 0…parts−1; последний кусок записывает фон в тему
      case 'themes/bg': {
        const { theme } = await hubAdmin<{ theme: Theme }>(env, 'themes/get', { id: body.id })
        if (theme.author !== role.nick.toLowerCase() && !role.staff) return json({ error: 'Это тема другого дизайнера' }, 403)
        if (theme.status === 'published') return json({ error: 'Тема в магазине — фон не меняется' }, 409)
        if (body.data === null) return json(await hubAdmin(env, 'themes/bg-set', { id: theme.id, bg: null }))
        const mime = String(body.mime ?? '')
        const parts = Number(body.parts)
        const n = Number(body.n)
        const size = Number(body.size)
        if (!BG_TYPES.includes(mime)) return json({ error: 'Фон: JPEG, PNG, WebP, GIF, MP4 или WebM' }, 400)
        if (!(size > 0 && size <= MAX_BG)) return json({ error: 'Фон — не больше 5 МБ' }, 400)
        if (!(Number.isInteger(parts) && parts >= 1 && parts <= Math.ceil(MAX_BG / BG_PART)) || !(Number.isInteger(n) && n >= 0 && n < parts)) return json({ error: 'Неверный кусок фона' }, 400)
        const data = String(body.data ?? '')
        if (data.length > Math.ceil((BG_PART * 4) / 3) + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return json({ error: 'Кусок фона повреждён или больше 512 КБ' }, 400)
        await env.SKINS.put(`themebg:${theme.id}:${n}`, data)
        if (n < parts - 1) return json({ ok: true, n })
        return json(await hubAdmin(env, 'themes/bg-set', { id: theme.id, bg: { mime, parts, size } }))
      }
      case 'themes/submit': {
        const r = await hubAdmin<{ theme: Theme }>(env, 'themes/submit', { id: body.id, nick: role.nick })
        await notifyTeam(env, new URL(request.url).origin, `🎨 Тема «${r.theme.name}» от ${role.nick} ждёт рассмотрения. Цену и публикацию — «Админ» → «Темы».`, 'staff')
        return json(r)
      }
      case 'themes/publish':
      case 'themes/unpublish': {
        if (!role.staff) return json({ error: 'Публикуют владелец и админы' }, 403)
        const r = await hubAdmin<{ theme: Theme }>(env, op, { id: body.id, price: body.price, by: role.nick })
        const prices = JSON.parse((await env.SKINS.get('themes:prices')) ?? '{}') as Record<string, { price: number; name: string }>
        if (op === 'themes/publish') prices[r.theme.id] = { price: r.theme.price!, name: r.theme.name }
        else delete prices[r.theme.id]
        await env.SKINS.put('themes:prices', JSON.stringify(prices))
        await hubAdmin(env, 'notify', { nick: r.theme.author, kind: 'smm', text: op === 'themes/publish' ? `🎨 Тема «${r.theme.name}» в магазине за ${r.theme.price} ₽` : `🎨 Тема «${r.theme.name}» снята с продажи` }).catch(() => {})
        return json(r)
      }
      case 'themes/reject': {
        if (!role.staff) return json({ error: 'Только владелец и админы' }, 403)
        const r = await hubAdmin<{ theme: Theme }>(env, 'themes/reject', { id: body.id, note: body.note })
        await hubAdmin(env, 'notify', { nick: r.theme.author, kind: 'smm', text: `↩️ Тему «${r.theme.name}» вернули на доработку: ${r.theme.note}` }).catch(() => {})
        return json(r)
      }
      case 'themes/remove': {
        const r = await hubAdmin<{ theme: Theme }>(env, 'themes/remove', { id: body.id, by: { nick: role.nick, staff: role.staff } })
        for (let n = 0; n < (r.theme.bg?.parts ?? 0); n++) await env.SKINS.delete(`themebg:${r.theme.id}:${n}`)
        return json({ ok: true })
      }
      case 'themes/designers':
        return json(await hubAdmin(env, 'themes/designers'))
      // 3D-модельеры (makers.ts): процент — владелец, выплаты — владелец и бухгалтер, своё — сам модельер
      case 'makers':
        return json(await hubAdmin(env, 'makers'))
      case 'makers/me': {
        const { makers } = await hubAdmin<{ makers: { nick: string }[] }>(env, 'makers')
        return json({ maker: makers.find((m) => m.nick === role.nick.toLowerCase()) ?? null })
      }
      case 'makers/percent':
        if (!role.owner) return json({ error: 'Процент модельера задаёт владелец' }, 403)
        return json(await hubAdmin(env, 'makers/percent', { nick: body.nick, percent: body.percent }))
      case 'makers/payout':
        if (!role.owner && !role.roles.includes('accountant')) return json({ error: 'Выплаты отмечают владелец и бухгалтер' }, 403)
        return json(await hubAdmin(env, 'makers/payout', { nick: body.nick, sum: body.sum, note: body.note, by: role.nick }))
      case 'themes/percent':
        if (!role.owner) return json({ error: 'Процент дизайнера задаёт владелец' }, 403)
        return json(await hubAdmin(env, 'themes/percent', { nick: body.nick, percent: body.percent }))
      case 'themes/payout':
        if (!role.owner && !role.roles.includes('accountant')) return json({ error: 'Выплаты отмечают владелец и бухгалтер' }, 403)
        return json(await hubAdmin(env, 'themes/payout', { nick: body.nick, sum: body.sum, note: body.note, by: role.nick }))

      // ---------- Опросы (ROADMAP 49, polls.ts): владелец и админы ----------
      case 'polls':
        return json(await hubAdmin(env, 'polls'))
      case 'polls/save':
        return json(await hubAdmin(env, 'polls/save', { question: body.question, options: body.options, end: body.end, by: role.nick }))
      case 'polls/close':
      case 'polls/remove':
        return json(await hubAdmin(env, op, { id: body.id }))

      // ---------- События и объявления по расписанию (ROADMAP 37, 6; events.ts) ----------
      case 'events': {
        const r = await hubAdmin<{ events: GameEvent[]; prizes: string[]; trusted: string[] }>(env, 'events/all')
        const me = role.nick.toLowerCase()
        // Организатор видит свои и опубликованные; админы — все
        const events = role.staff ? r.events : r.events.filter((e) => e.author === me || e.status === 'published' || e.status === 'done')
        return json({ events, prizes: r.prizes, trusted: role.staff ? r.trusted : undefined, iAmTrusted: r.trusted.includes(me) })
      }
      case 'events/save':
        return json(await hubAdmin(env, 'events/save', { event: body.event, by: { nick: role.nick, name: role.nick, staff: role.staff } }))
      case 'events/submit':
      case 'events/publish': {
        const { event } = await hubAdmin<{ event: GameEvent }>(env, 'events/get', { id: body.id })
        if (event.author !== role.nick.toLowerCase() && !role.staff) return json({ error: 'Это событие другого организатора' }, 403)
        if (op === 'events/publish' && !role.staff) return json({ error: 'Публикуют админы' }, 403)
        const trusted = (await hubAdmin<{ trusted: string[] }>(env, 'events/all')).trusted.includes(role.nick.toLowerCase())
        const publish = role.staff || trusted
        const r = await hubAdmin<{ event: GameEvent }>(env, 'events/submit', { id: body.id, publish, by: role.nick })
        if (publish) {
          await autoShare(env, 'announce', `event:${r.event.id}`, `🎉 ${r.event.title}\n${new Date(r.event.start + 3 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')} МСК\n${r.event.description}`).catch((e) => console.error('Автопост события', e))
          if (r.event.author !== role.nick.toLowerCase()) await hubAdmin(env, 'notify', { nick: r.event.author, kind: 'announce', text: `✅ Событие «${r.event.title}» опубликовано` }).catch(() => {})
        } else {
          await notifyTeam(env, new URL(request.url).origin, `🎉 Событие от ${role.nick} ждёт одобрения: «${r.event.title}». Решить — «Админ» → «События».`, 'staff')
        }
        return json(r)
      }
      case 'events/reject': {
        const r = await hubAdmin<{ event: GameEvent }>(env, 'events/reject', { id: body.id, note: body.note })
        await hubAdmin(env, 'notify', { nick: r.event.author, kind: 'announce', text: `↩️ Событие «${r.event.title}» вернули на доработку: ${r.event.note}` }).catch(() => {})
        return json(r)
      }
      case 'events/remove': {
        const { event } = await hubAdmin<{ event: GameEvent }>(env, 'events/get', { id: body.id })
        if (!role.staff && (event.author !== role.nick.toLowerCase() || event.status === 'published' || event.status === 'done')) {
          return json({ error: 'Опубликованное событие убирают админы' }, 403)
        }
        await env.SKINS.delete(`evimg:${event.id}`)
        return json(await hubAdmin(env, 'events/remove', { id: body.id }))
      }
      // Картинка события (JPEG/PNG/WebP до 300 КБ) — как у партнёрских серверов
      case 'events/image': {
        const { event } = await hubAdmin<{ event: GameEvent }>(env, 'events/get', { id: body.id })
        if (!role.staff && event.author !== role.nick.toLowerCase()) return json({ error: 'Это событие другого организатора' }, 403)
        if (event.status === 'done') return json({ error: 'Событие уже прошло' }, 409)
        if (body.data === null) {
          await env.SKINS.delete(`evimg:${event.id}`)
          return json(await hubAdmin(env, 'events/image', { id: event.id, image: false }))
        }
        let bytes: Uint8Array
        try {
          bytes = Uint8Array.from(atob(String(body.data ?? '')), (c) => c.charCodeAt(0))
        } catch {
          return json({ error: 'Картинка повреждена' }, 400)
        }
        if (bytes.length > MAX_IMAGE_BYTES) return json({ error: `Картинка больше ${MAX_IMAGE_BYTES / 1024} КБ — уменьшите её` }, 400)
        const type = imageType(bytes)
        if (!type) return json({ error: 'Картинка: JPEG, PNG или WebP' }, 400)
        await env.SKINS.put(`evimg:${event.id}`, JSON.stringify({ type, data: String(body.data) }))
        return json(await hubAdmin(env, 'events/image', { id: event.id, image: true }))
      }
      // Победители: призы выдаются сразу (own:<ник>), победителю — уведомление, в журнале — кто кому что
      case 'events/winners': {
        const r = await hubAdmin<{ event: GameEvent }>(env, 'events/winners', { id: body.id, winners: body.winners, by: { nick: role.nick, staff: role.staff } })
        for (const w of r.event.winners) {
          const have = await owned(env, w.nick)
          if (!have.includes(w.item)) await setOwned(env, w.nick, [...have, w.item])
          const name = CATALOG.find((c) => c.id === w.item)?.name ?? w.item
          await hubAdmin(env, 'notify', { nick: w.nick, kind: 'gift', text: `🏆 Приз за «${r.event.title}»: «${name}» — уже в «Косметике»` }).catch(() => {})
        }
        return json(r)
      }
      case 'events/prizes/set': {
        const items = Array.isArray(body.items) ? body.items.map(String) : []
        const bad = items.find((id) => !CATALOG.some((c) => c.id === id && !c.draft))
        if (bad) return json({ error: `Нет такого предмета: ${bad}` }, 400)
        const exclusive = await exclusiveIds(env)
        if (items.some((id) => exclusive.has(id))) return json({ error: 'Эксклюзивный личный заказ не может быть призом' }, 400)
        return json(await hubAdmin(env, 'events/prizes/set', { items }))
      }
      case 'events/trust':
        if (!role.owner) return json({ error: 'Доверенных организаторов отмечает владелец' }, 403)
        return json(await hubAdmin(env, 'events/trust', { nick: body.nick, trusted: body.trusted }))
      case 'announce/queue':
        return json(await hubAdmin(env, 'announce/queue'))
      case 'announce/add': {
        const r = await hubAdmin<{ announcement: { text: string; sent: boolean }; queue: unknown }>(env, 'announce/add', { text: body.text, start: body.start, end: body.end, by: role.nick })
        if (r.announcement.sent) await autoShare(env, 'announce', null, `📢 ${r.announcement.text}`).catch((e) => console.error('Автопост объявления', e))
        return json(r)
      }
      case 'announce/remove':
        return json(await hubAdmin(env, 'announce/remove', { id: body.id }))

      // ---------- Подарок всем (ROADMAP 25) ----------
      case 'gift/targets': {
        const target = body.target
        if (target === 'nicks') {
          const nicks = [...new Set((Array.isArray(body.nicks) ? body.nicks : String(body.nicks ?? '').split(/[\s,;]+/)).map((n: unknown) => String(n).trim()).filter((n: string) => NAME_RE.test(n)))]
          return json({ nicks })
        }
        return json(await hubAdmin(env, 'gift/targets', { days: target === 'active' ? Math.max(1, Math.min(365, Number(body.days) || 30)) : 0 }))
      }
      // Порция до 100 ников: выдать предмет и сообщить в колокольчик
      case 'gift/run': {
        const item = CATALOG.find((c) => c.id === body.item && !c.draft)
        if (!item) return json({ error: 'Нет такого предмета' }, 400)
        if ((await exclusiveIds(env)).has(item.id)) return json({ error: 'Это эксклюзивный личный заказ — дарить его нельзя' }, 400)
        const nicks = (Array.isArray(body.nicks) ? body.nicks : []).map(String).filter((n: string) => NAME_RE.test(n)).slice(0, 100)
        const got: string[] = []
        for (const nick of nicks) {
          const have = await owned(env, nick)
          if (have.includes(item.id)) continue
          await setOwned(env, nick, [...have, item.id])
          got.push(nick)
        }
        // Уведомляем только тех, кому предмет правда выдан (у остальных он уже был)
        const text = String(body.text ?? '').trim().slice(0, 200) || `🎁 Подарок от Hytpotchi: «${item.name}» — уже в «Косметике»`
        const { sent } = got.length ? await hubAdmin<{ sent: number }>(env, 'notify/many', { nicks: got, kind: 'gift', text }) : { sent: 0 }
        return json({ granted: got.length, notified: sent, count: nicks.length })
      }

      // ---------- Личные заказы 3D-косметики (ROADMAP 42, orders.ts) ----------
      // Только владелец и админы: здесь отмечают деньги (mayRun пускает остальных лишь по списку ops)
      case 'orders':
        return json(await hubAdmin(env, 'orders'))
      case 'orders/update': {
        const r = await hubAdmin<{ order: Order }>(env, 'orders/staff', { id: body.id, action: body.action, price: body.price, note: body.note, ours: body.ours })
        const o = r.order
        const text =
          body.action === 'price'
            ? `Личный заказ: цена ${o.price} ₽. Подтвердите в «Косметике»`
            : body.action === 'review'
              ? 'Личный заказ: черновик готов и проверяется. Картинку пришлём в поддержку'
              : body.action === 'cancel'
                ? 'Личный заказ отменён' + (o.refund ? `, вернём ${o.refund} ₽` : '')
                : null
        if (text) await hubAdmin(env, 'notify/many', { nicks: [await orderNick(env, o)], kind: 'gift', text }).catch(() => {})
        return json(r)
      }
      // Выдать: черновик → снят с продажи → заказчику; модельеру 20% с оплаченного
      case 'orders/deliver': {
        const { order } = await hubAdmin<{ order: Order }>(env, 'orders/deliverable', { id: body.id })
        const model = await publishForOrder(env, body.item, order)
        const list = await owned(env, order.nick)
        if (!list.includes(model.id)) await setOwned(env, order.nick, [...list, model.id])
        const done = await hubAdmin(env, 'orders/done', { id: order.id, item: model.id, modeler: model.author ?? '' })
        await hubAdmin(env, 'notify/many', { nicks: [order.nick], kind: 'gift', text: `🎁 Личный заказ готов: «${model.name}» — уже в «Косметике»` }).catch(() => {})
        return json(done)
      }

      // ---------- Партнёрские серверы (ROADMAP 16, 34, 38; partners.ts) ----------
      // «Рекомендуем» (ROADMAP 12): только владелец и админы — ни у одной роли этих действий нет
      case 'picks':
        return json(await hubAdmin(env, 'picks/list'))
      case 'picks/save':
        return json(await hubAdmin(env, 'picks/save', { picks: body.picks }))
      case 'servers':
        return json(await hubAdmin(env, 'servers/all'))
      case 'servers/health':
        return json({ items: await health(env) })
      case 'servers/approve':
        return json(await approveApp(env, String(body.id ?? ''), role.nick, (body.patch ?? {}) as Record<string, unknown>))
      case 'servers/reject':
        return json({ app: await rejectApp(env, String(body.id ?? ''), role.nick, body.note) })
      case 'servers/save':
      case 'servers/hide':
        return json(await hubAdmin(env, op, { id: body.id, patch: body.patch, hidden: body.hidden }))
      case 'servers/remove':
        await hubAdmin(env, 'servers/remove', { id: body.id })
        await env.SKINS.delete(`srvimg:${String(body.id ?? '')}`)
        return json({ ok: true })
      case 'servers/partner': {
        // Привязать можно только того, у кого есть роль «Партнёр-сервер» (её выдаёт владелец)
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (nick && !(await hubAdmin<Roles>(env, 'roles')).partners?.includes(nick.toLowerCase())) {
          return json({ error: `У ${nick} нет роли «Партнёр-сервер» — её выдаёт владелец в «Команде»` }, 400)
        }
        return json(await hubAdmin(env, 'servers/partner', { id: body.id, nick: nick || null }))
      }
      case 'servers/image':
      case 'partner/image': {
        let id = String(body.id ?? '')
        if (op === 'partner/image') {
          const me = await hubAdmin<{ server: { id: string } | null }>(env, 'servers/partner/me', { nick: role.nick })
          if (!me.server) return json({ error: 'Ваш сервер не найден — обратитесь к админу серверов' }, 404)
          id = me.server.id
        }
        if (body.data === null) {
          await env.SKINS.delete(`srvimg:${id}`)
          return json(await hubAdmin(env, 'servers/image', { id, image: false }))
        }
        try {
          await putImage(env, id, Uint8Array.from(atob(String(body.data ?? '')), (c) => c.charCodeAt(0)))
        } catch (e) {
          if (e instanceof ServerError) return json({ error: e.message }, e.status)
          return json({ error: 'Картинка повреждена' }, 400)
        }
        return json(await hubAdmin(env, 'servers/image', { id, image: true }))
      }
      case 'partner':
        return json(await hubAdmin(env, 'servers/partner/me', { nick: role.nick }))
      case 'partner/save':
        return json(await hubAdmin(env, 'servers/partner/save', { nick: role.nick, patch: body.patch }))
      case 'partner/address': {
        const { app } = await hubAdmin<{ app: { data: { address?: string } } }>(env, 'servers/apply-address', { nick: role.nick, address: body.address })
        await notifyServerAdmins(env, `🖥️ ${role.nick} просит сменить адрес сервера на ${app.data.address}. Проверить — «Админ» → «Серверы».`)
        return json({ app })
      }

      // ---------- «Деньги» (ROADMAP 35) ----------
      // ---------- Подписка Plus (ROADMAP 26) ----------
      case 'plus': {
        const r = await plusAdminList(env)
        // Доход за месяц — из журнала «Денег»: счета plus_30d, оплаченные в этом месяце, минус возвраты
        const { rows } = await hubAdmin<{ rows: LedgerRow[] }>(env, 'money')
        const plusRows = rows.filter((x) => x.item === 'plus_30d')
        const t = totals(plusRows, plusRows)
        return json({ ...r, income: { month: t.month.net, year: t.year.net, count: t.month.count } })
      }
      case 'plus/adjust': {
        const nick = String(body.nick ?? '').trim()
        if (!NAME_RE.test(nick)) return json({ error: 'Некорректный ник' }, 400)
        const rec = await plusAdminAdjust(env, nick, body.days, body.expected, role.nick)
        const text = body.days === 0 ? 'Администратор отключил Plus' : 'Новый остаток Plus — ' + body.days + ' дн.'
        await hubAdmin(env, 'notify', { nick, kind: 'gift', text }).catch(() => {})
        return json({ nick, until: rec.until })
      }
      case 'plus/grant': {
        const target = String(body.nick ?? '').trim()
        if (!NAME_RE.test(target)) return json({ error: 'Ник: 3–16 латинских букв, цифр или _' }, 400)
        const rec = await plusAdminGrant(env, target, body.days, role.nick)
        await hubAdmin(env, 'notify', { nick: target, kind: 'gift', text: `⭐ Вам выдан Hytpotchi Plus на ${Number(body.days)} дн.` }).catch(() => {})
        return json({ nick: target, until: rec.until })
      }
      case 'plus/config': {
        const exclusive = await exclusiveIds(env)
        const chosen = [body.item, ...(Array.isArray(body.options) ? body.options : [])]
        if (chosen.some((id) => exclusive.has(String(id)))) return json({ error: 'Эксклюзивный личный заказ не может быть предметом Plus' }, 400)
        return json(await plusAdminConfig(env, body))
      }
      case 'plus/cape': {
        if (body.data === null) return json(await plusAdminConfig(env, { capeHash: null }))
        const bytes = Uint8Array.from(atob(String(body.data ?? '')), (c) => c.charCodeAt(0))
        if (!validCapePng(bytes)) return json({ error: 'Нужен PNG плаща: 64×32, 128×64, 256×128 или 512×256, до 256 КБ' }, 400)
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
        await env.SKINS.put(`tex:${hash}`, bytes)
        return json(await plusAdminConfig(env, { capeHash: hash }))
      }
      case 'plus/animated-cape': {
        if (body.data === null) return json(await plusAdminConfig(env, { animatedCapeHash: null }))
        const bytes = Uint8Array.from(atob(String(body.data ?? '')), (c) => c.charCodeAt(0))
        if (!validAnimatedCape(bytes)) return json({ error: 'Нужен PNG анимированного плаща: кадры-плащи (64×32, 128×64, 256×128 или 512×256) друг под другом, от 2 до 64 кадров, высота до 8192, до 512 КБ' }, 400)
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
        await env.SKINS.put(`tex:${hash}`, bytes)
        return json(await plusAdminConfig(env, { animatedCapeHash: hash }))
      }
      case 'profile/catalog':
      case 'profile/create':
      case 'profile/items':
      case 'profile/grant':
      case 'profile/revoke':
      case 'profile/history':
      case 'profile/custom':
        if(!role.staff)return json({error:'Только для администраторов'},403)
        return json(await hubAdmin(env,op,{nick:op==='profile/custom'?role.nick:body.nick,by:role.nick,award:body.award,filters:body.filters,before:body.before,items:body.items,art:body.art,uid:body.uid}))
      case 'money/coins':
      case 'money/adjust':
        if(!role.owner)return json({error:'Кошельки доступны только владельцу'},403)
        return json(await hubAdmin(env,op,{...body,by:role.nick}))
      case 'money':
      case 'money/csv': {
        const { rows } = await hubAdmin<{ rows: LedgerRow[] }>(env, 'money')
        const shown = filterRows(rows, cleanFilter(body))
        if (op === 'money/csv') return json({ csv: toCsv(shown, body.kind === 'refunds' ? 'refunds' : 'sales'), count: shown.length })
        return json({ rows: shown.slice(0, 500), more: Math.max(0, shown.length - 500), totals: totals(rows, shown), total: rows.length })
      }
      // Подтянуть старые счета из KV пачками по 50 (до журнала «Денег» их не было)
      case 'money/import': {
        const page = await env.SKINS.list({ prefix: 'pay:', limit: 50, cursor: typeof body.cursor === 'string' ? body.cursor : undefined })
        const batch: { id: string; record: unknown }[] = []
        for (const k of page.keys) {
          const raw = await env.SKINS.get(k.name)
          if(raw){
            const record=JSON.parse(raw)
            if(!record.coins)batch.push({id:k.name.slice(4),record})
          }
        }
        const { added } = await hubAdmin<{ added: number }>(env, 'ledger/import', { rows: batch })
        return json({ added, seen: page.keys.length, cursor: page.list_complete ? null : page.cursor })
      }

      // ---------- Модерация (ROADMAP 33) ----------
      case 'moderation/reports': {
        const q = await hubAdmin<{ open: { ownerNick: string }[]; closed: unknown[] }>(env, 'reports')
        const bans = JSON.parse((await env.SKINS.get(`modbans:${role.nick.toLowerCase()}`)) ?? '[]') as { nick: string; until: number }[]
        return json({ ...q, myBans: bans.filter((b) => b.until > Date.now()) })
      }
      case 'moderation/shot':
      case 'moderation/resolve': {
        const r = await hubAdmin<{ ownerNick: string }>(env, 'reports/get', { id: body.id })
        // Жалобу на собственный скриншот модератор не разбирает
        if (r.ownerNick.toLowerCase() === role.nick.toLowerCase()) return json({ error: 'Это жалоба на ваш скриншот — её разберёт другой модератор или админ' }, 403)
        if (op === 'moderation/shot') return json(await hubAdmin(env, 'reports/shot', { id: body.id, kind: body.kind, n: body.n }))
        // Скриншоты сотрудников убирает только владелец
        if (body.action !== 'ok' && !role.owner && (await isTeamNick(env, r.ownerNick))) return json({ error: 'Скриншот сотрудника убирает только владелец' }, 403)
        return json(await hubAdmin(env, 'reports/resolve', { id: body.id, action: body.action, by: role.nick }))
      }
      // Временная блокировка: 1 ч, 1 д или 7 д, с причиной. Бессрочная — только админы и поддержка
      case 'moderation/ban': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        const hours = Number(body.hours)
        if (!MOD_BAN_HOURS.includes(hours)) return json({ error: 'Срок: 1 час, 1 день или 7 дней' }, 400)
        if (nick.toLowerCase() === role.nick.toLowerCase()) return json({ error: 'Себя заблокировать нельзя' }, 400)
        if (!role.owner && (await isTeamNick(env, nick))) return json({ error: 'Сотрудника блокирует только владелец' }, 403)
        const until = Date.now() + hours * 3600_000
        const info = await hubAdmin<{ nick: string; ban: { until: number | null } | null }>(env, 'player/ban', {
          nick, reason: body.reason, until, by: role.nick, byOwner: role.owner,
        })
        await env.SKINS.put(`ban:${info.nick.toLowerCase()}`, JSON.stringify({ until }), { expirationTtl: Math.max(60, hours * 3600) })
        const key = `modbans:${role.nick.toLowerCase()}`
        const mine = (JSON.parse((await env.SKINS.get(key)) ?? '[]') as { nick: string; until: number; reason: string; at: number }[]).filter((b) => b.until > Date.now() && b.nick !== info.nick)
        await env.SKINS.put(key, JSON.stringify([{ nick: info.nick, until, reason: String(body.reason ?? '').slice(0, 300), at: Date.now() }, ...mine].slice(0, 50)))
        return json(info)
      }
      // Снять свою блокировку раньше срока (чужую — нет)
      case 'moderation/unban': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        const p = await hubAdmin<{ nick: string; ban?: { by?: string } | null }>(env, 'player', { nick })
        if (!p.ban) return json({ error: 'Игрок не заблокирован' }, 409)
        if (!role.staff && (p.ban.by ?? '').toLowerCase() !== role.nick.toLowerCase()) return json({ error: 'Снять можно только свою блокировку' }, 403)
        const info = await hubAdmin<{ nick: string }>(env, 'player/unban', { nick })
        await env.SKINS.delete(`ban:${info.nick.toLowerCase()}`)
        const key = `modbans:${role.nick.toLowerCase()}`
        const mine = JSON.parse((await env.SKINS.get(key)) ?? '[]') as { nick: string }[]
        await env.SKINS.put(key, JSON.stringify(mine.filter((b) => b.nick.toLowerCase() !== info.nick.toLowerCase())))
        return json(info)
      }

      case 'payment/recheck': {
        const id = typeof body.id === 'string' ? body.id : ''
        if (!(await paymentRecord(env, id))) return json({ error: 'Счёт не найден' }, 404)
        return json({ status: await settle(env, id, shopNotify(env)) })
      }

      case 'announce': {
        const text = String(body.text ?? '').trim()
        const r = await hubAdmin<{ announcement: unknown }>(env, 'announce/set', { text, by: role.nick })
        // Автопост в каналы (ROADMAP 15); ошибка каналов объявлению не мешает
        let shared = null
        if (text && r.announcement) {
          try {
            shared = await autoShare(env, 'announce', null, `📢 ${text}`)
          } catch (e) {
            console.error('Автопост объявления', e)
          }
        }
        return json({ ...r, shared: shared ? shared.status : null })
      }

      case 'sales':
      case 'sales/save':
      case 'sales/delete':
      case 'sales/window':
      case 'sales/set':
      case 'sales/unset':
      case 'sales/holiday': {
        let { config } = await hubAdmin<{ config: SalesConfig }>(env, 'sales')
        if (op === 'sales/save') {
          let sale
          try {
            sale = cleanCustomSale((body.sale ?? {}) as Record<string, unknown>, role.nick)
          } catch (e) {
            return json({ error: (e as Error).message }, 400)
          }
          config = { ...config, custom: [...config.custom.filter((s) => s.id !== sale.id), sale] }
        } else if (op === 'sales/delete') {
          config = { ...config, custom: config.custom.filter((s) => s.id !== body.id) }
        } else if (op === 'sales/window' || op === 'sales/set') {
          try {
            if (op === 'sales/window') {
              const { id, window } = cleanWindow(body)
              const windows = { ...config.windows }
              delete windows[id]
              config = { ...config, windows: window ? { ...windows, [id]: window } : windows }
            } else {
              const set = cleanSet((body.set ?? {}) as Record<string, unknown>, role.nick)
              config = { ...config, sets: [...(config.sets ?? []).filter((s) => s.id !== set.id), set] }
            }
          } catch (e) {
            return json({ error: (e as Error).message }, 400)
          }
        } else if (op === 'sales/unset') {
          config = { ...config, sets: (config.sets ?? []).filter((s) => s.id !== body.id) }
        } else if (op === 'sales/holiday') {
          const id = String(body.id ?? '')
          const disabled = config.disabled.filter((x) => x !== id)
          config = { ...config, disabled: body.enabled === false ? [...disabled, id] : disabled }
        }
        if (op !== 'sales') config = (await hubAdmin<{ config: SalesConfig }>(env, 'sales/set', { config })).config
        return json(salesOverview(config))
      }

      // Привязка Telegram для админки в Telegram (tgadmin.ts): владелец, админы, «Поддержка»
      case 'telegram': {
        const ready = !!env.TELEGRAM_TOKEN
        return json({ ready, linked: ready ? await linkOf(env, role.nick) : null })
      }
      case 'telegram/code': {
        if (!env.TELEGRAM_TOKEN) return json({ error: 'Бот Telegram не подключён — попросите владельца' }, 400)
        const code = await linkCode(env, role.nick)
        const name = await botName(env)
        return json({ code, bot: name, link: `https://t.me/${name}?start=${code}`, ttl: LINK_TTL })
      }
      case 'telegram/unlink':
        await unlink(env, role.nick)
        return json({ linked: null })
      case 'server/telegram': {
        if (!role.owner) return json({ error: 'Только для владельца' }, 403)
        return json(await setupTelegram(env, new URL(request.url).origin))
      }
      // Сводка дня в Telegram (digest.ts, ROADMAP 48): включить, выключить, время — только владелец
      case 'server/digest':
      case 'server/digest/save': {
        if (!role.owner) return json({ error: 'Только для владельца' }, 403)
        if (op === 'server/digest') return json(await digestConfig(env))
        const config = cleanDigest(body)
        if (!config) return json({ error: 'Время — ЧЧ:ММ, минуты кратны 5 (например, 23:00)' }, 400)
        return json(await saveDigest(env, config))
      }

      case 'server':
      case 'server/backup':
      case 'server/link':
      case 'server/test': {
        if (!role.owner) return json({ error: 'Только для владельца' }, 403)
        if (op === 'server/backup') {
          try {
            return json({ snapshot: await backupNow(env) })
          } catch (e) {
            return json({ error: (e as Error).message }, 500)
          }
        }
        if (op === 'server/link') {
          try {
            const token = await downloadToken(env, String(body.date ?? ''))
            return json({ url: `${new URL(request.url).origin}/api/backup/download?t=${token}` })
          } catch (e) {
            return json({ error: (e as Error).message }, 400)
          }
        }
        const state = await monitorState(env)
        if (op === 'server/test') {
          if (!env.TELEGRAM_TOKEN) return json({ error: 'Telegram не подключён: нет секрета TELEGRAM_TOKEN' }, 400)
          if (!state.chat) return json({ error: 'Напишите боту в Telegram любое сообщение — сервер найдёт чат в течение 5 минут' }, 400)
          return json({ sent: await telegram(env, state.chat.id, `🔔 Пробное сообщение Hytpotchi от ${role.nick}: оповещения работают.`) })
        }
        return json({
          backupReady: !!env.BACKUP,
          backups: await listSnapshots(env),
          telegram: !!env.TELEGRAM_TOKEN,
          monitor: { beatAt: state.beatAt, relayOk: state.relayOk, vpsDown: state.vpsDown, chat: state.chat?.name ?? null },
        })
      }

      case 'holiday':
      case 'holiday/set': {
        let { config } = await hubAdmin<{ config: HolidayConfig }>(env, 'holiday')
        if (op === 'holiday/set') {
          try {
            config = cleanHolidayConfig(body, config)
          } catch (e) {
            return json({ error: (e as Error).message }, 400)
          }
          config = (await hubAdmin<{ config: HolidayConfig }>(env, 'holiday/set', { config })).config
        }
        return json({ config, active: activeHoliday(config, await currentSales(env)) })
      }

      // SMM-посты и блогеры (ROADMAP 31, smm.ts)
      case 'smm/posts':
        return json(await hubAdmin(env, 'smm/posts'))
      case 'smm/save':
      case 'smm/delete':
        return json(await hubAdmin(env, op, { ...body, by: role.nick, staff: role.staff }))
      case 'smm/submit': {
        const r = await hubAdmin<{ post: Post }>(env, 'smm/submit', { id: body.id, by: role.nick, staff: role.staff })
        if (!role.staff) {
          await notifyTeam(
            env,
            new URL(request.url).origin,
            `📣 Пост от ${role.nick} ждёт одобрения:\n${r.post.text.slice(0, 300)}${r.post.link ? `\n${r.post.link}` : ''}\n\nОпубликовать или вернуть — в лаунчере: «Админ» → «SMM».`,
            'staff',
          )
        }
        return json(r)
      }
      case 'smm/reject':
        return json(await hubAdmin(env, 'smm/reject', { id: body.id, note: body.note }))
      case 'smm/publish': {
        const { post, pending, config } = await hubAdmin<{ post: Post; pending: Channel[]; config: ChannelConfig }>(env, 'smm/lock', { id: body.id })
        const results = await publishPost(post, pending, config, env.TELEGRAM_TOKEN)
        return json(await hubAdmin(env, 'smm/published', { id: post.id, results, by: role.nick }))
      }
      case 'smm/channels':
        return json(await hubAdmin(env, 'smm/channels'))
      case 'smm/auto/set':
        if (!role.owner) return json({ error: 'Автопосты настраивает только владелец' }, 403)
        return json(await hubAdmin(env, 'smm/auto/set', { auto: body.auto }))
      case 'smm/channels/set':
        if (!role.owner) return json({ error: 'Каналы настраивает только владелец' }, 403)
        return json(await hubAdmin(env, 'smm/channels/set', { channels: body.channels }))
      case 'smm/bloggers':
        return json(await hubAdmin(env, 'smm/bloggers'))
      case 'smm/me':
        return json(await hubAdmin(env, 'smm/me', { nick: role.nick }))
      case 'smm/blogger/set':
      case 'smm/payout':
        // Деньги блогеров — владелец; отметить выплату может и бухгалтер (ROADMAP 35)
        if (!role.owner && !(op === 'smm/payout' && role.roles.includes('accountant'))) return json({ error: 'Только для владельца' }, 403)
        return json(await hubAdmin(env, op, { ...body, by: role.nick }))

      case 'referral':
        return json(await hubAdmin(env, 'referral'))
      case 'referral/set': {
        const config = cleanConfig(body)
        for (const id of [config.friend, config.three]) {
          const item = id ? CATALOG.find((c) => c.id === id) : undefined
          if (id && (!item || item.draft || isRetired(id) || isRemoved(id))) return json({ error: `Нет такого предмета в магазине: ${id}` }, 400)
        }
        if (config.three && !config.friend) return json({ error: 'Сначала выберите награду за друга' }, 400)
        return json(await hubAdmin(env, 'referral/set', { config }))
      }

      // 3D-модели косметики, загруженные из лаунчера (cosmetics-custom.ts)
      case 'models':
        return json(await listModels(env, actor))
      case 'models/save':
        return json(await saveModel(env, body, actor))
      case 'models/delete':
        return json(await deleteModel(env, body.id, actor))
      case 'models/submit': {
        const r = await submitModel(env, body.id, actor)
        const m = r.items.find((x) => x.id === body.id)
        await notifyTeam(
          env,
          new URL(request.url).origin,
          `🧩 ${role.nick} прислал 3D-модель «${m?.name ?? String(body.id)}» на рассмотрение${m && m.price > 0 ? ` (предлагает ${m.price} ₽)` : ''}.\n\nОдобрить или вернуть — в админке (кнопка ниже) или в лаунчере: «Админ» → «3D-модели».`,
          'staff',
        )
        return json(r)
      }
      case 'models/reject':
        return json(await rejectModel(env, body, actor))
      case 'models/publish':
        return json(await publishModel(env, body.id, actor))
      case 'models/states':
        return json(await itemStates(env))
      case 'models/state':
        return json(await setItemState(env, body.id, body.state))
      case 'models/approve': {
        const { author, ...r } = await approveModel(env, body, actor)
        // Автору — его предмет бесплатно
        if (author) {
          const list = await owned(env, author)
          if (!list.includes(String(body.id))) await setOwned(env, author, [...list, String(body.id)])
        }
        return json(r)
      }
      case 'models/wear': {
        const model = await ownDraft(env, body.id, actor)
        const key = `cos:${role.nick.toLowerCase()}`
        const prev = JSON.parse((await env.SKINS.get(key)) ?? '[]') as string[]
        const next = body.on === false ? prev.filter((id) => id !== model.id) : [...prev.filter((id) => id !== model.id), model.id]
        const items = cleanSelection(next, await owned(env, role.nick), role.nick)
        await env.SKINS.put(key, JSON.stringify(items))
        return json({ items })
      }

      // Скриншоты в профиле (ROADMAP 28): жалобы приходят в поддержку, убирают админы
      case 'shots': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        return json(await hubAdmin(env, 'shots', { nick }))
      }
      case 'shots/get':
        return json(await hubAdmin(env, 'shots/get', { userId: body.userId, id: body.id, kind: body.kind, n: body.n }))
      case 'shots/delete':
        return json(await hubAdmin(env, 'shots/delete', { userId: body.userId, id: body.id }))

      default:
        return json({ error: 'Нет такого действия' }, 404)
    }
  }
}
