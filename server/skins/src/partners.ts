/**
 * Партнёрские серверы на стороне воркера (ROADMAP 16, 34, 38): заявка через Telegram-бота,
 * картинки, список для лаунчера, проверка серверов по крону и «Состояние Hytpotchi».
 * Данные и правила — servers.ts (в хабе).
 *
 * Лаунчер без VPN ходит сюда только через релей, а релей пропускает лишь пути вида
 * /cosmetics/<папка>/<файл>.json. Поэтому список — /cosmetics/servers/list.json,
 * картинка — /cosmetics/srvimg/<id>.json (base64 внутри JSON).
 */
import { hubAdmin, monitorState, notifyOwner, type AdminEnv } from './admin-routes.ts'
import { telegram } from './monitor.ts'
import { linkOf } from './tgadmin.ts'
import { shopEnabled } from './shop.ts'
import { autoShare } from './smm-auto.ts'
import {
  cleanAddress,
  cleanDescription,
  cleanDiscord,
  cleanLoader,
  cleanName,
  cleanVersion,
  pingMinecraft,
  ServerError,
  type Connect,
  type PartnerServer,
  type PingResult,
  type ServerApp,
  type StatusEvent,
} from './servers.ts'

export interface PartnersEnv extends AdminEnv {
  CURSEFORGE_API_KEY?: string
}

/** Самая большая картинка сервера */
export const MAX_IMAGE_BYTES = 300 * 1024

function json(body: unknown, status = 200, cache = 'no-store'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache } })
}

const toB64 = (bytes: Uint8Array) => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Картинка — JPEG, PNG или WebP по первым байтам */
export function imageType(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp'
  return null
}

export async function putImage(env: AdminEnv, id: string, bytes: Uint8Array) {
  if (bytes.length > MAX_IMAGE_BYTES) throw new ServerError(`Картинка больше ${MAX_IMAGE_BYTES / 1024} КБ — уменьшите её`)
  const type = imageType(bytes)
  if (!type) throw new ServerError('Картинка: JPEG, PNG или WebP')
  await env.SKINS.put(`srvimg:${id}`, JSON.stringify({ type, data: toB64(bytes) }))
}

