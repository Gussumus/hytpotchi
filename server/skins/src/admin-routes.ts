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
 * Только админам (POST /api/admin/<действие>, токен аккаунта Hytpotchi):
 *   me                                 → {admin, owner, nick, unread}   unread — непрочитанные в поддержке
 *   support                            → {threads}                переписки игроков
 *   support/thread {userId}            → {thread}                 (отмечается прочитанной)
 *   support/reply {userId, text}       → {thread}
 *   admins {add?, remove?}             → {owners, admins}         менять — только владельцам (ADMIN_NICKS)
 *   stats                              → {players, day, week, month, chart}
 *   crashes {id?, limit?}              → {crashes} | {crash}
 *   player {nick}                      → карточка игрока: аккаунт, купленное, счета
 *   payment/recheck {id}               → {status}                 перепроверить счёт у LAVA
 *   announce {text}                    → {announcement}           пустой text — убрать
 *   sales                              → {holidays, custom}
 *   sales/save {sale}                  → {holidays, custom}       создать или изменить свою акцию
 *   sales/delete {id}                  → {holidays, custom}
 *   sales/holiday {id, enabled}        → {holidays, custom}       включить / отключить праздник
 *   cosmetics …                        — см. index.ts (выдача и изъятие предметов)
 *   models, models/save, models/delete — 3D-модели косметики из лаунчера (см. cosmetics-custom.ts)
 *
 * Владельцы — ники из секрета ADMIN_NICKS, их нельзя убрать из лаунчера. Остальных админов
 * добавляют владельцы; список хранится в хабе.
 */
import { summarize, type DayStats, type JoinPath } from './admin.ts'
import { deleteModel, listModels, ModelError, saveModel } from './cosmetics-custom.ts'
import { activeSales, cleanCustomSale, EMPTY_SALES, salesOverview, type SalesConfig } from './sales.ts'
import { owned, paymentRecord, paymentsOf, settle, ShopError, type ShopEnv } from './shop.ts'

interface DONamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(req: Request): Promise<Response> }
}

export interface AdminEnv extends ShopEnv {
  FRIENDS?: DONamespace
  ADMIN_NICKS?: string
}

const NAME_RE = /^[A-Za-z0-9_]{3,16}$/

class AdminError extends Error {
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
    } catch (e) {
      console.error('Акции: настройки недоступны', e)
    }
  }
  return activeSales(config)
}

/** Данные игрока в KV, привязанные к нику: скин, плащ, право на ник, косметика, покупки */
const NICK_KEYS = ['profile', 'claim', 'cape', 'cos', 'own', 'pays'] as const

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
    await env.SKINS.put(`alias:${a.toLowerCase()}`, nick)
  }
}

/** Ник, под которым хранится косметика игрока с ником `name` (свой или через закреплённый ник лицензии) */
export async function cosmeticsNick(env: AdminEnv, name: string): Promise<string> {
  return (await env.SKINS.get(`alias:${name.toLowerCase()}`)) ?? name
}

const owners = (env: AdminEnv) =>
  (env.ADMIN_NICKS ?? '')
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean)

/** Роль владельца токена: owner — из ADMIN_NICKS, admin — добавлен в лаунчере */
export async function adminRole(request: Request, env: AdminEnv): Promise<{ nick: string; owner: boolean } | null> {
  if (!env.FRIENDS) return null
  const who = await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
    new Request('https://hub/internal/whoami', {
      method: 'POST',
      headers: { authorization: request.headers.get('authorization') ?? '' },
    }),
  )
  if (!who.ok) return null
  const { user } = (await who.json()) as { user: { nick: string } }
  const nick = user.nick.toLowerCase()
  if (owners(env).includes(nick)) return { nick: user.nick, owner: true }
  const { admins } = await hubAdmin<{ admins: string[] }>(env, 'admins')
  return admins.includes(nick) ? { nick: user.nick, owner: false } : null
}

