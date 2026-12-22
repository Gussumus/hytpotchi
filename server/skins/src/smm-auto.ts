/**
 * Автопосты в каналы SMM (ROADMAP 15): объявление, новая версия лаунчера, старт акции.
 * Хаб решает, надо ли (включено, есть каналы, событие ещё не постили) и заводит пост; воркер отправляет.
 * Ошибки не мешают основному делу (объявлению, крону) — пост просто останется «ушёл не везде».
 */
import { hubAdmin, type AdminEnv } from './admin-routes.ts'
import { activeSales, applyShopConfig, EMPTY_SALES, type SalesConfig } from './sales.ts'
import { publishPost } from './smm-publish.ts'
import { UPDATE_IMAGE, type AutoConfig, type AutoKind, type Channel, type ChannelConfig, type Post } from './smm.ts'

type Fetch = typeof fetch
export type AutoEnv = AdminEnv & { TELEGRAM_TOKEN?: string }

/** Откуда узнаём о новой версии: тот же latest.json, что проверяет автообновление лаунчера */
export const RELEASES = 'https://github.com/gussumus/hytpotchi/releases'

const MSK = 3 * 3600_000

/** «10 января» по Москве */
export function ruDate(ms: number): string {
  return new Date(ms + MSK).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
}

/** Завести автопост и отправить. null — не нужно (выключено, нет каналов, уже было) */
export async function autoShare(env: AutoEnv, kind: AutoKind, key: string | null, text: string, link = '', f: Fetch = fetch, image = '') {
  const { job } = await hubAdmin<{ job: { post: Post; pending: Channel[]; config: ChannelConfig } | null }>(env, 'smm/auto/post', { kind, key, text, link, image })
  if (!job) return null
  const results = await publishPost(job.post, job.pending, job.config, env.TELEGRAM_TOKEN, f)
  return (await hubAdmin<{ post: Post }>(env, 'smm/published', { id: job.post.id, results, by: 'авто' })).post
}

/** Длиннее не постим: у Discord предел 2000 символов на сообщение */
const NOTES_MAX = 1500

/**
 * «Что нового» из latest.json: релиз кладёт туда текст из src/lib/whatsnew.ts
 * («## Что нового», **заголовок**, «- пункт»), а после «---» — как установить. Берём только изменения.
 */
export function releaseNotes(notes: unknown): string {
  if (typeof notes !== 'string') return ''
  const part = notes.split(/\r?\n---\r?\n?/)[0]
  if (!/^##\s*Что нового/m.test(part)) return ''
  const lines: string[] = []
  for (const raw of part.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const bold = /^\*\*(.+)\*\*$/.exec(line)
    if (bold) lines.push(bold[1])
    else if (line.startsWith('- ')) lines.push(`• ${line.slice(2)}`)
  }
  let text = ''
  for (const line of lines) {
    if (text.length + line.length + 1 > NOTES_MAX) break
    text += (text ? '\n' : '') + line
  }
  return text
}

/** Крон: начавшиеся акции и новая версия лаунчера */
export async function autoCron(env: AutoEnv, f: Fetch = fetch, now = Date.now()) {
  if (!env.FRIENDS) return
  const { auto } = await hubAdmin<{ auto: AutoConfig }>(env, 'smm/channels')
  if (auto.sale) {
    const { config } = await hubAdmin<{ config: SalesConfig }>(env, 'sales')
    if (config) applyShopConfig(config)
    for (const s of activeSales(config ?? EMPTY_SALES, now)) {
      const text = `🎉 Акция «${s.name}»: −${s.discount}% на косметику до ${ruDate(s.until - 1)}. Заходите в лаунчер Hytpotchi → «Косметика».`
      await autoShare(env, 'sale', `sale:${s.id}:${s.until}`, text, auto.link, f)
    }
  }
  if (auto.release) {
    let version = ''
    let notes = ''
    try {
      const res = await f(`${RELEASES}/latest/download/latest.json`, { headers: { 'user-agent': 'hytpotchi-skins' } })
      if (res.ok) {
        const latest = (await res.json()) as { version?: unknown; notes?: unknown }
        version = String(latest.version ?? '').replace(/^v/, '')
        notes = releaseNotes(latest.notes)
      }
    } catch {
      return
    }
    if (!version) return
    const { fresh } = await hubAdmin<{ fresh: boolean }>(env, 'smm/release', { version })
    if (fresh) {
      const text = notes
        ? `🆕 Вышла Hytpotchi ${version}!\n\n${notes}\n\nУстановленный лаунчер обновится сам при запуске.`
        : `🆕 Вышла Hytpotchi ${version}! Установленный лаунчер обновится сам при запуске, а что нового — покажет сразу после обновления.`
      await autoShare(env, 'release', `release:${version}`, text, auto.link || `${RELEASES}/tag/v${version}`, f, UPDATE_IMAGE)
    }
  }
}
