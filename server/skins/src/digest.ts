/**
 * Сводка дня в Telegram (ROADMAP 48): раз в день в заданное время (по Москве) бот присылает владельцу
 * в чат оповещений одно сообщение — новые игроки, продажи, новые обращения в поддержку и вылеты за сегодня.
 *
 * Только чтение уже собранного: дневные счётчики хаба (ds:<день>, их же показывает «Статистика») и
 * обращения поддержки. Всё лежит в хранилище хаба (Durable Object), KV не трогаем вовсе.
 * Настройки и «уже отправлено сегодня» — одна запись хаба tgdigest: крон раз в 5 минут читает её
 * (одно чтение), пишет один раз в сутки — после отправки.
 *
 * Сводка — за календарный день по Москве с 00:00 до времени отправки, поэтому время лучше ставить
 * ближе к концу дня (по умолчанию 23:00).
 */
import { hubAdmin, monitorState, type AdminEnv } from './admin-routes.ts'
import type { DayStats } from './admin.ts'
import { telegram } from './monitor.ts'

export interface DigestConfig {
  enabled: boolean
  /** Время отправки по Москве, ЧЧ:ММ, шаг 5 минут (крон раз в 5 минут) */
  time: string
}

interface DigestRecord extends DigestConfig {
  /** День (ГГГГ-ММ-ДД по Москве), за который сводка уже отправлена */
  last?: string
}

export const DIGEST_KEY = 'tgdigest'
export const DEFAULT_DIGEST: DigestConfig = { enabled: true, time: '23:00' }
const MSK = 3 * 3600_000

/** Проверить настройки из админки; null — неверное время */
export function cleanDigest(raw: unknown): DigestConfig | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(r.time ?? '').trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59 || min % 5 !== 0) return null
  return { enabled: r.enabled !== false, time: `${String(h).padStart(2, '0')}:${m[2]}` }
}

async function record(env: AdminEnv): Promise<DigestRecord> {
  const v = (await hubAdmin<{ value: DigestRecord | null }>(env, 'tg/get', { key: DIGEST_KEY })).value
  return { ...DEFAULT_DIGEST, ...(v ?? {}) }
}

/** Настройки для админки (владелец) */
export async function digestConfig(env: AdminEnv): Promise<DigestConfig & { last: string | null }> {
  const r = await record(env)
  return { enabled: r.enabled, time: r.time, last: r.last ?? null }
}

/** Сохранить настройки (день последней отправки не теряется) */
export async function saveDigest(env: AdminEnv, config: DigestConfig): Promise<DigestConfig & { last: string | null }> {
  const r = await record(env)
  await hubAdmin(env, 'tg/put', { key: DIGEST_KEY, value: { ...r, ...config }, ttl: null })
  return { ...config, last: r.last ?? null }
}

const rub = (n: number) => `${Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ')} ₽`
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Текст сводки. now — время отправки (для «до ЧЧ:ММ») */
export function digestText(d: { day: string; stats: DayStats; tickets: number }, now: number): string {
  const [, mm, dd] = d.day.split('-')
  const msk = new Date(now + MSK)
  const until = `${String(msk.getUTCHours()).padStart(2, '0')}:${String(msk.getUTCMinutes()).padStart(2, '0')}`
  const s = d.stats
  const refunded = s.sales.refunded ?? 0
  const lines = [
    `📊 Сводка за ${dd}.${mm} (с 00:00 до ${until} МСК)`,
    '',
    `👤 Новых игроков: ${s.registrations}`,
    s.sales.count
      ? `💰 Продажи: ${s.sales.count} на ${rub(s.sales.sum - refunded)}${refunded ? ` (возвраты: ${rub(refunded)})` : ''}`
      : `💰 Продаж нет${refunded ? ` (возвраты: ${rub(refunded)})` : ''}`,
    `💬 Новых обращений в поддержку: ${d.tickets}`,
  ]
  const causes = Object.entries(s.crashes.causes).sort((a, b) => b[1] - a[1]).slice(0, 3)
  if (s.crashes.count) {
    lines.push(`💥 Вылетов (отчёты из лаунчеров): ${s.crashes.count}`)
    for (const [cause, n] of causes) lines.push(`   • ${cut(cause.replace(/\s+/g, ' '), 70)} — ${n}`)
  } else {
    lines.push('💥 Вылетов: отчётов не пришло')
  }
  return lines.join('\n')
}

/**
 * Крон (раз в 5 минут): пора — отправить сводку за сегодня, один раз в день.
 * true — отправили. Ошибки чтения пробрасываются (их ловит index.ts).
 */
export async function digestCron(env: AdminEnv, now = Date.now()): Promise<boolean> {
  if (!env.TELEGRAM_TOKEN || !env.FRIENDS) return false
  const r = await record(env)
  if (!r.enabled) return false
  const msk = new Date(now + MSK)
  const today = msk.toISOString().slice(0, 10)
  const [h, m] = r.time.split(':').map(Number)
  if (r.last === today || msk.getUTCHours() * 60 + msk.getUTCMinutes() < h * 60 + m) return false
  const chat = (await monitorState(env)).chat
  // Чата владельца ещё нет — отметим день, чтобы не спрашивать хаб каждые 5 минут до полуночи
  const sent = chat ? await telegram(env, chat.id, digestText(await hubAdmin(env, 'digest'), now)) : false
  if (chat && !sent) return false // Telegram не ответил — попробуем в следующий раз
  await hubAdmin(env, 'tg/put', { key: DIGEST_KEY, value: { ...r, last: today }, ttl: null })
  return sent
}
