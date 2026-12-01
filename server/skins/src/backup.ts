/**
 * Ежедневная копия данных сервера во второе хранилище KV (BACKUP), отдельно от основного.
 *
 * Что копируется: всё из KV SKINS (скины, косметика, покупки, счета, модели…) и всё хранилище хаба
 * (аккаунты, друзья, поддержка, роли, акции). Неизменяемые файлы — текстуры скинов `tex:<хеш>` и файлы
 * загруженных моделей `models:file:…` — кладутся в BACKUP один раз (`blob:<ключ>`), а в снимке
 * только перечислены. Снимок дня — `snap:<ГГГГ-ММ-ДД>:meta` и части `snap:<дата>:<n>` (до ~20 МБ),
 * хранятся SNAPSHOT_DAYS дней.
 *
 * Запускается кроном (wrangler.toml, 03:30 по Москве) и кнопкой во вкладке «Админ» → «Сервер».
 * Скачать снимок владелец может по одноразовой ссылке (10 минут): GET /api/backup/download?t=…
 */

export interface BackupEnv {
  SKINS: KVNamespace
  BACKUP?: KVNamespace
}

export interface SnapshotMeta {
  date: string
  at: number
  /** Ключей KV и хаба, частей, новых файлов в этот раз */
  kv: number
  hub: number
  blobs: number
  newBlobs: number
  parts: number
  bytes: number
}

export const SNAPSHOT_DAYS = 30
const PART_LIMIT = 20 * 1024 * 1024
/** Неизменяемые файлы: копируются один раз */
const BLOB_RE = /^(tex:|models:file:)/
const DAY = 86_400_000
const MSK = 3 * 3600_000

export const snapshotDate = (now = Date.now()) => new Date(now + MSK).toISOString().slice(0, 10)

async function listAll(kv: KVNamespace, prefix?: string): Promise<string[]> {
  const keys: string[] = []
  let cursor: string | undefined
  do {
    const page = await kv.list({ prefix, cursor })
    for (const k of page.keys) keys.push(k.name)
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  return keys
}

/**
 * Сделать снимок. hubDump — всё хранилище хаба (ключ → значение).
 * Повторный запуск в тот же день заменяет снимок дня.
 */
export async function runBackup(env: BackupEnv, hubDump: Record<string, unknown>, now = Date.now()): Promise<SnapshotMeta> {
  const backup = env.BACKUP
  if (!backup) throw new Error('Хранилище копий BACKUP не подключено (wrangler.toml)')
  const date = snapshotDate(now)

  // Файлы — один раз
  const have = new Set(await listAll(backup, 'blob:'))
  const kv: Record<string, string> = {}
  const blobs: string[] = []
  let newBlobs = 0
  for (const key of await listAll(env.SKINS)) {
    if (BLOB_RE.test(key)) {
      blobs.push(key)
      if (!have.has(`blob:${key}`)) {
        const data = await env.SKINS.get(key, 'arrayBuffer')
        if (data) {
          await backup.put(`blob:${key}`, data)
          newBlobs++
        }
      }
      continue
    }
    const value = await env.SKINS.get(key)
    if (value !== null) kv[key] = value
  }

  // Снимок частями: {kv, hub, blobs} → JSON → куски по PART_LIMIT
  const text = JSON.stringify({ format: 1, date, at: now, kv, hub: hubDump, blobs })
  const parts = Math.max(1, Math.ceil(text.length / PART_LIMIT))
  // Старые части этого дня (если снимок дня делается повторно)
  for (const key of await listAll(backup, `snap:${date}:`)) await backup.delete(key)
  for (let i = 0; i < parts; i++) await backup.put(`snap:${date}:${i}`, text.slice(i * PART_LIMIT, (i + 1) * PART_LIMIT))
  const meta: SnapshotMeta = { date, at: now, kv: Object.keys(kv).length, hub: Object.keys(hubDump).length, blobs: blobs.length, newBlobs, parts, bytes: text.length }
  await backup.put(`snap:${date}:meta`, JSON.stringify(meta))

  // Старше SNAPSHOT_DAYS дней — удалить
  const oldest = snapshotDate(now - SNAPSHOT_DAYS * DAY)
  for (const key of await listAll(backup, 'snap:')) {
    const day = key.slice(5, 15)
    if (day < oldest) await backup.delete(key)
  }
  return meta
}

/** Снимки, новые первыми */
export async function listSnapshots(env: BackupEnv): Promise<SnapshotMeta[]> {
  if (!env.BACKUP) return []
  const out: SnapshotMeta[] = []
  for (const key of await listAll(env.BACKUP, 'snap:')) {
    if (!key.endsWith(':meta')) continue
    const raw = await env.BACKUP.get(key)
    if (raw) out.push(JSON.parse(raw) as SnapshotMeta)
  }
  return out.sort((a, b) => b.date.localeCompare(a.date))
}

/** Одноразовая ссылка на скачивание снимка (10 минут) */
export async function downloadToken(env: BackupEnv, date: string, now = Date.now()): Promise<string> {
  if (!env.BACKUP) throw new Error('Хранилище копий не подключено')
  if (!(await env.BACKUP.get(`snap:${date}:meta`))) throw new Error('Такой копии нет')
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  await env.BACKUP.put(`dl:${token}`, JSON.stringify({ date, exp: now + 10 * 60_000 }), { expirationTtl: 600 })
  return token
}

/** GET /api/backup/download?t=… — снимок файлом (JSON); ссылка работает один раз */
export async function serveDownload(env: BackupEnv, token: string, now = Date.now()): Promise<Response> {
  const fail = (text: string, status: number) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  if (!env.BACKUP || !/^[0-9a-f]{48}$/.test(token)) return fail('Ссылка неверная', 404)
  const raw = await env.BACKUP.get(`dl:${token}`)
  if (!raw) return fail('Ссылка устарела — получите новую в лаунчере', 404)
  await env.BACKUP.delete(`dl:${token}`)
  const { date, exp } = JSON.parse(raw) as { date: string; exp: number }
  if (exp < now) return fail('Ссылка устарела — получите новую в лаунчере', 404)
  const meta = await env.BACKUP.get(`snap:${date}:meta`)
  if (!meta) return fail('Копия уже удалена', 404)
  const { parts } = JSON.parse(meta) as SnapshotMeta
  let text = ''
  for (let i = 0; i < parts; i++) text += (await env.BACKUP.get(`snap:${date}:${i}`)) ?? ''
  return new Response(text, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="hytpotchi-backup-${date}.json"`,
      'cache-control': 'no-store',
    },
  })
}

