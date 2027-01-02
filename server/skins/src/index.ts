/**
 * Сервер Hytpotchi — Cloudflare Worker.
 *
 * Скины в формате CustomSkinLoader (CustomSkinAPI):
 *   GET  /{ник}.json           → {"username": "...", "skins": {"default"|"slim": "<hash>"}}
 *   GET  /textures/{hash}      → PNG
 * Загрузка скина владельцем ника (токен аккаунта Hytpotchi):
 *   PUT    /api/skins/{ник}?model=slim|default   (тело — PNG, Authorization: Bearer <токен>)
 *   DELETE /api/skins/{ник}
 *
 * Аккаунты и друзья — Durable Object FriendsHub (см. hub.ts):
 *   POST /api/account/*, POST /api/friends/*, POST /api/referral/* («Пригласи друга», referral.ts)
 *   POST /api/promo/me, /api/promo/enter {code} — код блогера (smm.ts, ROADMAP 31)
 *   POST /api/rate/me {version}, /api/rate/vote {version, vote, text} — оценка обновления (rate.ts, ROADMAP 30)
 * Плащ (тот же владелец ника): PUT/DELETE /api/capes/{ник}   (PNG 64×32, 128×64, 256×128 или 512×256)
 * Косметика (мод Hytpotchi Cosmetics): GET /api/cosmetics/catalog, GET|PUT /api/cosmetics/{ник} (см. cosmetics.ts)
 * Магазин (см. shop.ts): POST /api/shop/buy (лаунчер), POST /api/shop/order (сайт, по нику), вебхук /api/shop/lava
 * Акции (см. sales.ts) — цены в каталоге уже со скидкой. Админка, отчёты о вылетах, объявление — admin-routes.ts
 * Скины и плащи на ванилле без модов — API Yggdrasil для authlib-injector: /yggdrasil/* (см. yggdrasil.ts)
 * Туннель «играть вместе без модов» — Durable Object TunnelRelay на каждый мир (см. tunnel.ts):
 *   GET  /api/tunnel/{hostId}/control|data|join   (WebSocket)
 *
 * Ник принадлежит аккаунту Hytpotchi: скин для зарегистрированного ника может загрузить только
 * его владелец, поэтому скины не путаются. Старые лаунчеры (до аккаунтов) публикуют скин по-прежнему —
 * ключом, закреплённым за ником, — но только под ником, который никто не зарегистрировал.
 */

export { FriendsHub } from './hub.ts'
import {creatorRoute,type CreatorEnv} from './creator.ts'
import { CF_LOADERS, PRESETS, PresetError, presetFiles } from './curseforge.ts'
import { CF_CLASS, CF_LOADER, CfError, cfCategories, cfClient, cfFiles, cfResolve, cfSearch } from './cfcatalog.ts'
import {roleOfNick as creatorRole} from './admin-routes.ts'
export {CreatorHub} from './creator.ts'
import { relayVia } from './hub.ts'
export { TunnelRelay } from './tunnel.ts'
import { SiteLinkCore, publicBase, siteLinkTick } from './sitelink.ts'
import { handleYggdrasil, rememberUuid, type YggHub } from './yggdrasil.ts'
import { CATALOG, CATALOG_VERSION, cleanSelection, isDraft, isRemoved } from './cosmetics.ts'
import { cleanCode as cleanBloggerCode, STARLOCS_CODE } from './smm.ts'
import {
  adminRole,
  backupNow,
  cosmeticsNick,
  nickBanned,
  currentHoliday,
  currentSales,
  handleAdmin,
  hubAdmin,
  isTeamNick,
  journaled,
  monitorState,
  saveAliases,
  saveMonitorState,
  shopNotify,
} from './admin-routes.ts'
import { checkServers, eventsCron, handlePartners, notifyServerAdmins } from './partners.ts'
import type { Connect } from './servers.ts'
import { seasonKey, THEMES } from './holiday.ts'
import { serveDownload } from './backup.ts'
import { handleTelegram, notifyTeam, refreshBotAfterDeploy } from './tgadmin.ts'
import { digestCron } from './digest.ts'
import { achievements } from './achievements.ts'
import { BadgeError, badgesOf, MAX_BATCH, mainBadges, setMain } from './badges.ts'
import { isModRequest, MemoCache } from './modcache.ts'
import { beatAllowed, cronCheck, onBeat, telegramDiag } from './monitor.ts'
import { exclusiveIds, serveModelFile, syncCatalog } from './cosmetics-custom.ts'
import { catalogWithSales } from './sales.ts'
import {
  animatedCapeFor, capeFor, claimTrial, exclusiveItems, extendPlus, giveTrial, plusConfig, plusOf, PlusError, plusReminders, plusView, publicPlus, setCapeMode, setProfile, votePlus,
} from './plus.ts'
import { autoCron } from './smm-auto.ts'
import { MAX_PACK } from './packs.ts'
import {
  ShopError,
  clearNewGifts,
  createPayment,
  grant,
  handleNotification,
  newGifts,
  owned,
  paymentRecord,
  paymentsOf,
  returnPage,
  setOwned,
  settle,
  settlePending,
  settleRefunds,
  shopEnabled,
} from './shop.ts'

interface DONamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(req: Request): Promise<Response> }
}

import { wallet } from './wallet.ts'
export interface Env extends CreatorEnv {
  COIN_STORE?:string
  CURSEFORGE_API_KEY?: string
  SKINS: KVNamespace
  /** Статические файлы (mesh JSON и PNG текстуры) из assets/ */
  ASSETS?: { fetch(request: Request): Promise<Response> }
  /** Аккаунты и друзья. Может отсутствовать на старом развёртывании */
  FRIENDS?: DONamespace
  /** Туннели для совместной игры */
  TUNNEL?: DONamespace
  /** Ключ подписи текстур для authlib-injector (wrangler secret put YGG_PRIVATE_KEY) */
  YGG_PRIVATE_KEY?: string
  /** Магазин LAVA (wrangler secret put …): без них платные предметы не продаются */
  LAVA_SHOP_ID?: string
  LAVA_SECRET_KEY?: string
  /** Дополнительный ключ LAVA: проверка подписи вебхуков */
  LAVA_ADDITIONAL_KEY?: string
  /** Ники админов через запятую (wrangler secret put ADMIN_NICKS): выдача косметики из лаунчера */
  ADMIN_NICKS?: string
  /** Ежедневные копии данных (backup.ts) — отдельное хранилище KV */
  BACKUP?: KVNamespace
  /** Оповещения владельцу (monitor.ts): ключ бота Telegram — wrangler secret put TELEGRAM_TOKEN */
  TELEGRAM_TOKEN?: string
  /** Общий ключ с релеем на VPS: подпись пропусков и сигнал «я жив» */
  RELAY_KEY?: string
  /** Адрес релея на VPS (секрет): ws://<адрес>:8443 — для туннелей и проверки лицензии */
  RELAY_URL?: string
  /** Обратная связь с сайтом на VPS (sitelink.ts): https://<сайт>/hyt-link; без него — адрес по умолчанию */
  SITE_LINK_URL?: string
  /** Durable Object этой связи */
  SITE_LINK?: DONamespace
}

/**
 * Копия данных — раз в сутки (03:30 по Москве); остальной крон — раз в минуту: связь с сайтом
 * (sitelink.ts), раз в 5 минут — автопосты и проверка VPS, раз в 10 — счета, раз в 30 — возвраты
 */
const BACKUP_CRON = '30 0 * * *'

/** Что надето у игрока — ответы моду, полминуты в памяти этого экземпляра воркера (modcache.ts) */
const modCosmetics = new MemoCache<{ items: string[]; owned: string[]; animatedCape?: string }>()

interface Profile {
  username: string
  model: 'default' | 'slim'
  hash: string
  updated: string
}

const NAME_RE = /^[A-Za-z0-9_]{3,16}$/
const HASH_RE = /^[0-9a-f]{64}$/

const MAX_PNG = 64 * 1024
const MAX_CAPE = 256 * 1024

async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function json(body: unknown, status = 200, cache = 'no-store'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache },
  })
}

function error(message: string, status: number): Response {
  return json({ error: message }, status)
}

/**
 * Разрешить запрос со страницы сайта (другой домен). Только для открытых методов без
 * куки и токенов — каталога и заказа с сайта, поэтому любой Origin безопасен.
 */
function cors(res: Response): Response {
  const out = new Response(res.body, res)
  out.headers.set('access-control-allow-origin', '*')
  out.headers.set('access-control-allow-methods', 'GET, POST, OPTIONS')
  out.headers.set('access-control-allow-headers', 'content-type')
  out.headers.set('access-control-max-age', '86400')
  return out
}

