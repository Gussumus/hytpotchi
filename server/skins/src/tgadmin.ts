/**
 * Админка в Telegram — мини-приложение бота Hytpotchi для владельца, админов и «Поддержки»
 * (модельеры работают из лаунчера). Те же действия, что во вкладке «Админ», и тот же журнал (источник
 * telegram).
 *
 *   POST /api/telegram/hook           ← вебхук бота (заголовок X-Telegram-Bot-Api-Secret-Token)
 *   GET  /tg/app                      → страница мини-приложения (tgapp.ts)
 *   POST /api/tg/session {initData}   → {session, nick, role, access}   вход: подпись Telegram + привязка
 *   POST /api/tg/admin/<действие>     [x-tg-session] → как /api/admin/<действие>, только разделы TG_OPS
 *
 * Привязка: в лаунчере «Админ» → «Telegram» — одноразовый код на 10 минут и ссылка t.me/<бот>?start=<код>;
 * бот получает /start <код> и запоминает: tg:<id Telegram> → ник, tgnick:<ник> → {id, name}.
 * Привязка владельца заодно становится чатом для оповещений (monitor.ts) — чат больше не ищется по
 * «последнему, кто написал боту».
 *
 * Безопасность: initData — только для входа (подпись HMAC по схеме Telegram, auth_date не старше суток),
 * дальше — свой сеанс на 12 часов (tgs:<случайный>); роль проверяется на каждом действии.
 * Включается кнопкой во «Сервер» (только владелец): setWebhook + кнопка меню бота.
 */
import {
  adminOp,
  AdminError,
  hubAdmin,
  journaled,
  mayRun,
  owners,
  roleOfNick,
  type AdminEnv,
  type Roles,
  type StaffRole,
} from './admin-routes.ts'
import { monitorState, saveMonitorState } from './admin-routes.ts'
import { ModelError } from './cosmetics-custom.ts'
import { ShopError } from './shop.ts'
import { telegram } from './monitor.ts'
import { appPage } from './tgapp.ts'
import { notifyServerAdmins, serverBot } from './partners.ts'
import type { ServerApp } from './servers.ts'

const API = 'https://api.telegram.org/bot'
/** Код привязки действует 10 минут */
export const LINK_TTL = 10 * 60_000
/** Сеанс мини-приложения — 12 часов */
export const SESSION_TTL = 12 * 3600_000
/** initData не старше суток */
export const INIT_MAX_AGE = 86_400

/** Действия, доступные из Telegram (остальное — только в лаунчере) */
export const TG_OPS = [
  'me',
  'support',
  'support/thread',
  'support/reply',
  'support/escalate',
  'support/close',
  'support/block',
  'support/archive',
  'support/archived',
  'crashes',
  'player',
  'models',
  'models/approve',
  'models/reject',
  // Новые разделы (2026-12-08): заявки серверов, одобрение событий и постов SMM, сводка денег
  'servers',
  'servers/approve',
  'servers/reject',
  'events',
  'events/publish',
  'events/reject',
  'smm/posts',
  'smm/publish',
  'smm/reject',
  'money',
]

const enc = new TextEncoder()
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('')

async function hmac(key: Uint8Array | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, enc.encode(data))
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Проверить initData мини-приложения по официальной схеме Telegram:
 * secret = HMAC_SHA256(ключ "WebAppData", токен бота); hash = hex(HMAC_SHA256(secret, строки "k=v" по алфавиту через \n)).
 * null — подпись не сошлась, данные старые или нет пользователя.
 */
export async function verifyInitData(token: string, initData: string, now = Date.now()): Promise<{ id: number; name: string } | null> {
  const params = new URLSearchParams(initData)
  const hash = params.get('hash') ?? ''
  params.delete('hash')
  const check = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
  const secret = await hmac(enc.encode('WebAppData'), token)
  if (!sameHex(hex(await hmac(secret, check)), hash.toLowerCase())) return null
  const authDate = Number(params.get('auth_date'))
  if (!Number.isFinite(authDate) || now / 1000 - authDate > INIT_MAX_AGE) return null
  try {
    const user = JSON.parse(params.get('user') ?? 'null') as { id?: number; username?: string; first_name?: string } | null
    if (!user || typeof user.id !== 'number') return null
    return { id: user.id, name: user.username ? `@${user.username}` : (user.first_name ?? String(user.id)) }
  } catch {
    return null
  }
}

