/**
 * CurseForge: найти моды по fingerprint (murmur2 файла), чтобы друг скачал их с CDN CurseForge,
 * а не с компьютера хозяина. Ключ API — только на сервере: wrangler secret put CURSEFORGE_API_KEY.
 * Ответ — только моды, которые автор разрешил раздавать (есть downloadUrl на forgecdn).
 */

const API = 'https://api.curseforge.com/v1/fingerprints/432' // 432 — Minecraft
/** Сколько fingerprint за один запрос */
export const MAX_FINGERPRINTS = 1000

export interface CfMatch {
  fingerprint: number
  modId: number
  fileId: number
  fileName: string
  size: number
  sha1: string
  url: string
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
}>

/** Ссылки только на CDN CurseForge */
export function trustedCfUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/(edge|mediafilez)\.forgecdn\.net\/files\/[^\s?#]+\.jar$/i.test(url)
}

/** Fingerprint от лаунчера: целые без знака, 32 бита, без повторов */
export function cleanFingerprints(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const out = new Set<number>()
  for (const v of raw) {
    if (Number.isInteger(v) && v >= 0 && v <= 0xffffffff) out.add(v)
    if (out.size >= MAX_FINGERPRINTS) break
  }
  return [...out]
}

interface CfFile {
  id?: unknown
  modId?: unknown
  fileName?: unknown
  fileLength?: unknown
  downloadUrl?: unknown
  fileFingerprint?: unknown
  hashes?: { value?: unknown; algo?: unknown }[]
}

/** Разобрать ответ CurseForge */
export function parseMatches(reply: unknown): CfMatch[] {
  const exact = (reply as { data?: { exactMatches?: { file?: CfFile }[] } })?.data?.exactMatches
  if (!Array.isArray(exact)) return []
  const out: CfMatch[] = []
  for (const m of exact) {
    const f = m?.file
    if (!f || !trustedCfUrl(f.downloadUrl)) continue
    const sha1 = f.hashes?.find((h) => h?.algo === 1)?.value
    if (typeof sha1 !== 'string' || !/^[0-9a-f]{40}$/i.test(sha1)) continue
    if (!Number.isInteger(f.fileFingerprint) || !Number.isInteger(f.fileLength)) continue
    out.push({
      fingerprint: f.fileFingerprint as number,
      modId: Number(f.modId) || 0,
      fileId: Number(f.id) || 0,
      fileName: String(f.fileName ?? '').slice(0, 200),
      size: f.fileLength as number,
      sha1: sha1.toLowerCase(),
      url: f.downloadUrl,
    })
  }
  return out
}

/** Спросить CurseForge. Нет ключа — пустой ответ (лаунчер передаст моды от хозяина). */
export async function lookupFingerprints(key: string | null | undefined, fingerprints: number[], fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<CfMatch[]> {
  if (!key || fingerprints.length === 0) return []
  const res = await fetchFn(API, {
    method: 'POST',
    headers: { 'x-api-key': key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ fingerprints }),
  })
  if (!res.ok) throw new Error(`CurseForge ответил ${res.status}`)
  return parseMatches(await res.json())
}