/** PNG 64×64 или 64×32 */
function validPng(bytes: Uint8Array): boolean {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 24 || bytes.length > MAX_PNG || !sig.every((b, i) => bytes[i] === b)) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const w = view.getUint32(16)
  const h = view.getUint32(20)
  return w === 64 && (h === 64 || h === 32)
}

/** Плащ: ширина вдвое больше высоты, 64…512 */
function validCape(bytes: Uint8Array): boolean {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 24 || bytes.length > MAX_CAPE || !sig.every((b, i) => bytes[i] === b)) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const w = view.getUint32(16)
  const h = view.getUint32(20)
  return [64, 128, 256, 512].includes(w) && h * 2 === w
}

const hubOf = (env: Env) => env.FRIENDS!.get(env.FRIENDS!.idFromName('hub'))

/** Описи сборок (packs.ts) — в своём экземпляре: ежедневная копия читает основной хаб целиком */
const packsOf = (env: Env) => env.FRIENDS!.get(env.FRIENDS!.idFromName('packs'))

async function packsRoute(request: Request, env: Env, op: string): Promise<Response> {
  if (!env.FRIENDS) return error('Аккаунты на этом сервере не включены — обновите его (wrangler deploy)', 501)
  if (request.method !== 'POST') return error('Только POST', 405)
  if (op === 'purge') return error('Нет такого действия', 404)
  let me: { id: string; nick: string } | null = null
  // Код открывают и без аккаунта; остальное — только вошедшие
  if (op !== 'get' && op !== 'rev') {
    const who = await hubOf(env).fetch(
      new Request('https://hub/internal/whoami', { method: 'POST', headers: { authorization: request.headers.get('authorization') ?? '' } }),
    )
    if (!who.ok) return who
    me = ((await who.json()) as { user: { id: string; nick: string } }).user
  }
  const text = await request.text()
  if (text.length > MAX_PACK) return error('Сборка слишком большая для описи', 413)
  let body: unknown = {}
  try {
    if (text) body = JSON.parse(text)
  } catch {
    return error('Некорректный JSON', 400)
  }
  const ip = request.headers.get('cf-connecting-ip') ?? 'local'
  return packsOf(env).fetch(new Request(`https://hub/internal/packs/${op}`, { method: 'POST', body: JSON.stringify({ me, ip, body }) }))
}