/** Ответ на запросы админки и служебные запросы лаунчера; null — путь не наш */
export async function handleAdmin(request: Request, env: AdminEnv, path: string): Promise<Response | null> {
  try {
    if (path === '/api/announcement' && request.method === 'GET') {
      const a = env.FRIENDS ? (await hubAdmin<{ announcement: { text: string; at: number } | null }>(env, 'announce')).announcement : null
      return json({ announcement: a ? { text: a.text, at: a.at } : null }, 200, 'public, max-age=60')
    }
    if (path === '/api/crash' && request.method === 'POST') {
      const text = await request.text()
      if (text.length > 128 * 1024) return json({ error: 'Слишком большой отчёт' }, 413)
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
      const { admins } = await hubAdmin<{ admins: string[] }>(env, 'admins')
      return json(
        await hubAdmin(env, 'support/status', { admins: [...new Set([...owners(env), ...admins])], mcToken: body.mcToken }, request),
      )
    }
    if (path === '/api/support/send' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
      return json(await hubAdmin(env, 'support/send', { text: body.text, crashId: body.crashId, mcToken: body.mcToken }, request))
    }

    if (!path.startsWith('/api/admin/') || path === '/api/admin/cosmetics' || request.method !== 'POST') return null
    const role = await adminRole(request, env)
    if (!role) return json({ error: 'Нет доступа' }, 403)
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const op = path.slice('/api/admin/'.length)

    switch (op) {
      case 'me': {
        const { threads } = await hubAdmin<{ threads: { unreadAdmin: number }[] }>(env, 'support/threads')
        return json({ admin: true, owner: role.owner, nick: role.nick, unread: threads.reduce((n, t) => n + (t.unreadAdmin ? 1 : 0), 0) })
      }

      case 'support':
        return json(await hubAdmin(env, 'support/threads'))
      case 'support/thread':
        return json(await hubAdmin(env, 'support/thread', { userId: body.userId }))
      case 'support/reply':
        return json(await hubAdmin(env, 'support/reply', { userId: body.userId, text: body.text, by: role.nick }))

      case 'admins': {
        let { admins } = await hubAdmin<{ admins: string[] }>(env, 'admins')
        const add = typeof body.add === 'string' ? body.add.trim() : ''
        const remove = typeof body.remove === 'string' ? body.remove.trim().toLowerCase() : ''
        if (add || remove) {
          if (!role.owner) return json({ error: 'Добавлять и убирать админов могут только владельцы' }, 403)
          if (add) {
            if (!NAME_RE.test(add)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
            const info = await hubAdmin<{ registered: boolean }>(env, 'player', { nick: add })
            if (!info.registered) return json({ error: 'Такого игрока нет в Hytpotchi' }, 404)
            admins = [...admins, add.toLowerCase()]
          }
          if (remove) admins = admins.filter((n) => n !== remove)
          admins = (await hubAdmin<{ admins: string[] }>(env, 'admins/set', { admins })).admins
        }
        return json({ owners: owners(env), admins })
      }

      case 'stats': {
        const r = await hubAdmin<{ players: unknown; days: { day: string; stats: DayStats }[] }>(env, 'stats')
        return json({ players: r.players, ...summarize(r.days) })
      }

      case 'crashes': {
        if (typeof body.id === 'string') return json(await hubAdmin(env, 'crash/get', { id: body.id }))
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
        return json({ ...info, owned: await owned(env, nick), payments })
      }

      // Ник лицензии занят аккаунтом Hytpotchi. Аккаунт его → привязать лицензию; чужой → переименовать.
      case 'player/link-microsoft': {
        const nick = typeof body.nick === 'string' ? body.nick.trim() : ''
        if (!NAME_RE.test(nick)) return json({ error: 'Ник: 3–16 символов, латиница, цифры и _' }, 400)
        const info = await hubAdmin<{ nick?: string; aliases?: string[] }>(env, 'player/link-microsoft', { nick })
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
        // Закреплённые ники лицензии теперь ведут на новый ник
        const info = await hubAdmin<{ aliases?: string[] }>(env, 'player', { nick: r.to })
        await saveAliases(env, r.to, info.aliases)
        return json(r)
      }

      case 'payment/recheck': {
        const id = typeof body.id === 'string' ? body.id : ''
        if (!(await paymentRecord(env, id))) return json({ error: 'Счёт не найден' }, 404)
        return json({ status: await settle(env, id) })
      }

      case 'announce': {
        const r = await hubAdmin<{ announcement: unknown }>(env, 'announce/set', { text: String(body.text ?? ''), by: role.nick })
        return json(r)
      }

      case 'sales':
      case 'sales/save':
      case 'sales/delete':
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
        } else if (op === 'sales/holiday') {
          const id = String(body.id ?? '')
          const disabled = config.disabled.filter((x) => x !== id)
          config = { ...config, disabled: body.enabled === false ? [...disabled, id] : disabled }
        }
        if (op !== 'sales') config = (await hubAdmin<{ config: SalesConfig }>(env, 'sales/set', { config })).config
        return json(salesOverview(config))
      }

      // 3D-модели косметики, загруженные из лаунчера (cosmetics-custom.ts)
      case 'models':
        return json(await listModels(env))
      case 'models/save':
        return json(await saveModel(env, body, role.nick))
      case 'models/delete':
        return json(await deleteModel(env, body.id))

      default:
        return json({ error: 'Нет такого действия' }, 404)
    }
  } catch (e) {
    if (e instanceof AdminError || e instanceof ShopError || e instanceof ModelError) return json({ error: e.message }, e.status)
    throw e
  }
}
