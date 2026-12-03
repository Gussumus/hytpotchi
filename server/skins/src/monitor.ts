/**
 * Оповещение владельцу в Telegram, если сервер или релей перестали отвечать.
 *
 * Сервер на Cloudflare не может сам постучаться на VPS по IP, поэтому наоборот: VPS раз в 5 минут
 * (server/relay/monitor.sh) проверяет свой релей и этот сервер и присылает «я жив»:
 *   POST /api/monitor/beat {relay: true|false}   [Bearer RELAY_KEY] → {ok, chat}
 * VPS молчит больше SILENT_MS — пишет этот сервер (крон раз в 5 минут, wrangler.toml); релей не отвечает —
 * тоже этот сервер, по сигналу. Из России Telegram недоступен: если упадёт сам сервер, VPS написать не сможет.
 *
 * Telegram: ключ бота — секрет TELEGRAM_TOKEN (wrangler secret put TELEGRAM_TOKEN). Куда писать,
 * сервер узнаёт сам: владелец пишет боту любое сообщение, сервер находит этот чат (getUpdates)
 * и запоминает. Чат передаётся VPS в ответ на сигнал — там его искать не нужно.
 * Состояние — в хабе (`monitor`), чтобы не тратить лимит записей KV.
 */

export interface MonitorEnv {
  TELEGRAM_TOKEN?: string
  RELAY_KEY?: string
}

export interface MonitorState {
  /** Последний сигнал от VPS */
  beatAt: number | null
  /** Релей на VPS отвечал при последнем сигнале */
  relayOk: boolean | null
  /** Уже написали, что VPS молчит (чтобы не повторять каждые 5 минут) */
  vpsDown: boolean
  /** Уже написали, что релей не отвечает */
  relayDown?: boolean
  /** Чат владельца в Telegram */
  chat: { id: number; name: string } | null
}

export const EMPTY_MONITOR: MonitorState = { beatAt: null, relayOk: null, vpsDown: false, chat: null }

/** Сколько VPS может молчать, прежде чем написать владельцу */
export const SILENT_MS = 15 * 60_000

const MSK = 3 * 3600_000
const hhmm = (ms: number) => new Date(ms + MSK).toISOString().slice(11, 16)

/** Отправить сообщение. false — не получилось (нет ключа, нет чата, Telegram недоступен) */
export async function telegram(env: MonitorEnv, chat: number | null | undefined, text: string, markup?: unknown): Promise<boolean> {
  if (!env.TELEGRAM_TOKEN || !chat) return false
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) }),
    })
    return r.ok
  } catch {
    return false
  }
}

/** Найти чат владельца: последнее личное сообщение боту (getUpdates, без подтверждения) */
export async function findChat(env: MonitorEnv): Promise<MonitorState['chat']> {
  if (!env.TELEGRAM_TOKEN) return null
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getUpdates?allowed_updates=["message"]`)
    if (!r.ok) return null
    const data = (await r.json()) as { result?: { message?: { chat?: { id: number; type: string; first_name?: string; username?: string } } }[] }
    const chats = (data.result ?? []).map((u) => u.message?.chat).filter((c) => c && c.type === 'private')
    const c = chats.at(-1)
    return c ? { id: c.id, name: c.username ? `@${c.username}` : (c.first_name ?? String(c.id)) } : null
  } catch {
    return null
  }
}

/**
 * Проверка раз в 5 минут: нашёлся ли чат владельца, не замолчал ли VPS.
 * Возвращает новое состояние (сообщения уже отправлены).
 */
export async function cronCheck(env: MonitorEnv, state: MonitorState, now = Date.now()): Promise<MonitorState> {
  let next = await ensureChat(env, state)
  // VPS ещё ни разу не присылал сигнал — следить не за чем
  if (next.beatAt !== null && !next.vpsDown && now - next.beatAt > SILENT_MS) {
    const sent = await telegram(
      env,
      next.chat?.id,
      `⚠️ Hytpotchi: VPS с релеем молчит с ${hhmm(next.beatAt)} (МСК). Игра с друзьями без VPN может не работать. Проверьте VPS (95.170.127.194).`,
    )
    // Нет Telegram — всё равно отмечаем, чтобы не пытаться каждые 5 минут; админка покажет
    if (sent || !env.TELEGRAM_TOKEN || !next.chat) next = { ...next, vpsDown: true }
  }
  return next
}

/** Найти чат владельца, если ещё не знаем, и поздороваться */
async function ensureChat(env: MonitorEnv, state: MonitorState): Promise<MonitorState> {
  if (!env.TELEGRAM_TOKEN || state.chat) return state
  const chat = await findChat(env)
  if (!chat) return state
  await telegram(env, chat.id, '✅ Оповещения Hytpotchi включены. Сюда придёт сообщение, если сервер или релей на VPS перестанут отвечать, и ещё одно — когда всё заработает. Новые обращения игроков и модели на рассмотрение тоже придут сюда.')
  return { ...state, chat }
}

/**
 * Сигнал от VPS (раз в 5 минут). Из России VPS не достучится до Telegram, поэтому о релее пишет
 * этот сервер: «не отвечает» — один раз, «снова работает» — когда заработал. Заодно ищет чат владельца.
 */
export async function onBeat(env: MonitorEnv, state: MonitorState, relay: boolean, now = Date.now()): Promise<MonitorState> {
  let next = await ensureChat(env, state)
  const chat = next.chat?.id
  if (next.vpsDown) await telegram(env, chat, `✅ Hytpotchi: VPS снова на связи${relay ? '' : ', но релей не отвечает'}.`)
  else if (!relay && !next.relayDown) {
    await telegram(env, chat, '⚠️ Hytpotchi: релей на VPS не отвечает — сторож его перезапускает. Игра с друзьями без VPN может не работать.')
  } else if (relay && next.relayDown) await telegram(env, chat, '✅ Hytpotchi: релей на VPS снова работает.')
  next = { ...next, beatAt: now, relayOk: relay, vpsDown: false, relayDown: !relay }
  return next
}

/**
 * Почему чат не находится: имя бота (ключ подошёл) или ошибка Telegram и сколько сообщений бот видит.
 * Без ключа и текстов — только для диагностики в ответе на сигнал VPS
 */
export async function telegramDiag(env: MonitorEnv): Promise<Record<string, unknown>> {
  if (!env.TELEGRAM_TOKEN) return { token: false }
  const out: Record<string, unknown> = { token: true, tokenLength: env.TELEGRAM_TOKEN.length, tokenFormat: /^\d+:[\w-]+$/.test(env.TELEGRAM_TOKEN) }
  try {
    const me = (await (await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getMe`)).json()) as { ok: boolean; result?: { username?: string }; description?: string }
    out.bot = me.ok ? `@${me.result?.username}` : `ошибка: ${me.description}`
    const up = (await (await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getUpdates`)).json()) as { ok: boolean; result?: { message?: { chat?: { type?: string } } }[]; description?: string }
    out.updates = up.ok ? (up.result ?? []).map((u) => u.message?.chat?.type ?? 'other') : `ошибка: ${up.description}`
  } catch (e) {
    out.error = String(e)
  }
  return out
}

/** Ключ VPS совпадает с RELAY_KEY (сравнение без утечки времени) */
export function beatAllowed(env: MonitorEnv, auth: string | null): boolean {
  const key = env.RELAY_KEY?.trim()
  const got = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!key || got.length !== key.length) return false
  let diff = 0
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ got.charCodeAt(i)
  return diff === 0
}