/** Хаб для API Yggdrasil */
function yggHub(env: Env): YggHub {
  const call = async (path: string, body: unknown, token?: string) =>
    hubOf(env).fetch(
      new Request(`https://hub${path}`, {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
    )
  return {
    async whoami(token) {
      const r = await call('/internal/whoami', {}, token)
      if (!r.ok) return null
      return ((await r.json()) as { user: { nick: string } }).user
    },
    async registered(nick) {
      return ((await (await call('/internal/nick', { nick })).json()) as { registered: boolean }).registered
    },
    async joined(serverId, nick) {
      await call('/internal/ygg/join', { serverId, nick })
    },
    async hasJoined(serverId, nick) {
      return ((await (await call('/internal/ygg/hasjoined', { serverId, nick })).json()) as { ok: boolean }).ok
    },
  }
}

/** Кто может менять скин ника: владелец аккаунта, никто (ник занят) или старый ключ (ник свободен) */

/** Ник аккаунта Hytpotchi по токену запроса; null — не вошёл */
async function tokenNick(request: Request, env: Env): Promise<string | null> {
  if (!env.FRIENDS) return null
  const who = await hubOf(env).fetch(
    new Request('https://hub/internal/whoami', {
      method: 'POST',
      headers: { authorization: request.headers.get('authorization') ?? '' },
    }),
  )
  if (!who.ok) return null
  return ((await who.json()) as { user: { nick: string } }).user.nick
}

async function nickAccess(request: Request, env: Env, nick: string): Promise<'owner' | 'taken' | 'free'> {
  if (!env.FRIENDS) return 'free'
  const hub = hubOf(env)
  const who = await hub.fetch(
    new Request('https://hub/internal/whoami', {
      method: 'POST',
      headers: { authorization: request.headers.get('authorization') ?? '' },
    }),
  )
  if (who.ok) {
    const { user } = (await who.json()) as { user: { nick: string } }
    if (user.nick.toLowerCase() === nick.toLowerCase()) return 'owner'
  }
  const reg = await hub.fetch(
    new Request('https://hub/internal/nick', { method: 'POST', body: JSON.stringify({ nick }) }),
  )
  const { registered } = (await reg.json()) as { registered: boolean }
  return registered ? 'taken' : 'free'
}

/** Старый способ (лаунчеры до аккаунтов): ник закрепляется за первым ключом */
async function legacyClaim(request: Request, env: Env, key: string): Promise<boolean> {
  const auth = request.headers.get('authorization') ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (token.length < 32 || token.length > 256) return false
  const tokenHash = await sha256Hex(new TextEncoder().encode(token))
  const claim = await env.SKINS.get(`claim:${key}`)
  if (claim === null) {
    await env.SKINS.put(`claim:${key}`, tokenHash)
    return true
  }
  return claim === tokenHash
}

/** Можно ли этому запросу менять скин ника */
async function mayEditSkin(request: Request, env: Env, nick: string): Promise<boolean> {
  const access = await nickAccess(request, env, nick)
  if (access === 'owner') return true
  if (access === 'taken') return false
  return legacyClaim(request, env, nick.toLowerCase())
}

const worker = {
  /** Крон (wrangler.toml): копия данных раз в сутки; раз в минуту — связь с сайтом; раз в 5 минут — проверка VPS, раз в 10 — счета */
  async scheduled(event: { cron: string; scheduledTime?: number }, env: Env): Promise<void> {
    if (event.cron === BACKUP_CRON) {
      const meta = await backupNow(env)
      console.log('Копия данных', JSON.stringify(meta))
      return
    }
    // Связь с сайтом на VPS: были посетители — подключиться. VPS ответил — он на связи (сторож)
    let vpsSeen = false
    try {
      vpsSeen = (await siteLinkTick(env)).vps
    } catch (e) {
      console.error('Связь с сайтом', e)
    }
    const minute = new Date(event.scheduledTime ?? Date.now()).getUTCMinutes()
    // Ежеминутный крон: счета и проверка VPS — только в минуты, кратные 5 (другой крон — всегда)
    if (event.cron === '* * * * *' && minute % 5 !== 0) {
      // Сигнал от самого VPS не доходит (нет выхода за границу) — отмечаем «на связи» сами, не чаще раза в 4 минуты
      if (vpsSeen) {
        const st = await monitorState(env)
        if (st.vpsDown || st.beatAt === null || Date.now() - st.beatAt > 4 * 60_000) await saveMonitorState(env, await onBeat(env, st, true))
      }
      return
    }
    // Счета и возвраты смотрят список ключей KV (на бесплатном тарифе — 1000 в сутки): реже, чем раз в 5 минут
    const every = (m: number) => event.cron !== '* * * * *' || minute % m === 0
    // Счета, по которым не дошёл вебхук LAVA, — выдать оплаченное (ошибка не мешает проверке VPS)
    if (every(10)) {
      // Меню команд Telegram-бота — один раз после каждой выкладки сервера (аудит С4)
      try {
        if (await refreshBotAfterDeploy(env, (env as { CF_VERSION_METADATA?: { id?: string } }).CF_VERSION_METADATA?.id)) console.log('Telegram: меню бота обновлено после выкладки')
      } catch (e) {
        console.error('Telegram: меню бота', e)
      }
      try {
        const r = await settlePending(env, shopNotify(env))
        if (r.checked) console.log('Перепроверка счетов', JSON.stringify(r))
      } catch (e) {
        console.error('Перепроверка счетов', e)
      }
    }
    // Начатые возвраты: LAVA подтвердила — забрать предмет (ROADMAP 5)
    if (every(30)) {
      try {
        const r = await settleRefunds(env, shopNotify(env))
        if (r.checked) console.log('Проверка возвратов', JSON.stringify(r))
      } catch (e) {
        console.error('Проверка возвратов', e)
      }
    }
    // Автопосты в каналы SMM: начавшиеся акции, новая версия лаунчера (ROADMAP 15)
    try {
      await autoCron(env)
    } catch (e) {
      console.error('Автопосты', e)
    }
    // Объявления по расписанию и напоминания о событиях (ROADMAP 6, 37)
    try {
      await eventsCron(env)
    } catch (e) {
      console.error('События и объявления', e)
    }
    // Сводка дня владельцу в Telegram, раз в день в заданное время (ROADMAP 48)
    try {
      if (every(5) && (await digestCron(env, event.scheduledTime ?? Date.now()))) console.log('Telegram: сводка дня отправлена')
    } catch (e) {
      console.error('Сводка дня', e)
    }
    // Plus: напомнить за 3 дня и в последний день (раз в час достаточно)
    if (minute === 0 && env.FRIENDS) {
      try {
        // kind gift — старые лаунчеры ведут в «Косметику»; новые по action — во вкладку «Plus» с кнопкой «Продлить»
        await plusReminders(env, async (nick, text, action) => {
          await hubOf(env).fetch(new Request('https://hub/internal/admin/notify', { method: 'POST', body: JSON.stringify({ nick, kind: 'gift', text, action }) }))
        })
      } catch (e) {
        console.error('Plus: напоминания', e)
      }
    }
    // Чат: раз в сутки стираем сообщения старше 30 дней (chat.ts)
    if (minute === 0 && new Date(event.scheduledTime ?? Date.now()).getUTCHours() === 1 && env.FRIENDS) {
      await hubOf(env)
        .fetch(new Request('https://hub/internal/admin/chat/purge', { method: 'POST', body: '{}' }))
        .catch((e) => console.error('Чат: старые сообщения', e))
      // Коды сборок старше 90 дней (packs.ts)
      await packsOf(env)
        .fetch(new Request('https://hub/internal/packs/purge', { method: 'POST', body: '{}' }))
        .catch((e) => console.error('Сборки: старые коды', e))
    }
    // Партнёрские серверы: опросить, упавшие больше суток — скрыть (ROADMAP 34)
    try {
      const { connect } = await import('cloudflare:sockets')
      const r = await checkServers(env, connect as unknown as Connect)
      if (r.events.length) console.log('Проверка серверов', JSON.stringify(r))
    } catch (e) {
      console.error('Проверка серверов', e)
    }
    let before = await monitorState(env)
    if (vpsSeen && (before.vpsDown || before.beatAt === null || Date.now() - before.beatAt > 4 * 60_000)) {
      before = await onBeat(env, before, true)
      await saveMonitorState(env, before)
    }
    const after = await cronCheck(env, before)
    if (JSON.stringify(after) !== JSON.stringify(before)) await saveMonitorState(env, after)
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    // Сайт (другой домен) ходит сюда с токеном входа: профиль, кабинет, покупка без ввода ника
    const site = SITE_API.some((re) => re.test(new URL(request.url).pathname))
    if (site && request.method === 'OPTIONS') return siteCors(new Response(null, { status: 204 }))
    const res = await route(request, env)
    return site ? siteCors(res) : res
  },
}
export default worker

/** Обратная связь с сайтом на VPS (sitelink.ts): запросы сайта обрабатывает этот же сервер */
export class SiteLink extends SiteLinkCore {
  protected async handle(request: Request): Promise<Response> {
    const response = await worker.fetch(request, this.env as Env)
    if (response.status !== 404 || !new URL(request.url).pathname.startsWith('/cosmetics/')) return response
    const assets = (this.env as Env).ASSETS
    return assets ? assets.fetch(request) : response
  }
}

/**
 * Пути, которые сайт вызывает напрямую: открытые (профиль, скин) и с токеном аккаунта (кабинет).
 * Токен — в заголовке Authorization, без куки, поэтому любой Origin безопасен: чужой сайт без
 * токена ничего чужого не сделает.
 */
const SITE_API = [
  /^\/api\/profile\/[^/]+$/,
  /^\/api\/achievements\/[^/]+$/,
  /^\/api\/account\/(login|register|me|logout)$/,
  /^\/api\/friends\/list$/,
  /^\/api\/holiday$/,
  /^\/api\/cosmetics\/catalog$/,
  /^\/api\/cosmetics\/[^/]+$/,
  /^\/api\/shop\/(buy|mine|payment\/[^/]+)$/,
  /^\/textures\/[0-9a-f]+$/,
]

function siteCors(res: Response): Response {
  const out = new Response(res.body, res)
  out.headers.set('access-control-allow-origin', '*')
  out.headers.set('access-control-allow-methods', 'GET, POST, PUT, OPTIONS')
  out.headers.set('access-control-allow-headers', 'content-type, authorization')
  out.headers.set('access-control-max-age', '86400')
  return out
}

import { cleanDesign, validGif } from './profile-design.ts'

async function avatarAccess(env:Env,nick:string,request?:Request,set?:unknown) {
  const res=await hubOf(env).fetch(new Request('https://hub/internal/avatar-access',{
    method:'POST',headers:{authorization:request?.headers.get('authorization')??''},body:JSON.stringify({nick,set})
  }))
  if(!res.ok) throw Error('Не удалось проверить видимость')
  return await res.json() as {allowed:boolean;visibility:string}
}

async function route(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const path = decodeURIComponent(url.pathname)

    if(path==='/api/creator'||path.startsWith('/api/creator/files/')){
      if(!env.CREATOR || !env.FRIENDS)return error('Сервис Creator пока не подключён',503)
      if(request.headers.has('x-hyt-team')){
        const role=await adminRole(request,env)
        if(!role?.owner || path!=='/api/creator' || request.method!=='POST')return error('Нет доступа',403)
        const data=await request.clone().json().catch(()=>null) as {action?:string}|null
        if(!['list','pro','review','block','resolve','issueCode','hideComment','media','runner'].includes(data?.action??''))return error('Нет доступа',403)
        const {id}=await hubAdmin<{id?:string}>(env,'tg/creator-id',{nick:role.nick})
        if(!id)return error('Нет аккаунта',403)
        return creatorRoute(request,env,{id,nick:role.nick,admin:true})
      }
      const who=await hubOf(env).fetch(new Request('https://hub/internal/whoami',{
        method:'POST',headers:{authorization:request.headers.get('authorization')??''}
      }))
      if(!who.ok)return error('Войдите в Hytpotchi',401)
      const {user}=await who.json() as {user:{id:string;nick:string}}
      const role=await creatorRole(env,user.nick)
      return creatorRoute(request,env,{id:user.id,nick:user.nick,admin:!!role?.owner})
    }

    if (request.method === 'GET' && path === '/') {
      return json(
        { service: 'hytpotchi-skins', ok: true, friends: !!env.FRIENDS, accounts: !!env.FRIENDS, tunnel: !!env.TUNNEL, shop: shopEnabled(env) },
        200,
        'public, max-age=60',
      )
    }

    // Партнёрские серверы: список и картинки для лаунчера (через релей), «Играть» (partners.ts)
    if (path.startsWith('/cosmetics/servers/') || path === '/cosmetics/picks/list.json' || path.startsWith('/cosmetics/srvimg/') || path.startsWith('/cosmetics/evimg/') || path === '/cosmetics/events/list.json' || path === '/cosmetics/themes/list.json' || path.startsWith('/cosmetics/themebg/') || path === '/api/servers/play') {
      const res = await handlePartners(request, env, path)
      if (res) return res
    }

    // Файлы 3D-моделей, загруженных из админки (встроенные отдаются из assets/, мимо Worker'а)
    const modelFile = await serveModelFile(request, env, path)
    if (modelFile) return modelFile
    // Каталог косметики = встроенные предметы + загруженные админами
    if (path.startsWith('/api/')) await syncCatalog(env)

    // Админка в Telegram: вебхук бота, страница мини-приложения и его действия (tgadmin.ts)
    if (path.startsWith('/api/telegram/') || path.startsWith('/api/tg/') || path === '/tg/app') {
      const tgRes = await handleTelegram(request, env, path)
      if (tgRes) return tgRes
    }

    const adminRes = await handleAdmin(request, env, path)
    if (adminRes) return adminRes

    if (path.startsWith('/api/packs/')) return packsRoute(request, env, path.slice('/api/packs/'.length))

    if (path === '/api/promo/enter' || path === '/api/promo/me') {
      if (!env.FRIENDS) return error('Аккаунты на этом сервере не включены', 501)
      if (request.method !== 'POST') return error('Только POST', 405)
      let forwarded = request
      if (path === '/api/promo/enter') {
        let body: Record<string, unknown>
        const raw = await request.clone().text()
        if (raw.length > 8192) return error('Слишком большой запрос', 413)
        try { body = JSON.parse(raw) as Record<string, unknown> } catch { return error('Некорректный JSON', 400) }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return error('Некорректный JSON', 400)
        // Never forward a client-supplied reward item. Only the server config can select it.
        const code = cleanBloggerCode(body.code)
        let rewardItem: string | undefined
        if (code === STARLOCS_CODE) {
          const restricted = await exclusiveIds(env) // also refresh custom model index
          const item = CATALOG.find((c) => c.id === 'end_hatt')
          if (!item || item.draft || isRemoved(item.id) || restricted.has(item.id) || exclusiveItems(await plusConfig(env)).has(item.id)) return error('Награда STARLOCS пока недоступна', 503)
          rewardItem = item.id
        }
        forwarded = new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify({ code: body.code, rewardItem }) })
      }
      const res = await hubOf(env).fetch(forwarded)
      if (!res.ok) return res
      // A pending claim is retried from promo/me; an ordinary blogger code never gets a prize.
      const internal = (action: string, body: Record<string, unknown> = {}) => hubOf(env).fetch(new Request(`https://hub/internal/promo/${action}`, { method: 'POST', headers: { authorization: request.headers.get('authorization') ?? '' }, body: JSON.stringify(body) }))
      try {
        const claimRes = await internal('claim')
        if (claimRes.ok) {
          const claim = await claimRes.json() as { nick: string; item: string; lease: string; orderId: string } | null
          if (claim) {
            await grant(env, claim.nick, [claim.item])
            await extendPlus(env, claim.nick, 1, { kind: 'trial', by: STARLOCS_CODE, orderId: claim.orderId })
            const done = await internal('finish', { lease: claim.lease })
            if (!done.ok) throw new Error('promo reward acknowledgement failed')
          }
        }
      } catch (e) { console.error('STARLOCS reward pending; retry on promo/me', e instanceof Error ? e.name : 'error') }
      return res
    }

    if (path.startsWith('/api/friends/') || path.startsWith('/api/account/') || path.startsWith('/api/promo/') || path.startsWith('/api/rate/') || path.startsWith('/api/orders/') || path.startsWith('/api/polls/') || path === '/api/events/going' || path === '/api/servers/report') {
      if (!env.FRIENDS) return error('Аккаунты на этом сервере не включены — обновите его (wrangler deploy)', 501)
      const res = await hubOf(env).fetch(request)
      if (path === '/api/servers/report' && res.ok) {
        const { text } = (await res.json()) as { text: string }
        await notifyServerAdmins(env, text)
        return json({ ok: true })
      }
      // Жалоба на сообщения в чате (chat.ts): обращение уже в «Поддержке», команде — уведомление
      if (path === '/api/friends/chat/report' && res.ok) {
        const { text } = (await res.json()) as { text: string }
        await notifyTeam(env, new URL(request.url).origin, `🚩 ${text.slice(0, 600)}\n\nОтветить: «Админ» → «Поддержка».`).catch(() => {})
        return json({ ok: true })
      }
      // Личные заказы (orders.ts): о новой заявке и отмене сообщаем админам
      if ((path === '/api/orders/create' || path === '/api/orders/cancel') && res.ok) {
        const { order } = (await res.clone().json()) as { order: { nick: string; refund?: number } }
        const text =
          path === '/api/orders/create'
            ? `🎨 ${order.nick} прислал заявку на личный заказ косметики. «Админ» → «Заказы».`
            : `🎨 ${order.nick} отменил личный заказ${order.refund ? ` — вернуть ${order.refund} ₽` : ''}.`
        await notifyTeam(env, new URL(request.url).origin, text, 'staff').catch(() => {})
      }
      // Новый владелец ника — старый скин с этим ником (от прежних офлайн-игроков) убираем
      // Лицензия привязана к аккаунту с другим ником — косметику в игре ищем и по нику лицензии
      if ((path === '/api/account/microsoft' || path === '/api/account/link-microsoft') && res.ok) {
        const body = (await res.clone().json()) as { user?: { nick?: string; aliases?: string[] } }
        if (body.user?.nick) await saveAliases(env, body.user.nick, body.user.aliases)
      }
      if (path === '/api/account/register' && res.ok) {
        const body = (await res.clone().json()) as { user?: { nick?: string } }
        const nick = body.user?.nick?.toLowerCase()
        // Удаление в KV на бесплатном тарифе — 1000 в сутки: удаляем, только если там что-то есть (чтение дешёвое)
        if (nick) {
          for (const key of [`profile:${nick}`, `claim:${nick}`]) if ((await env.SKINS.get(key)) !== null) await env.SKINS.delete(key)
        }
      }
      return res
    }

    // «Пригласи друга» (referral.ts): хаб решает, кому положена награда, предметы выдаём здесь (KV own:<ник>)
    if (path.startsWith('/api/referral/')) {
      if (!env.FRIENDS) return error('Аккаунты на этом сервере не включены', 501)
      const res = await hubOf(env).fetch(request)
      if (!res.ok) return res
      const body = (await res.json()) as Record<string, unknown> & { grants?: { nick: string; items: string[] }[] }
      for (const g of body.grants ?? []) {
        const list = await owned(env, g.nick)
        const add = g.items.filter((id) => !list.includes(id))
        if (add.length) await setOwned(env, g.nick, [...list, ...add])
      }
      delete body.grants
      // Названия наград — для «Аккаунтов»
      const rewards = body.rewards as Record<string, string | null> | undefined
      if (rewards) {
        const named = (id: string | null) => {
          const c = id ? CATALOG.find((x) => x.id === id) : undefined
          return c ? { id: c.id, name: c.name } : null
        }
        body.rewards = { friend: named(rewards.friend), three: named(rewards.three) }
      }
      return json(body)
    }

    if (path === '/yggdrasil' || path.startsWith('/yggdrasil/')) {
      if (!env.FRIENDS) return error('Аккаунты на этом сервере не включены', 501)
      return handleYggdrasil(request, env, yggHub(env))
    }

    const tunnel = /^\/api\/tunnel\/([0-9a-f]{24})\/(control|data|join)$/.exec(path)
    if (tunnel) {
      if (!env.TUNNEL) return error('Туннель на этом сервере не включён — обновите его (wrangler deploy)', 501)
      return env.TUNNEL.get(env.TUNNEL.idFromName(tunnel[1])).fetch(request)
    }

    // Профиль для CustomSkinLoader
    const profileMatch = /^\/([^/]+)\.json$/.exec(path)
    if (request.method === 'GET' && profileMatch) {
      const name = profileMatch[1]
      if (!NAME_RE.test(name)) return error('bad name', 400)
      const raw = await env.SKINS.get(`profile:${name.toLowerCase()}`)
      if (!raw) return error('not found', 404)
      const p = JSON.parse(raw) as Profile
      // Плащ Plus вместо своего, если подписка активна и игрок не выбрал «мой плащ» (ROADMAP 26)
      const cape = await capeFor(env, name, await env.SKINS.get(`cape:${name.toLowerCase()}`))
      return json({ username: p.username, skins: { [p.model]: p.hash }, ...(cape ? { cape } : {}) }, 200, 'public, max-age=60')
    }

    // Текстура
    const texMatch = /^\/textures\/([0-9a-f]+)$/.exec(path)
    if (request.method === 'GET' && texMatch) {
      const hash = texMatch[1]
      if (!HASH_RE.test(hash)) return error('bad hash', 400)
      const png = await env.SKINS.get(`tex:${hash}`, 'arrayBuffer')
      if (!png) return error('not found', 404)
      return new Response(png, {
        headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' },
      })
    }

    // Загрузка / удаление скина — только владелец ника
    const apiMatch = /^\/api\/skins\/([^/]+)$/.exec(path)
    if (apiMatch) {
      const name = apiMatch[1]
      if (!NAME_RE.test(name)) return error('Ник: 3–16 символов, латиница, цифры и _', 400)
      const key = name.toLowerCase()

      if (request.method === 'PUT') {
        const bytes = new Uint8Array(await request.arrayBuffer())
        if (!validPng(bytes)) return error('Нужен PNG 64×64 или 64×32 до 64 КБ', 400)
        if (!(await mayEditSkin(request, env, name)))
          return error('Скин для этого ника может загрузить только его владелец — войдите в аккаунт Hytpotchi', 403)
        const hash = await sha256Hex(bytes)
        const model = url.searchParams.get('model') === 'slim' ? 'slim' : 'default'
        await env.SKINS.put(`tex:${hash}`, bytes)
        const profile: Profile = { username: name, model, hash, updated: new Date().toISOString() }
        await env.SKINS.put(`profile:${key}`, JSON.stringify(profile))
        await rememberUuid(env, name)
        return json({ ok: true, hash })
      }

      if (request.method === 'DELETE') {
        if (!(await mayEditSkin(request, env, name))) return error('Этот ник принадлежит другому игроку', 403)
        await env.SKINS.delete(`profile:${key}`)
        return json({ ok: true })
      }
    }

    // Сигнал «я жив» от VPS с релеем (monitor.ts)
    if (path === '/api/monitor/beat' && request.method === 'POST') {
      if (!beatAllowed(env, request.headers.get('authorization'))) return error('Нет доступа', 403)
      const body = (await request.json().catch(() => ({}))) as { relay?: unknown }
      const state = await onBeat(env, await monitorState(env), body.relay !== false)
      await saveMonitorState(env, state)
      // Чат ещё не найден — подсказка, почему (без ключа и текстов сообщений)
      return json({ ok: true, chat: state.chat?.id ?? null, ...(!state.chat && { telegram: await telegramDiag(env) }) })
    }
    // Скачать копию данных по одноразовой ссылке из админки (backup.ts)
    if (path === '/api/backup/download' && request.method === 'GET') {
      return serveDownload(env, url.searchParams.get('t') ?? '')
    }

    // Праздничное оформление лаунчера и сайта (holiday.ts)
    if (path === '/api/holiday' && request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }))
    if (path === '/api/holiday' && request.method === 'GET') {
      return cors(json({ holiday: await currentHoliday(env) }, 200, 'public, max-age=60'))
    }
    // Подарок праздника: выдаётся аккаунту Hytpotchi один раз за сезон
    if (path === '/api/holiday/gift' && request.method === 'POST') {
      const nick = await tokenNick(request, env)
      if (!nick) return error('Подарок получают аккаунты Hytpotchi — войдите в аккаунт', 401)
      const h = await currentHoliday(env)
      const theme = THEMES.find((t) => t.id === h?.id)
      if (!h?.gift || !theme) return json({ gift: null, granted: false })
      const key = `gift:${seasonKey(theme)}:${nick.toLowerCase()}`
      if (await env.SKINS.get(key)) return json({ gift: h.gift, granted: false })
      const list = await owned(env, nick)
      if (!list.includes(h.gift.item)) await setOwned(env, nick, [...list, h.gift.item])
      await env.SKINS.put(key, h.gift.item)
      return json({ gift: h.gift, granted: true })
    }

    // Каталог CurseForge (вкладки каталога лаунчера): поиск, категории, подбор файла, файлы модпака
    const cfRoute = /^\/api\/cf\/(search|categories|resolve|files)$/.exec(path)
    if (cfRoute && request.method === 'POST') {
      const body = (await request.json().catch(() => null) ?? {}) as Record<string, unknown>
      const kind = cfRoute[1]
      const game = typeof body.gameVersion === 'string' && /^1\.\d{1,2}(\.\d{1,2})?$/.test(body.gameVersion) ? body.gameVersion : undefined
      const loader = typeof body.loader === 'string' && Object.hasOwn(CF_LOADER, body.loader) ? body.loader : undefined
      const type = typeof body.type === 'string' && Object.hasOwn(CF_CLASS, body.type) ? body.type : ''
      let cacheable = ''
      if (kind === 'search') {
        const offset = Number(body.offset ?? 0)
        if (!type || !Number.isInteger(offset) || offset < 0 || offset > 9_980) return error('Неверный запрос', 400)
        cacheable = JSON.stringify([type, String(body.query ?? '').slice(0, 100).trim().toLowerCase(), game, loader, String(body.sort ?? ''), offset, Number(body.category) || 0])
      } else if (kind === 'categories') {
        if (!type) return error('Неверный запрос', 400)
        cacheable = type
      } else if (kind === 'resolve') {
        if (!Number.isInteger(body.modId) || (body.modId as number) <= 0) return error('Неверный запрос', 400)
        cacheable = JSON.stringify([body.modId, game, loader])
      }
      const cache = typeof caches === 'undefined' ? null : (caches as unknown as { default: Cache }).default
      const cacheKey = cacheable ? new Request(`https://cache.hytpotchi/cf/${kind}/${encodeURIComponent(cacheable)}`) : null
      const hit = cacheKey ? await cache?.match(cacheKey) : undefined
      if (hit) return hit
      try {
        const call = cfClient(env.CURSEFORGE_API_KEY?.trim())
        let out: unknown
        if (kind === 'search') {
          out = await cfSearch(call, { type, query: String(body.query ?? '').slice(0, 100).trim(), gameVersion: game, loader,
            sort: String(body.sort ?? ''), offset: Number(body.offset ?? 0), category: Number.isInteger(body.category) ? body.category as number : undefined })
        } else if (kind === 'categories') out = { categories: await cfCategories(call, type) }
        else if (kind === 'resolve') out = { files: await cfResolve(call, body.modId as number, { game, loader }) }
        else out = { files: await cfFiles(call, Array.isArray(body.fileIds) ? body.fileIds as number[] : []) }
        const ttl = kind === 'categories' ? 86400 : kind === 'resolve' ? 3600 : 600
        const res = json(out, 200, `public, max-age=${ttl}`)
        if (cacheKey) await cache?.put(cacheKey, res.clone())
        return res
      } catch (e) {
        if (e instanceof CfError) return error(e.message, 404)
        console.error('CurseForge: каталог', e)
        return error('CurseForge недоступен, попробуйте позже', 502)
      }
    }
    // Studio: готовый набор модов с CurseForge (FTB Quests и зависимости) под версию игры и загрузчик
    if (path === '/api/studio/curseforge' && request.method === 'POST') {
      const body = await request.json().catch(() => null) as { preset?: unknown; game?: unknown; loader?: unknown } | null
      const preset = String(body?.preset ?? ''), game = String(body?.game ?? ''), loader = String(body?.loader ?? '')
      if (!Object.hasOwn(PRESETS, preset) || !/^1\.\d{1,2}(\.\d{1,2})?$/.test(game) || !Object.hasOwn(CF_LOADERS, loader)) {
        return error('Неверный запрос', 400)
      }
      const cache = typeof caches === 'undefined' ? null : (caches as unknown as { default: Cache }).default
      const cacheKey = new Request(`https://cache.hytpotchi/studio-cf/v2/${preset}/${game}/${loader}`)
      const hit = await cache?.match(cacheKey)
      if (hit) return hit
      try {
        const files = await presetFiles(env.CURSEFORGE_API_KEY?.trim(), preset, game, loader)
        const res = json({ files }, 200, 'public, max-age=21600')
        await cache?.put(cacheKey, res.clone())
        return res
      } catch (e) {
        if (e instanceof PresetError) return error(e.message, 404)
        console.error('Studio: CurseForge', e)
        return error('CurseForge недоступен, попробуйте позже', 502)
      }
    }
    // Косметика: каталог и что надето у игрока (менять — только владелец ника)
    if (path === '/api/cosmetics/catalog' && request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }))
    if (path === '/api/cosmetics/catalog' && request.method === 'GET') {
      // Мод в игре получает и черновики модельеров — чтобы автор увидел свой на себе (и другие на нём)
      const forMod = (request.headers.get('user-agent') ?? '').startsWith('HytpotchiCosmetics/')
      // ?retired=1 — с предметами, снятыми с продажи (пометка retired): новый лаунчер и сайт показывают их купившим
      const { items: all, sales, sale, sets } = catalogWithSales(await currentSales(env), forMod, url.searchParams.get('retired') === '1')
      // Предметы месяца Plus: в магазине не продаются (лаунчер показывает «только Plus»)
      const pc = await plusConfig(env)
      const exclusive = exclusiveItems(pc)
      const items = exclusive.size ? all.map((i) => (exclusive.has(i.id) ? { ...i, plusOnly: true } : i)) : all
      const res = json({ version: CATALOG_VERSION, shop: shopEnabled(env), items, sales, sets, sale, plusPrice: pc.price, plusDiscount: pc.discount }, 200, 'public, max-age=60')
      res.headers.set('vary', 'user-agent')
      return cors(res)
    }
    // Профиль игрока для сайта (страница ?u=<ник>, примерка на своём скине): скин, плащ, что надето
    const avatar = /^\/api\/avatar\/([A-Za-z0-9_]{3,16})$/.exec(path)
    if (avatar && request.method === 'GET') {
      const key = avatar[1].toLowerCase()
      const photo = await env.SKINS.get('avatar:' + key)
      if (!photo || await nickBanned(env, key)) return new Response(null, {status:404, headers:{'cache-control':'public, max-age=30'}})
      if (!(await avatarAccess(env,key)).allowed) return error('Фото скрыто',403)
      return new Response(Uint8Array.from(atob(photo), c=>c.charCodeAt(0)), {headers:{
        'content-type':photo.startsWith('R0lGOD')?'image/gif':'image/webp','x-content-type-options':'nosniff','cache-control':'no-store'
      }})
    }
    const profMatch = /^\/api\/profile\/([^/]+)(\/card)?$/.exec(path)
    if (profMatch && request.method === 'GET') {
      const name = profMatch[1]
      if (!NAME_RE.test(name)) return error('Ник — от 3 до 16 латинских букв, цифр или _', 400)
      const real = await cosmeticsNick(env, name)
      const raw = (await env.SKINS.get(`profile:${real.toLowerCase()}`)) ?? (await env.SKINS.get(`profile:${name.toLowerCase()}`))
      const p = raw ? (JSON.parse(raw) as Profile) : null
      const cape = await capeFor(env, real, await env.SKINS.get(`cape:${real.toLowerCase()}`))
      const cos = await env.SKINS.get(`cos:${real.toLowerCase()}`)
      const own = await owned(env, real)
      const registered = (await nickAccess(request, env, real)) !== 'free'
      if (!registered && !p) return error('Такого игрока нет в Hytpotchi', 404)
      const banned = await nickBanned(env, real)
      const membership = await publicPlus(env, real)
      const design = banned ? null : await env.SKINS.get('design:'+real.toLowerCase())
      const photo = profMatch[2] || banned ? null : await env.SKINS.get('avatar:'+real.toLowerCase())
      const stored=design?JSON.parse(design):null
      const staffDisplay=!!stored?.staffDisplay&&!!(await creatorRole(env,real))?.staff
      const style = stored ? cleanDesign(stored,!!membership,staffDisplay) : undefined
      if(style&&!staffDisplay) style.showcase=style.showcase.filter(id=>own.includes(id))
      const profile = {
        nick: p?.username ?? real,
        registered,
        avatar: photo && (await avatarAccess(env,real)).allowed ? photo : undefined,
        design: style,
        skin: p ? { url: `${publicBase(request, env)}/textures/${p.hash}`, slim: p.model === 'slim' } : null,
        cape: cape ? `${publicBase(request, env)}/textures/${cape}` : null,
        worn: banned ? [] : cleanSelection(cos ? JSON.parse(cos) : [], own, real),
        owned: own.length,
        plus: membership,
      }
      if (!profMatch[2]) return json(profile)
      // /card — профиль друга в лаунчере одним запросом: ещё значки, достижения и дата регистрации.
      // Только чтения KV (достижения пишут, лишь когда игрок заработал новое — как GET /api/achievements)
      const [b, ach] = registered ? await Promise.all([badgesOf(env, real), achievements(env, real)]) : [null, null]
      return json(
        {
          ...profile,
          // Игрок скрыл значок у ника — в профиле значков тоже не показываем
          badges: b && !b.hidden ? b.badges : [],
          mainBadge: b && !b.hidden ? b.main : null,
          achievements: ach ? ach.achievements : [],
          achievementsTotal: ach?.total ?? 0,
          created: b?.created ?? null,
        },
        200,
        'public, max-age=60',
      )
    }

    // Куда лаунчеру отправить токен Minecraft на проверку: релей в России (Mojang не отвечает
    // Cloudflare — см. mojangproof.ts). null — релей не настроен, сервер проверит сам
    if (path === '/api/mojang-check' && request.method === 'GET') {
      const via = relayVia(env)
      const url = via ? `${via.url.replace(/^ws/, 'http')}/mojang` : null
      return json({ url }, 200, 'public, max-age=300')
    }

    // Достижения (achievements.ts): посмотреть у любого игрока; лаунчер сообщает свои
    if (path === '/api/achievements/report' && request.method === 'POST') {
      const nick = await tokenNick(request, env)
      if (!nick) return error('Войдите в аккаунт Hytpotchi', 401)
      const body = (await request.json().catch(() => ({}))) as { ids?: unknown }
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string').slice(0, 50) : []
      return json(await achievements(env, nick, ids))
    }
    // Значки у ника (badges.ts, ROADMAP 39): свои, выбрать главный, главные значки списка ников
    // Подписка Plus (ROADMAP 26): экран «Plus» в «Косметике»
    if(path==='/api/plus/social' && request.method==='POST' && env.FRIENDS){
      return hubOf(env).fetch(new Request('https://hub/internal/profile-social',request))
    }
    if (path.startsWith('/api/plus/') && request.method === 'POST') {
      const nick = await tokenNick(request, env)
      if (!nick) return error('Войдите в аккаунт Hytpotchi', 401)
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
      try {

        if (path === '/api/plus/portrait') {
          const target=String(body.nick??'')
          if(!NAME_RE.test(target)) return error('Неверный ник',400)
          if(!(await avatarAccess(env,target,request)).allowed || await nickBanned(env,target)) return json({photo:null})
          return json({photo:await env.SKINS.get('avatar:'+target.toLowerCase())})
        }
        if (path === '/api/plus/design') {
          const key='design:'+nick.toLowerCase()
          const staff=!!(await creatorRole(env,nick))?.staff
          const plus=!!await publicPlus(env,nick)
          if(body.design!==undefined) {
            if(await nickBanned(env,nick)) return error('Редактирование недоступно',403)
            if(!['all','friends','self'].includes(String(body.visibility)) || typeof body.visibility!=='string') return error('Проверьте видимость',400)
            let design
            try { design=cleanDesign(body.design as Record<string,unknown>,plus,staff) } catch { return error('Проверьте баннер и значок',400) }
            const inventory=await owned(env,nick)
            if(staff&&design.showcase.some(id=>!CATALOG.some(item=>item.id===id)||isDraft(id)||isRemoved(id)))return error('Предмет недоступен',400)
            if(!staff&&design.showcase.some(id=>!inventory.includes(id)))return error('Предмета нет в вашей коллекции',403)
            await avatarAccess(env,nick,request,body.visibility)
            await env.SKINS.put(key,JSON.stringify(design))
            return json({design,visibility:body.visibility})
          }
          const raw=await env.SKINS.get(key)
          return json({design:raw?cleanDesign(JSON.parse(raw),plus,staff):undefined,visibility:(await avatarAccess(env,nick,request)).visibility})
        }
        if (path === '/api/plus/avatar') {
          const key = 'avatar:' + nick.toLowerCase()
          if (body?.photo === null) {
            await env.SKINS.delete(key)
            return json({ok:true})
          }
          if (await nickBanned(env, nick)) return error('Загрузка недоступна',403)
          const photo = body?.photo
          if (typeof photo !== 'string' || photo.length > 699052 || !/^[A-Za-z0-9+/]+={0,2}$/.test(photo)) return error('Нужен WebP до 512 КБ',400)
          let raw: string
          try { raw = atob(photo) } catch { return error('Ошибка кодировки',400) }
          if (raw.startsWith('GIF')) {
            if(!validGif(raw))return error('GIF до 512 КБ, максимум 1024 × 1024 и 180 кадров. Попробуйте укоротить анимацию.',400)
            await env.SKINS.put(key,btoa(raw))
            return json({ok:true})
          }
          let view = new DataView(Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer)
          if (raw.length > 512*1024) return error('WebP больше 512 КБ',400)
          // Chromium adds an ICC profile. Keep only the opaque VP8 frame.
          if (raw.length >= 38 && raw.startsWith('RIFF') && view.getUint32(4,true)===raw.length-8 &&
              raw.slice(8,16)==='WEBPVP8X' && view.getUint32(16,true)===10 &&
              view.getUint8(20)===0x20 && raw.slice(30,34)==='ICCP') {
            const length = view.getUint32(34,true)
            const frame = raw.slice(38 + length + length%2)
            const size = frame.length + 4
            raw = 'RIFF' + String.fromCharCode(size&255,(size>>8)&255,(size>>16)&255,0) + 'WEBP' + frame
            view = new DataView(Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer)
          }
          // Only a single opaque WebP key frame, no metadata or animation.
          if (raw.length < 30 || raw.length > 512*1024 || raw.slice(0,4)!=='RIFF' || view.getUint32(4,true)!==raw.length-8 ||
              raw.slice(8,16)!=='WEBPVP8 ' || view.getUint32(16,true)+(view.getUint32(16,true)%2)!==raw.length-20 ||
              (view.getUint8(20)&1) || view.getUint32(22,false)%16777216!==0x9d012a ||
              ![256,1024].includes(view.getUint16(26,true)) || view.getUint16(28,true)!==view.getUint16(26,true)) return error('Нужна аватарка WebP 256×256 или 1024×1024',400)
          await env.SKINS.put(key,btoa(raw))
          return json({ok:true})
        }
        if (path === '/api/plus/me') return json(await plusView(env, nick))
        if (path === '/api/plus/cape') return json(await setCapeMode(env, nick, body.mode))
        if (path === '/api/plus/profile') return json(await setProfile(env, nick, body.bg, body.caption))
        if (path === '/api/plus/vote') return json(await votePlus(env, nick, body.item))
        if (path === '/api/plus/claim') {
          const r = await claimTrial(env, nick, body.device)
          await hubOf(env).fetch(new Request('https://hub/internal/admin/notify', { method: 'POST', body: JSON.stringify({ nick: r.from, kind: 'gift', text: `${nick} принял(а) ваш пробник Plus — спасибо, что зовёте друзей ⭐` }) })).catch(() => {})
          return json(await plusView(env, nick))
        }
        if (path === '/api/plus/trial') {
          const raw = typeof body.to === 'string' ? body.to.trim() : ''
          if (!NAME_RE.test(raw)) return error('Ник друга — от 3 до 16 латинских букв, цифр или _', 400)
          const to = await cosmeticsNick(env, raw)
          if ((await nickAccess(new Request(url), env, to)) === 'free') return error(`Игрока ${raw} нет в Hytpotchi — проверьте ник`, 404)
          if (await nickBanned(env, to)) return error(`Аккаунт ${raw} заблокирован`, 403)
          await giveTrial(env, nick, to)
          await hubOf(env).fetch(new Request('https://hub/internal/admin/notify', { method: 'POST', body: JSON.stringify({ nick: to, kind: 'gift', text: `${nick} дарит вам пробник Hytpotchi Plus на 3 дня ⭐ Принять — «Косметика» → «Plus»`, from: nick }) })).catch(() => {})
          return json(await plusView(env, nick))
        }
      } catch (e) {
        if (e instanceof PlusError) return error(e.message, e.status)
        throw e
      }
      return error('not found', 404)
    }
    if (path.startsWith('/api/badges/') && request.method === 'POST') {
      const nick = await tokenNick(request, env)
      if (!nick) return error('Войдите в аккаунт Hytpotchi', 401)
      const body = (await request.json().catch(() => ({}))) as { id?: unknown; nicks?: unknown }
      try {
        if (path === '/api/badges/me') return json({ ...(await badgesOf(env, nick)) })
        if (path === '/api/badges/main') return json({ ...(await setMain(env, nick, body.id)) })
        if (path === '/api/badges/of') {
          const nicks = Array.isArray(body.nicks) ? body.nicks.filter((n): n is string => typeof n === 'string' && NAME_RE.test(n)).slice(0, MAX_BATCH) : []
          return json({ players: await mainBadges(env, nicks), plus: await plusOf(env, nicks) })
        }
      } catch (e) {
        if (e instanceof BadgeError) return error(e.message, e.status)
        throw e
      }
      return error('not found', 404)
    }
    const achMatch = /^\/api\/achievements\/([^/]+)$/.exec(path)
    if (achMatch && request.method === 'GET') {
      if (!NAME_RE.test(achMatch[1])) return error('bad name', 400)
      const r = await achievements(env, await cosmeticsNick(env, achMatch[1]))
      return r ? json(r, 200, 'public, max-age=60') : error('Такого игрока нет в Hytpotchi', 404)
    }

    // Мои покупки (кабинет на сайте и «Косметика» в лаунчере): что, когда, за сколько, статус — новые первыми.
    // Подарки: to — кому я подарил, from — кто подарил мне (gift — кому достался предмет)
    if (path === '/api/shop/mine' && request.method === 'GET') {
      const nick = await tokenNick(request, env)
      if (!nick) return error('Войдите в аккаунт Hytpotchi', 401)
      const payments = []
      for (const id of (await paymentsOf(env, nick)).slice(0, 50)) {
        const p = await paymentRecord(env, id)
        if (!p) continue
        const row: Record<string, unknown> = { id, coins: p.coins, item: p.item, items: p.items ?? [p.item], sum: p.sum, status: p.status, created: p.created }
        if (p.to) {
          if (p.nick === nick.toLowerCase()) Object.assign(row, { to: p.toName ?? p.to, gift: p.gift ?? null })
          else row.from = p.fromName ?? p.nick
        }
        payments.push(row)
      }
      return json({ nick, payments })
    }

    // Новые подарки — лаунчер показывает «X подарил вам …» и отмечает, что показал
    if (path === '/api/shop/gifts' && (request.method === 'GET' || request.method === 'POST')) {
      const nick = await tokenNick(request, env)
      if (!nick) return error('Войдите в аккаунт Hytpotchi', 401)
      if (request.method === 'POST') {
        await clearNewGifts(env, nick)
        return json({ ok: true })
      }
      return json({ gifts: await newGifts(env, nick) })
    }

    const cosMatch = /^\/api\/cosmetics\/([^/]+)$/.exec(path)
    if (cosMatch) {
      const name = cosMatch[1]
      if (!NAME_RE.test(name)) return error('bad name', 400)
      const key = `cos:${name.toLowerCase()}`
      if (request.method === 'GET') {
        // Мод спрашивает того же игрока снова и снова — повтор за полминуты из памяти (modcache.ts)
        const memo = isModRequest(request) ? name.toLowerCase() : null
        const hit = memo ? modCosmetics.get(memo) : undefined
        if (hit) return json(hit, 200, 'public, max-age=30')
        // Ник лицензии, привязанной к аккаунту Hytpotchi с другим ником, — показываем косметику этого аккаунта
        const real = await cosmeticsNick(env, name)
        // Заблокированный: косметику не показываем (купленное остаётся — вернётся после разблокировки)
        let body: { items: string[]; owned: string[]; animatedCape?: string } = { items: [], owned: [] }
        if (!(await nickBanned(env, real))) {
          const raw = await env.SKINS.get(`cos:${real.toLowerCase()}`)
          const own = await owned(env, real)
          body = { items: cleanSelection(raw ? JSON.parse(raw) : [], own, real), owned: own }
          // Анимированный плащ Plus — только моду (отдельного запроса нет: мод и так спрашивает здесь раз в минуту)
          if (memo) {
            const cape = await animatedCapeFor(env, real)
            if (cape) body.animatedCape = cape
          }
        }
        if (memo) modCosmetics.set(memo, body)
        return json(body, 200, 'public, max-age=30')
      }
      if (request.method === 'PUT') {
        if ((await nickAccess(request, env, name)) !== 'owner') {
          return error('Косметику может менять только владелец ника — войдите в аккаунт Hytpotchi', 403)
        }
        const body = (await request.json().catch(() => ({}))) as { items?: unknown }
        const own = await owned(env, name)
        // Надетый черновик (его нет в каталоге лаунчера) не снимаем, пока автор сам не снимет
        const prev = JSON.parse((await env.SKINS.get(key)) ?? '[]') as unknown[]
        const sent = Array.isArray(body.items) ? body.items : []
        const keep = prev.filter((id) => typeof id === 'string' && isDraft(id) && !sent.includes(id))
        const items = cleanSelection([...keep, ...sent], own, name)
        await env.SKINS.put(key, JSON.stringify(items))
        modCosmetics.forget(name.toLowerCase())
        return json({ items, owned: own })
      }
    }

    // Админка: выдать / забрать косметику у любого игрока.
    //   POST /api/admin/cosmetics {}                                   → {admin: true}  (проверка доступа)
    //   POST /api/admin/cosmetics {nick, grant?: [id], revoke?: [id]}  → {nick, owned}
    if (path === '/api/admin/cosmetics' && request.method === 'POST') {
      const role = await adminRole(request, env)
      if (!role?.staff) return error('Нет доступа', 403)
      const body = (await request.json().catch(() => ({}))) as { nick?: unknown; grant?: unknown; revoke?: unknown }
      if (body.nick === undefined) return json({ admin: true })
      const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      const grant = ids(body.grant)
      const revoke = ids(body.revoke)
      const run = async () => {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return error('Ник: 3–16 символов, латиница, цифры и _', 400)
        const unknown = [...grant, ...revoke].filter((id) => isDraft(id) || !CATALOG.some((c) => c.id === id))
        if (unknown.length) return error(`Нет такого предмета: ${unknown.join(', ')}`, 400)
        const exclusive = await exclusiveIds(env)
        if (grant.some((id) => exclusive.has(id))) return error('Это эксклюзивный личный заказ — выдать его можно только выдачей заказа', 400)
        // Сотрудникам выдаёт и забирает только владелец (ROADMAP 32)
        if ((grant.length || revoke.length) && !role.owner && (await isTeamNick(env, nick))) return error('Сотруднику предметы выдаёт только владелец', 403)
        let list = await owned(env, nick)
        if (grant.length || revoke.length) {
          list = [...new Set([...list, ...grant])].filter((id) => !revoke.includes(id))
          await setOwned(env, nick, list)
        }
        return json({ nick, owned: list })
      }
      // Выдача и изъятие — в журнал админов; просто посмотреть купленное — нет
      if (!grant.length && !revoke.length) return run()
      return journaled(env, role, 'cosmetics', body as Record<string, unknown>, request.headers.has('x-hyt-team') ? 'telegram' : 'launcher', run)
    }

    // Магазин косметики (см. shop.ts)
    if(path==='/api/shop/wallet'&&request.method==='POST'&&env.FRIENDS){
      const who=await hubOf(env).fetch(new Request('https://hub/internal/whoami',{method:'POST',headers:{authorization:request.headers.get('authorization')??''}}))
      if(!who.ok)return error('Войдите в аккаунт Hytpotchi',401)
      const {user:{id:uid,nick}}=await who.json() as {user:{id:string;nick:string}}
      if(!uid||!nick)return error('Аккаунт недоступен',403)
      const b=await request.json().catch(()=>null) as Record<string,unknown>|null
      if(!b)return error('Проверьте запрос',400)
      try{
        const read=async()=>wallet(env,{action:'read',uid})
        if(b.action==='balance'){
          const a=await read()
          if(a.pending){
            const status=await settle(env,a.pending)
            if(status==='succeeded')await wallet(env,{action:'finish',uid,id:a.pending})
            return json(await read())
          }
          return json(a)
        }
        const {item,attempt,confirm}=b
        if(typeof item!=='string'||typeof attempt!=='string'||!/^([a-f0-9-]{36})$/.test(attempt)||typeof confirm!=='number')return error('Проверьте параметры покупки',400)
        const topup=b.action==='topup'
        if(!topup&&b.action!=='buy'&&b.action!=='quote')return error('Неизвестная операция',400)
        if(b.nick&&String(b.nick).toLowerCase()!==nick.toLowerCase())return error('Проверьте аккаунт',403)
        if(!topup){
          const prior=await wallet(env,{uid,action:'lookup',attempt})
          if(prior.order)return json({...prior,paymentId:prior.order})
        }
        let to:string|undefined
        if(b.to){
          if(topup||typeof b.to!=='string'||!NAME_RE.test(b.to))return error('Проверьте получателя',400)
          to=await cosmeticsNick(env,b.to)
          if((await nickAccess(new Request(url),env,to))==='free'||await nickBanned(env,to))return error('Получатель недоступен',404)
        }
        const order=await createPayment(env,nick,item,url.origin,await currentSales(env),to,publicBase(request,env),{uid,attempt,confirm,topup,quote:b.action==='quote'})
        return json({...await read(),...order})
      }catch(e){
        if(e instanceof ShopError)return error(e.message,e.status)
        throw e
      }
    }
    // Keep existing launcher/site checkout compatible while the new HC client rolls out.
    if (path === '/api/shop/buy' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { nick?: unknown; item?: unknown; to?: unknown }
      const nick = typeof body.nick === 'string' ? body.nick : ''
      const item = typeof body.item === 'string' ? body.item : ''
      if (!NAME_RE.test(nick)) return error('bad name', 400)
      if ((await nickAccess(request, env, nick)) !== 'owner') {
        return error('Покупать может только владелец ника — войдите в аккаунт Hytpotchi', 403)
      }
      // Подарок (ROADMAP 15): любому зарегистрированному нику, кроме заблокированных
      let to: string | undefined
      if (body.to !== undefined && body.to !== null && body.to !== '') {
        const raw = typeof body.to === 'string' ? body.to.trim() : ''
        if (!NAME_RE.test(raw)) return error('Ник получателя — от 3 до 16 латинских букв, цифр или _', 400)
        // Ник лицензии, привязанной к аккаунту с другим ником, — дарим этому аккаунту
        to = await cosmeticsNick(env, raw)
        if ((await nickAccess(new Request(url), env, to)) === 'free') return error(`Игрока ${raw} нет в Hytpotchi — проверьте ник`, 404)
        if (await nickBanned(env, to)) return error(`Аккаунт ${raw} заблокирован — подарить нельзя`, 403)
      }
      try {
        return json(await createPayment(env, nick, item, url.origin, await currentSales(env), to, publicBase(request, env)))
      } catch (e) {
        if (e instanceof ShopError) return error(e.message, e.status)
        throw e
      }
    }
    // Покупка с сайта: без входа, по нику. Ник должен быть зарегистрирован в Hytpotchi —
    // иначе опечатка унесла бы предмет на ник, которого нет
    if (path === '/api/shop/order' && request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }))
    if (path === '/api/shop/order' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { nick?: unknown; item?: unknown; attempt?:unknown }
      const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
      const item = typeof body.item === 'string' ? body.item : ''
      if (!NAME_RE.test(nick)) return cors(error('Ник — от 3 до 16 латинских букв, цифр или _', 400))
      if ((await nickAccess(request, env, nick)) === 'free') {
        return cors(error('Такого игрока нет в Hytpotchi. Проверьте ник или зарегистрируйтесь на сайте (кнопка «Войти» → «Регистрация») или в лаунчере', 404))
      }
      try {
        const key=body.attempt
        const checkout=async(result?:{paymentId:string;url:string})=>{
          if(!env.FRIENDS)throw new ShopError('Сервис заказов недоступен',503)
          const res=await hubOf(env).fetch(new Request('https://hub/internal/admin/pay/checkout',{
            method:'POST',body:JSON.stringify({key,cart:JSON.stringify([nick.toLowerCase(),item]),result})
          }))
          if(!res.ok)throw new ShopError('Не удалось проверить заказ',503)
          return await res.json() as {first?:boolean;result?:{paymentId:string;url:string}}
        }
        if(key!==undefined){
          if(typeof key!=='string'||!/^[a-f0-9-]{36}$/.test(key))return cors(error('Неверный номер попытки',400))
          const saved=await checkout()
          if(saved.result)return cors(json(saved.result))
          if(!saved.first)return cors(error('Счёт уже запрошен. Проверьте заказ перед повторной оплатой.',409))
        }
        const result=await createPayment(env,nick,item,url.origin,await currentSales(env),undefined,publicBase(request,env))
        if(key!==undefined)await checkout(result)
        return cors(json(result))
      } catch (e) {
        if (e instanceof ShopError) return cors(error(e.message, e.status))
        throw e
      }
    }
    const payMatch = /^\/api\/shop\/payment\/([^/]+)$/.exec(path)
    if (payMatch && request.method === 'GET') {
      const record = await paymentRecord(env, payMatch[1])
      if (!record) return error('Платёж не найден', 404)
      if ((await nickAccess(request, env, record.nick)) !== 'owner') return error('Это не ваш платёж', 403)
      try {
        const status = await settle(env, payMatch[1], shopNotify(env))
        const fresh = await paymentRecord(env, payMatch[1])
        return json({ status, item: record.item, owned: await owned(env, record.nick), to: record.toName ?? record.to ?? null, gift: fresh?.gift ?? null })
      } catch (e) {
        if (e instanceof ShopError) return error(e.message, e.status)
        throw e
      }
    }
    if (path === '/api/shop/lava' && request.method === 'POST') return handleNotification(env, request, shopNotify(env))
    if (path === '/shop/return' && request.method === 'GET') return returnPage(url.searchParams.has('fail'))

    // Плащ — только владелец аккаунта с этим ником
    const capeMatch = /^\/api\/capes\/([^/]+)$/.exec(path)
    if (capeMatch) {
      const name = capeMatch[1]
      if (!NAME_RE.test(name)) return error('Ник: 3–16 символов, латиница, цифры и _', 400)
      if ((await nickAccess(request, env, name)) !== 'owner') {
        return error('Плащ может поставить только владелец ника — войдите в аккаунт Hytpotchi', 403)
      }
      const key = name.toLowerCase()
      if (request.method === 'PUT') {
        const bytes = new Uint8Array(await request.arrayBuffer())
        if (!validCape(bytes)) return error('Нужен PNG плаща: 64×32, 128×64, 256×128 или 512×256, до 256 КБ', 400)
        const hash = await sha256Hex(bytes)
        await env.SKINS.put(`tex:${hash}`, bytes)
        await env.SKINS.put(`cape:${key}`, hash)
        await rememberUuid(env, name)
        return json({ ok: true, hash })
      }
      if (request.method === 'DELETE') {
        await env.SKINS.delete(`cape:${key}`)
        return json({ ok: true })
      }
    }

    return error('not found', 404)
}