/** Скачать фото из Telegram (file_id) — при одобрении заявки */
async function telegramPhoto(env: AdminEnv, fileId: string): Promise<Uint8Array | null> {
  if (!env.TELEGRAM_TOKEN) return null
  try {
    const r = (await (await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`)).json()) as { ok: boolean; result?: { file_path?: string } }
    if (!r.ok || !r.result?.file_path) return null
    const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${r.result.file_path}`)
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null
  } catch (e) {
    console.error('Картинка сервера из Telegram', e)
    return null
  }
}

// ── Кому сообщать ──────────────────────────────────────────────────────────

/** Админам серверов — в колокольчик и в их Telegram; владельцу — в Telegram */
export async function notifyServerAdmins(env: AdminEnv, text: string) {
  try {
    const roles = await hubAdmin<{ serveradmins?: string[] }>(env, 'roles')
    for (const nick of roles.serveradmins ?? []) {
      await hubAdmin(env, 'notify', { nick, kind: 'support', text }).catch(() => {})
      const link = await linkOf(env, nick)
      if (link) await telegram(env, link.id, text)
    }
  } catch (e) {
    console.error('Серверы: уведомление админам', e)
  }
  await notifyOwner(env, text)
}

/** Автору заявки — в Telegram, если она пришла оттуда; партнёру — в колокольчик */
export async function notifyApplicant(env: AdminEnv, app: ServerApp, text: string) {
  if (app.from.tg) await telegram(env, app.from.tg.id, text)
  if (app.from.nick) await hubAdmin(env, 'notify', { nick: app.from.nick, kind: 'support', text }).catch(() => {})
}

/** Одобрить заявку: картинку из Telegram скачать и сохранить, автору — ответ */
export async function approveApp(env: AdminEnv, id: string, by: string, patch: Record<string, unknown>) {
  const { app } = await hubAdmin<{ app: ServerApp }>(env, 'servers/app', { id })
  const photo = app.status === 'open' && app.photo ? await telegramPhoto(env, app.photo) : null
  let image = false
  if (photo) {
    try {
      await putImage(env, app.id, photo)
      image = true
    } catch (e) {
      console.error('Картинка сервера', e)
    }
  }
  const r = await hubAdmin<{ app: ServerApp; server: PartnerServer }>(env, 'servers/approve', { id, by, patch, image })
  await notifyApplicant(
    env,
    r.app,
    r.app.kind === 'new'
      ? `✅ Сервер «${r.server.name}» добавлен в лаунчер Hytpotchi: «Главная» → «Серверы».`
      : `✅ Адрес сервера «${r.server.name}» сменён на ${r.server.address}.`,
  )
  return r
}

export async function rejectApp(env: AdminEnv, id: string, by: string, note: unknown) {
  const { app } = await hubAdmin<{ app: ServerApp }>(env, 'servers/reject', { id, by, note })
  const name = app.data.name ?? 'вашего сервера'
  await notifyApplicant(env, app, app.kind === 'new' ? `❌ Заявка на «${name}» отклонена: ${app.note}` : `❌ Смена адреса отклонена: ${app.note}`)
  return app
}

// ── Заявка через Telegram-бота ─────────────────────────────────────────────

type Step = 'name' | 'address' | 'version' | 'loader' | 'description' | 'photo' | 'discord' | 'confirm'
interface Draft {
  step: Step
  data: Record<string, string>
  photo?: string
}
const STEPS: { step: Step; ask: string; clean?: (v: string) => string }[] = [
  { step: 'name', ask: '1/7. Как называется сервер? (3–40 символов)', clean: cleanName },
  { step: 'address', ask: '2/7. Адрес для входа — например, play.example.ru или play.example.ru:25565', clean: cleanAddress },
  { step: 'version', ask: '3/7. Версия Minecraft — например, 1.20.1', clean: cleanVersion },
  { step: 'loader', ask: '4/7. Загрузчик: vanilla, fabric, forge, neoforge или quilt', clean: cleanLoader },
  { step: 'description', ask: '5/7. Коротко о сервере: режим, особенности (10–300 символов)', clean: cleanDescription },
  { step: 'photo', ask: '6/7. Пришлите картинку сервера (лучше 16:9) фотографией — или «-», если без картинки' },
  { step: 'discord', ask: '7/7. Ссылка на Discord сервера — или «-»', clean: cleanDiscord },
]
const DRAFT_TTL = 86_400
const LOADER_NAMES: Record<string, string> = { vanilla: 'без модов', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' }

export interface TgMessage {
  text?: string
  caption?: string
  photo?: { file_id: string; width: number; height: number; file_size?: number }[]
  chat: { id: number }
}

function summary(d: Draft) {
  return [
    `Название: ${d.data.name}`,
    `Адрес: ${d.data.address}`,
    `Minecraft ${d.data.version} · ${LOADER_NAMES[d.data.loader] ?? d.data.loader}`,
    `Описание: ${d.data.description}`,
    `Картинка: ${d.photo ? 'есть' : 'нет'}`,
    `Discord: ${d.data.discord || 'нет'}`,
  ].join('\n')
}

/**
 * Мастер заявки. /server (или /start server — по кнопке из лаунчера) — начать, /cancel — бросить.
 * true — сообщение было для мастера.
 */
export async function serverBot(env: AdminEnv, msg: TgMessage, tg: { id: number; name: string }): Promise<boolean> {
  const key = `tgsrv:${tg.id}`
  const text = (msg.text ?? msg.caption ?? '').trim()
  const say = (t: string) => telegram(env, msg.chat.id, t)
  if (text === '/server' || text === '/start server') {
    await env.SKINS.put(key, JSON.stringify({ step: 'name', data: {} } satisfies Draft), { expirationTtl: DRAFT_TTL })
    await say(`Заявка на добавление сервера в лаунчер Hytpotchi. Места бесплатные, заявку проверит админ серверов.\nОтменить — /cancel\n\n${STEPS[0].ask}`)
    return true
  }
  const raw = await env.SKINS.get(key)
  if (!raw) return false
  const d = JSON.parse(raw) as Draft
  if (text === '/cancel') {
    await env.SKINS.delete(key)
    await say('Заявка отменена. Начать заново — /server')
    return true
  }
  const save = () => env.SKINS.put(key, JSON.stringify(d), { expirationTtl: DRAFT_TTL })
  if (d.step === 'confirm') {
    const t = text.toLowerCase()
    if (t === 'заново') {
      Object.assign(d, { step: 'name', data: {}, photo: undefined })
      await save()
      await say(STEPS[0].ask)
      return true
    }
    if (t !== 'отправить') {
      await say('Напишите «отправить» или «заново».')
      return true
    }
    try {
      const { app } = await hubAdmin<{ app: ServerApp }>(env, 'servers/apply-new', { data: d.data, tg, photo: d.photo })
      await env.SKINS.delete(key)
      await say('📨 Заявка отправлена. Ответ придёт сюда — обычно в течение суток.')
      await notifyServerAdmins(env, `🖥️ Заявка на сервер «${app.data.name}» (${app.data.address}) от ${tg.name}. Разобрать — в лаунчере: «Админ» → «Серверы».`)
    } catch (e) {
      await say(`⚠️ ${(e as Error).message}`)
    }
    return true
  }
  const i = STEPS.findIndex((s) => s.step === d.step)
  const cur = STEPS[i]
  try {
    if (cur.step === 'photo') {
      const best = (msg.photo ?? []).filter((p) => (p.file_size ?? 0) <= MAX_IMAGE_BYTES).sort((a, b) => b.width - a.width)[0]
      if (best) d.photo = best.file_id
      else if (text !== '-') {
        await say(msg.photo?.length ? 'Картинка слишком большая — пришлите поменьше (до 300 КБ) или «-».' : 'Пришлите фотографию или «-».')
        return true
      }
    } else {
      d.data[cur.step] = cur.clean!(text)
    }
  } catch (e) {
    await say(`⚠️ ${(e as Error).message}`)
    return true
  }
  const next = STEPS[i + 1]
  if (next) {
    d.step = next.step
    await save()
    await say(next.ask)
  } else {
    d.step = 'confirm'
    await save()
    await say(`Проверьте заявку:\n\n${summary(d)}\n\nНапишите «отправить» или «заново».`)
  }
  return true
}

// ── Для лаунчера ────────────────────────────────────────────────────────────

/** Открытые пути: список, картинка, «Играть». null — путь не наш */
export async function handlePartners(request: Request, env: AdminEnv, path: string): Promise<Response | null> {
  if (path === '/cosmetics/servers/list.json' && request.method === 'GET') {
    if (!env.FRIENDS) return json({ servers: [] })
    const { servers } = await hubAdmin<{ servers: unknown[] }>(env, 'servers/visible')
    return json({ servers, bot: env.TELEGRAM_TOKEN ? await botNameSafe(env) : null }, 200, 'public, max-age=60')
  }
  // «Рекомендуем» (ROADMAP 12): сама подборка открыта всем
  if (path === '/cosmetics/picks/list.json' && request.method === 'GET') {
    if (!env.FRIENDS) return json({ picks: [] })
    return json(await hubAdmin(env, 'picks/list'), 200, 'public, max-age=300')
  }
  const evimg = /^\/cosmetics\/evimg\/([a-z0-9]{12})\.json$/.exec(path)
  if (evimg && request.method === 'GET') {
    const raw = await env.SKINS.get(`evimg:${evimg[1]}`)
    if (!raw) return json({ error: 'Нет картинки' }, 404)
    return new Response(raw, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' } })
  }
  const img = /^\/cosmetics\/srvimg\/([a-z0-9]{12})\.json$/.exec(path)
  if (img && request.method === 'GET') {
    const raw = await env.SKINS.get(`srvimg:${img[1]}`)
    if (!raw) return json({ error: 'Нет картинки' }, 404)
    return new Response(raw, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600' } })
  }
  // Темы лаунчера (ROADMAP 20): витрина и фон кусками — через релей
  if (path === '/cosmetics/themes/list.json' && request.method === 'GET') {
    if (!env.FRIENDS) return json({ themes: [] })
    return json(await hubAdmin(env, 'themes/published'), 200, 'public, max-age=60')
  }
  const bg = /^\/cosmetics\/themebg\/(theme_[a-f0-9]{10})-(\d{1,2})\.json$/.exec(path)
  if (bg && request.method === 'GET') {
    const data = await env.SKINS.get(`themebg:${bg[1]}:${bg[2]}`)
    if (!data) return json({ error: 'Нет такого куска фона' }, 404)
    return json({ data }, 200, 'public, max-age=86400')
  }
  // События для «Главной» (ROADMAP 37) — тоже через релей
  if (path === '/cosmetics/events/list.json' && request.method === 'GET') {
    if (!env.FRIENDS) return json({ events: [] })
    return json(await hubAdmin(env, 'events/upcoming'), 200, 'public, max-age=60')
  }
  if (path === '/api/servers/play' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { id?: unknown }
    if (typeof body.id === 'string' && /^[a-z0-9]{12}$/.test(body.id) && env.FRIENDS) await hubAdmin(env, 'servers/play', { id: body.id })
    return json({ ok: true })
  }
  return null
}

async function botNameSafe(env: AdminEnv): Promise<string | null> {
  try {
    const cached = await env.SKINS.get('tg:botname')
    if (cached) return cached
    const r = (await (await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getMe`)).json()) as { ok: boolean; result?: { username?: string } }
    const name = r.ok ? (r.result?.username ?? null) : null
    if (name) await env.SKINS.put('tg:botname', name, { expirationTtl: 86_400 })
    return name
  } catch {
    return null
  }
}

// ── Проверка серверов (крон, раз в 5 минут) ─────────────────────────────────

export async function checkServers(env: AdminEnv, connect: Connect): Promise<{ checked: number; events: StatusEvent[] }> {
  if (!env.FRIENDS) return { checked: 0, events: [] }
  const { servers } = await hubAdmin<{ servers: PartnerServer[] }>(env, 'servers/all')
  // Скрытые админом не проверяем; упавшие больше суток — проверяем: вернутся сами
  const list = servers.filter((s) => !s.hidden)
  const results: Record<string, PingResult | null> = {}
  await Promise.all(list.map(async (s) => (results[s.id] = await pingMinecraft(connect, s.address))))
  const { events } = await hubAdmin<{ events: StatusEvent[] }>(env, 'servers/checks', { results })
  for (const e of events) {
    await notifyServerAdmins(
      env,
      e.kind === 'hidden'
        ? `🔴 Сервер «${e.name}» не отвечает больше суток — скрыт из списка. Вернётся сам, когда оживёт.`
        : `🟢 Сервер «${e.name}» снова отвечает — вернулся в список.`,
    )
  }
  return { checked: list.length, events }
}

// ── События и объявления по расписанию (крон) ───────────────────────────────

/** Начавшиеся объявления — автопост; за час до события — колокольчик «Пойду» и автопост */
export async function eventsCron(env: AdminEnv) {
  if (!env.FRIENDS) return
  const { due } = await hubAdmin<{ due: { text: string }[] }>(env, 'announce/due')
  for (const a of due) await autoShare(env, 'announce', null, `📢 ${a.text}`).catch((e) => console.error('Автопост объявления', e))
  const r = await hubAdmin<{ due: { id: string; title: string; start: number }[] }>(env, 'events/remind')
  for (const e of r.due) await autoShare(env, 'announce', `event-soon:${e.id}`, `⏰ Через час начинается «${e.title}». Заходите в лаунчер Hytpotchi!`).catch((x) => console.error('Автопост события', x))
}

// ── «Состояние Hytpotchi» ───────────────────────────────────────────────────

export interface HealthItem {
  key: string
  name: string
  ok: boolean
  text: string
  /** Последняя ошибка: когда и какая */
  lastError: { at: number; text: string } | null
}

/** Зелёный/красный по частям Hytpotchi; без секретов и без входа на VPS */
export async function health(env: PartnersEnv): Promise<HealthItem[]> {
  const st = await monitorState(env)
  const now = Date.now()
  const ago = (ms: number) => (ms < 120_000 ? 'только что' : ms < 3_600_000 ? `${Math.round(ms / 60_000)} мин назад` : `${Math.round(ms / 3_600_000)} ч назад`)
  const items: Omit<HealthItem, 'lastError'>[] = []
  const linkOk = st.beatAt !== null && now - st.beatAt < 10 * 60_000
  items.push({ key: 'sitelink', name: 'Связь с сайтом (SiteLink)', ok: linkOk, text: st.beatAt ? `последний сигнал ${ago(now - st.beatAt)}` : 'сигналов не было' })
  items.push({ key: 'relay', name: 'Релей туннелей', ok: st.relayOk === true && linkOk, text: st.relayOk === null ? 'нет данных' : st.relayOk ? 'отвечает' : 'не отвечает' })
  let siteOk = false
  let siteText = ''
  try {
    const r = await fetch('https://hytpotchi.hugitorch.ru/', { method: 'HEAD', signal: AbortSignal.timeout(8000) })
    siteOk = r.ok
    siteText = r.ok ? 'открывается' : `HTTP ${r.status}`
  } catch (e) {
    siteText = (e as Error).name === 'TimeoutError' ? 'не ответил за 8 секунд' : 'не открывается'
  }
  items.push({ key: 'site', name: 'Сайт', ok: siteOk, text: siteText })
  items.push({ key: 'mods', name: 'Каталог модов (CurseForge)', ok: !!env.CURSEFORGE_API_KEY, text: env.CURSEFORGE_API_KEY ? 'ключ на месте' : 'нет ключа API' })
  items.push({ key: 'lava', name: 'Оплата LAVA', ok: shopEnabled(env), text: shopEnabled(env) ? 'ключи на месте' : 'магазин выключен: нет ключей' })
  let tgOk = false
  let tgText = 'нет ключа бота'
  if (env.TELEGRAM_TOKEN) {
    try {
      const r = (await (await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getMe`, { signal: AbortSignal.timeout(8000) })).json()) as { ok: boolean }
      tgOk = r.ok
      tgText = r.ok ? (st.chat ? 'работает, чат владельца привязан' : 'работает, чат владельца не привязан') : 'Telegram отклонил ключ'
    } catch {
      tgText = 'Telegram не ответил'
    }
  }
  items.push({ key: 'telegram', name: 'Telegram-бот', ok: tgOk, text: tgText })
  // Последняя ошибка — запоминаем при красной проверке. Запись в KV на бесплатном тарифе — 1000 в сутки,
  // поэтому ту же ошибку переписываем не чаще раза в час (панель открывают часто)
  const out: HealthItem[] = []
  for (const it of items) {
    const k = `health:${it.key}`
    const raw = await env.SKINS.get(k)
    let last = raw ? (JSON.parse(raw) as { at: number; text: string }) : null
    if (!it.ok && (!last || last.text !== it.text || now - last.at > 3_600_000)) {
      last = { at: now, text: it.text }
      await env.SKINS.put(k, JSON.stringify(last))
    }
    out.push({ ...it, lastError: last })
  }
  return out
}