/** Секрет вебхука: из токена бота, чтобы не заводить ещё один секрет */
export async function hookSecret(token: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(`hytpotchi-hook:${token}`))).slice(0, 48)
}

// ── Хранилище (хаб, ключи tg*) ──────────────────────────────────────────────

const tgGet = async <T>(env: AdminEnv, key: string) => (await hubAdmin<{ value: T | null }>(env, 'tg/get', { key })).value
const tgPut = (env: AdminEnv, key: string, value: unknown, ttl?: number) => hubAdmin(env, 'tg/put', { key, value, ttl: ttl ?? null })
const tgDel = (env: AdminEnv, key: string) => hubAdmin(env, 'tg/delete', { key })

export interface TgLink {
  id: number
  name: string
}

export const linkOf = (env: AdminEnv, nick: string) => tgGet<TgLink>(env, `tgnick:${nick.toLowerCase()}`)

/** Одноразовый код привязки для ника (из лаунчера) */
export async function linkCode(env: AdminEnv, nick: string): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  const code = Array.from(bytes, (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('')
  await tgPut(env, `tgcode:${code}`, nick, LINK_TTL)
  return code
}

/** Отвязать Telegram от ника */
export async function unlink(env: AdminEnv, nick: string): Promise<void> {
  const link = await linkOf(env, nick)
  if (link) {
    await tgDel(env, `tg:${link.id}`)
    await adminMenu(env, link.id, null)
  }
  await tgDel(env, `tgnick:${nick.toLowerCase()}`)
}

/** Привязать Telegram по коду (бот получил /start <код>). Возвращает ник или null */
export async function consumeCode(env: AdminEnv, code: string, user: TgLink): Promise<string | null> {
  if (!/^[a-z2-9]{9}$/.test(code)) return null
  const nick = await tgGet<string>(env, `tgcode:${code}`)
  if (!nick) return null
  await tgDel(env, `tgcode:${code}`)
  // Этот Telegram был привязан к другому нику — отвязываем там
  const prev = await tgGet<string>(env, `tg:${user.id}`)
  if (prev && prev.toLowerCase() !== nick.toLowerCase()) await tgDel(env, `tgnick:${prev.toLowerCase()}`)
  const old = await linkOf(env, nick)
  if (old && old.id !== user.id) await tgDel(env, `tg:${old.id}`)
  await tgPut(env, `tg:${user.id}`, nick)
  await tgPut(env, `tgnick:${nick.toLowerCase()}`, user)
  // Владелец — сюда же оповещения о сервере (вместо «последнего, кто написал боту»)
  if (owners(env).includes(nick.toLowerCase())) {
    const state = await monitorState(env)
    await saveMonitorState(env, { ...state, chat: user })
  }
  return nick
}

// ── Бот ─────────────────────────────────────────────────────────────────────

async function bot(env: AdminEnv, method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch(`${API}${env.TELEGRAM_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: Record<string, unknown>; description?: string }
  if (!data.ok) throw new AdminError(`Telegram: ${data.description ?? r.status}`, 502)
  return data.result ?? {}
}

/** Имя бота (для ссылки t.me/<бот>?start=<код>) */
export async function botName(env: AdminEnv): Promise<string> {
  return String((await bot(env, 'getMe', {})).username ?? '')
}

/** Кнопка «Открыть админку» под сообщением бота */
export const appButton = (origin: string) => ({ inline_keyboard: [[{ text: '🛠 Открыть админку', web_app: { url: `${origin}/tg/app` } }]] })

/** Кнопка меню в чате одного человека: «Админка» (origin) или обычное меню команд (null). Ошибки не мешают */
export async function adminMenu(env: AdminEnv, chatId: number, origin: string | null): Promise<void> {
  try {
    await bot(env, 'setChatMenuButton', {
      chat_id: chatId,
      menu_button: origin ? { type: 'web_app', text: 'Админка', web_app: { url: `${origin}/tg/app` } } : { type: 'commands' },
    })
  } catch (e) {
    console.error('Telegram: кнопка меню', e)
  }
}

/** Включить: вебхук на этот сервер и кнопка меню бота «Админка» (владелец, «Сервер») */
export async function setup(env: AdminEnv, origin: string): Promise<{ bot: string }> {
  if (!env.TELEGRAM_TOKEN) throw new AdminError('Telegram не подключён: нет секрета TELEGRAM_TOKEN', 400)
  await bot(env, 'setWebhook', {
    url: `${origin}/api/telegram/hook`,
    secret_token: await hookSecret(env.TELEGRAM_TOKEN),
    allowed_updates: ['message'],
    drop_pending_updates: true,
  })
  await menus(env, origin)
  return { bot: await botName(env) }
}

/** Общий каталог для игроков и персональная кнопка команды после привязки. */
async function menus(env: AdminEnv, origin: string) {
  await bot(env, 'setChatMenuButton', { menu_button: { type: 'web_app', text: 'Серверы', web_app: { url: origin + '/tg/app?player' } } })
  if (env.FRIENDS) {
    const roles = await hubAdmin<Roles>(env, 'roles')
    const nicks = new Set<string>(owners(env))
    for (const [k, v] of Object.entries(roles)) if (k !== 'meta' && Array.isArray(v)) for (const n of v) nicks.add(String(n).toLowerCase())
    for (const nick of nicks) {
      const link = await linkOf(env, nick)
      if (link) await adminMenu(env, link.id, origin)
    }
  }
  // Меню «/» в Telegram обновляется только этим вызовом (ROADMAP: «бот не обновился»)
  await bot(env, 'setMyCommands', {
    commands: [
      { command: 'app', description: 'Каталог серверов и мои заявки' },
      { command: 'server', description: 'Добавить свой сервер Minecraft в лаунчер' },
      { command: 'cancel', description: 'Отменить заявку' },
    ],
  })
}

export const MENU_VERSION_KEY = 'tg:menu-version'
const HOOK_PATH = '/api/telegram/hook'

/**
 * Меню команд Telegram само после выкладки сервера не обновляется (аудит С4: «бот не обновился»).
 * Крон раз в 10 минут сверяет версию воркера с той, для которой меню уже обновляли, — и обновляет один раз
 * на выкладку. Адрес админки берётся из вебхука бота (getWebhookInfo): бот не включён — ничего не делаем.
 * KV: одно чтение раз в 10 минут, одна запись на выкладку. true — обновили.
 */
export async function refreshBotAfterDeploy(env: AdminEnv, version: string | undefined): Promise<boolean> {
  if (!env.TELEGRAM_TOKEN || !version) return false
  if ((await env.SKINS.get(MENU_VERSION_KEY)) === version) return false
  const hook = String((await bot(env, 'getWebhookInfo', {})).url ?? '')
  if (!hook.endsWith(HOOK_PATH)) {
    // Бот не включён (или вебхук чужой) — не спрашивать Telegram каждые 10 минут до следующей выкладки
    await env.SKINS.put(MENU_VERSION_KEY, version)
    return false
  }
  await menus(env, hook.slice(0, -HOOK_PATH.length))
  await env.SKINS.put(MENU_VERSION_KEY, version)
  return true
}

/** Вебхук: /start <код> — привязка; остальное — подсказка */
export async function handleHook(env: AdminEnv, request: Request): Promise<Response> {
  const ok = () => new Response('ok')
  if (!env.TELEGRAM_TOKEN) return ok()
  if (request.headers.get('x-telegram-bot-api-secret-token') !== (await hookSecret(env.TELEGRAM_TOKEN))) {
    return new Response('forbidden', { status: 403 })
  }
  const update = (await request.json().catch(() => ({}))) as {
    message?: {
      text?: string
      caption?: string
      photo?: { file_id: string; width: number; height: number; file_size?: number }[]
      chat?: { id: number; type: string }
      from?: { id: number; username?: string; first_name?: string }
    }
  }
  const msg = update.message
  if (!msg?.chat || msg.chat.type !== 'private' || !msg.from) return ok()
  const user: TgLink = { id: msg.from.id, name: msg.from.username ? `@${msg.from.username}` : (msg.from.first_name ?? String(msg.from.id)) }
  const origin = new URL(request.url).origin
  const text = (msg.text ?? '').trim()
  try {
    // Заявка на партнёрский сервер (ROADMAP 16) — для всех, не только для команды
    if (text !== '/app' && text !== '/start' && await serverBot(env, { text: msg.text, caption: msg.caption, photo: msg.photo, chat: msg.chat }, user)) return ok()
    const start = /^\/start(?:\s+(\S+))?$/.exec(text)
    if (start?.[1]) {
      const nick = await consumeCode(env, start[1], user)
      if (nick) await adminMenu(env, msg.chat.id, origin)
      await telegram(
        env,
        msg.chat.id,
        nick
          ? `✅ Telegram привязан к аккаунту ${nick}. Админка — кнопка «Админка» внизу слева или ниже. Сюда же будут приходить новые обращения.`
          : '⚠️ Код не подошёл или устарел. Добавить свой сервер Minecraft в лаунчер — /server',
        nick ? appButton(origin) : undefined,
      )
      return ok()
    }
    const nick = await tgGet<string>(env, `tg:${user.id}`)
    await telegram(
      env,
      msg.chat.id,
      nick
        ? `Это служебный бот Hytpotchi. Вы вошли как ${nick}.\n\nДобавить свой сервер Minecraft в лаунчер — /server`
        : 'Откройте каталог Hytpotchi, предложите свой сервер и следите за проверкой в «Моих заявках». Для заявки с картинкой используйте /server.',
      { inline_keyboard: [
        [{ text: 'Серверы и мои заявки', web_app: { url: origin + '/tg/app?player' } }],
        ...(nick ? appButton(origin).inline_keyboard : []),
      ] },
    )
  } catch (e) {
    console.error('Telegram: вебхук', e)
  }
  return ok()
}

/**
 * Уведомление команде: чат оповещений владельца и все привязанные Telegram тех, кто отвечает игрокам
 * (владельцы, админы, «Поддержка»). Один чат — одно сообщение. Ошибки не мешают основному действию.
 */
export async function notifyTeam(env: AdminEnv, origin: string, text: string, who: 'support' | 'staff' = 'support'): Promise<void> {
  if (!env.TELEGRAM_TOKEN) return
  try {
    const chats = new Set<number>()
    const owner = (await monitorState(env)).chat
    if (owner) chats.add(owner.id)
    if (env.FRIENDS) {
      const roles = await hubAdmin<Roles>(env, 'roles')
      const nicks = new Set([...owners(env), ...roles.admins, ...(who === 'support' ? roles.support : [])])
      for (const nick of nicks) {
        const link = await linkOf(env, nick)
        if (link) chats.add(link.id)
      }
    }
    for (const chat of chats) await telegram(env, chat, text, appButton(origin))
  } catch (e) {
    console.error('Telegram: не отправлено', e)
  }
}

// ── Мини-приложение ─────────────────────────────────────────────────────────

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
}

/** Какие разделы мини-приложения видны роли */
export function tgAccess(role: StaffRole): string[] {
  const out: string[] = []
  if (mayRun(role, 'support', {})) out.push('support')
  if (mayRun(role, 'servers', {})) out.push('servers')
  // Одобряют события и посты SMM — владелец и админы
  if (role.staff) out.push('review', 'models')
  if (mayRun(role, 'money', {})) out.push('money')
  return out
}

/** Сеанс мини-приложения → роль (проверяется заново на каждом действии: могли снять роль) */
async function sessionRole(env: AdminEnv, request: Request): Promise<StaffRole | null> {
  const session = request.headers.get('x-tg-session') ?? ''
  if (!/^[0-9a-f]{48}$/.test(session)) return null
  const nick = await tgGet<string>(env, `tgs:${session}`)
  if (!nick) return null
  const role = await roleOfNick(env, nick)
  // Пускаем, если хоть один раздел мини-приложения роли положен (модельеры, SMM, блогеры — только в лаунчере)
  return role && tgAccess(role).length ? role : null
}

export async function teamRole(env: AdminEnv, request: Request) {
  const key = request.headers.get('x-hyt-team') ?? ''
  if (!/^[a-f0-9]{48}$/.test(key)) return null
  const login = await tgGet<{ nick: string; id: number }>(env, 'tgteam:' + key)
  if (!login || await tgGet(env, 'tg:' + login.id) !== login.nick || (await linkOf(env, login.nick))?.id !== login.id) return null
  return roleOfNick(env, login.nick)
}

/** Маршруты Telegram; null — путь не наш */
export async function handleTelegram(request: Request, env: AdminEnv, path: string): Promise<Response | null> {
  if (path === '/api/telegram/hook' && request.method === 'POST') return handleHook(env, request)
  if (path === '/tg/app' && request.method === 'GET') {
    const params = new URL(request.url).searchParams
    if (!params.has('player') && !params.has('quick')) {
      return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
        <title>Hytpotchi · Команда</title><link rel="stylesheet" href="/tg-team/team.css">
        <script src="https://telegram.org/js/telegram-web-app.js"></script>
        <body><div id="root">Загрузка кабинета…</div><script type="module" src="/tg-team/team.js"></script></body></html>`,
        { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    }
    return new Response(appPage(), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
  }
  if ((path === '/api/tg/player' || path === '/api/tg/player/apply') && request.method === 'POST') {
    if (!env.TELEGRAM_TOKEN || !env.FRIENDS) return json({ error: 'Сервис временно недоступен' }, 503)
    const body = await request.json().catch(() => null) as { initData?: unknown; data?: unknown } | null
    const tg = await verifyInitData(env.TELEGRAM_TOKEN, typeof body?.initData === 'string' ? body.initData : '')
    if (!tg) return json({ error: 'Откройте приложение заново через бота' }, 401)
    try {
      if (path.endsWith('/apply')) {
        const { app } = await hubAdmin<{ app: ServerApp }>(env, 'servers/apply-new', { tg, data: body?.data })
        await notifyServerAdmins(env, `🖥️ Заявка на сервер «${app.data.name}» (${app.data.address}) от ${tg.name}. Откройте раздел «Серверы» в админке.`)
        return json({ ok: true })
      }
      const { apps } = await hubAdmin<{ apps: unknown[] }>(env, 'servers/tg-mine', { telegramId: tg.id })
      const { servers } = await hubAdmin<{ servers: unknown[] }>(env, 'servers/visible')
      return json({ name: tg.name, apps, servers })
    } catch (e) {
      if (e instanceof AdminError) return json({ error: e.message }, e.status)
      throw e
    }
  }
  if ((path === '/api/tg/session' || path === '/api/tg/team') && request.method === 'POST') {
    if (!env.TELEGRAM_TOKEN || !env.FRIENDS) return json({ error: 'Админка в Telegram не подключена' }, 503)
    const body = (await request.json().catch(() => ({}))) as { initData?: unknown }
    const user = await verifyInitData(env.TELEGRAM_TOKEN, typeof body.initData === 'string' ? body.initData : '')
    if (!user) return json({ error: 'Откройте админку из бота Hytpotchi заново' }, 401)
    const nick = await tgGet<string>(env, `tg:${user.id}`)
    if (!nick) return json({ error: 'Этот Telegram не привязан. В лаунчере: «Админ» → «Telegram» → «Привязать».' }, 403)
    const role = await roleOfNick(env, nick)
    if (path === '/api/tg/team' && role && (await linkOf(env, nick))?.id === user.id) {
      const session = hex(crypto.getRandomValues(new Uint8Array(24)).buffer)
      await tgPut(env, 'tgteam:' + session, { nick, id: user.id }, SESSION_TTL)
      return json({ session, nick })
    }
    if (!role || !tgAccess(role).length) return json({ error: 'Для вашей роли в Telegram-админке разделов нет — всё в лаунчере.' }, 403)
    const session = hex(crypto.getRandomValues(new Uint8Array(24)).buffer)
    await tgPut(env, `tgs:${session}`, role.nick, SESSION_TTL)
    return json({ session, nick: role.nick, role: role.role, access: tgAccess(role) })
  }
  const m = /^\/api\/tg\/admin\/(.+)$/.exec(path)
  if (!m || request.method !== 'POST') return null
  try {
    const role = await sessionRole(env, request)
    if (!role) return json({ error: 'Сеанс закончился — откройте админку из бота заново' }, 401)
    const op = m[1]
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    if (op === 'me') return json({ nick: role.nick, role: role.role, access: tgAccess(role) })
    if (!TG_OPS.includes(op) || !mayRun(role, op, body)) return json({ error: 'Это действие в Telegram недоступно' }, 403)
    return await journaled(env, role, op, body, 'telegram', () => adminOp(request, env, role, op, body))
  } catch (e) {
    if (e instanceof AdminError || e instanceof ShopError || e instanceof ModelError) return json({ error: e.message }, e.status)
    throw e
  }
}
