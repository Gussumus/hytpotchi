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

/**
 * Готовые наборы с CurseForge для Studio: мод и его обязательные зависимости под версию игры и загрузчик.
 * Только моды из списка ниже — это не общий прокси к API.
 */
const fabric = { id: 438496, slug: 'ftb-quests-fabric' }
const forge = { id: 289412, slug: 'ftb-quests-forge' }
export const PRESETS: Record<string, Record<string, typeof fabric>> = {
  'ftb-quests': { forge, neoforge: forge, fabric, quilt: fabric },
}
// Quilt uses the Fabric project, but only files listed as compatible with Quilt.
export const CF_LOADERS: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 }
const CF = 'https://api.curseforge.com/v1'
const MAX_PRESET_MODS = 8

export interface PresetFile {
  modId: number
  fileId: number
  title: string
  fileName: string
  size: number
  sha1: string
  url: string
}

export class PresetError extends Error {}

interface CfModFile extends CfFile {
  gameVersions?: string[]
  releaseType?: unknown
  isAvailable?: unknown
  dependencies?: { modId?: unknown; relationType?: unknown }[]
}

type GetLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export async function presetFiles(key: string | null | undefined, preset: string, game: string, loader: string,
  fetchFn: GetLike = fetch as unknown as GetLike): Promise<PresetFile[]> {
  if (!Object.hasOwn(PRESETS, preset) || !Object.hasOwn(CF_LOADERS, loader)) throw new PresetError('Набор недоступен для этого загрузчика')
  const project = PRESETS[preset][loader]
  const type = CF_LOADERS[loader]
  if (!project || !type) throw new PresetError('Набор недоступен для этого загрузчика')
  if (!key) throw new PresetError('CurseForge не подключён на сервере')
  const call = async <T>(url: string, body?: unknown): Promise<T> => {
    const res = await fetchFn(url, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-api-key': key, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (!res.ok) throw new Error(`CurseForge ответил ${res.status}`)
    return (await res.json() as { data: T }).data
  }
  const root = project.id
  const queue = [root]
  const conflicts = new Set<number>()
  const picked = new Map<number, Omit<PresetFile, 'title'>>()
  while (queue.length) {
    const modId = queue.shift()!
    if (picked.has(modId)) continue
    if (picked.size >= MAX_PRESET_MODS) throw new PresetError('Слишком много зависимостей')
    const files = await call<CfModFile[]>(`${CF}/mods/${modId}/files?gameVersion=${encodeURIComponent(game)}&modLoaderType=${type}&pageSize=50`)
    const compatible = files.filter(f => {
      if (f.modId !== modId || f.isAvailable === false) return false
      if (!f.gameVersions) return true // already filtered by the API
      const tags = f.gameVersions.map(v => v.toLowerCase())
      return tags.includes(game) && (!tags.some(v => Object.hasOwn(CF_LOADERS,v)) || tags.includes(loader))
    })
    const usable = compatible.filter(f => trustedCfUrl(f.downloadUrl) &&
      Number.isSafeInteger(f.id) && Number(f.id)>0 && typeof f.fileName==='string' && /^[^/\\:]+\.jar$/i.test(f.fileName) &&
      Number.isSafeInteger(f.fileLength) && Number(f.fileLength)>0 && Number(f.fileLength)<=256*1024*1024 &&
      /^[a-f0-9]{40}$/i.test(String(f.hashes?.find(h => h?.algo===1)?.value ?? '')))
    // Стабильная версия, если есть; иначе самая новая. Ответ CurseForge уже отсортирован по дате.
    const file = usable.find((f) => f.releaseType === 1) ?? usable[0]
    if (!file && compatible.some(f=>!f.downloadUrl)) throw new PresetError(`CurseForge не разрешает скачивание проекта ${modId} через лаунчер`)
    if (!file) throw new PresetError(modId === root ? `Нет версии для Minecraft ${game} и ${loader}` : 'Обязательная зависимость недоступна для этой версии')
    const sha1 = String(file.hashes!.find((h) => h?.algo === 1)!.value).toLowerCase()
    if (!/^[0-9a-f]{40}$/.test(sha1)) throw new PresetError('Неверный хеш файла на CurseForge')
    picked.set(modId, {
      modId, fileId: Number(file.id) || 0, fileName: String(file.fileName ?? '').slice(0, 200),
      size: file.fileLength as number, sha1, url: file.downloadUrl as string,
    })
    for (const dep of file.dependencies ?? []) {
      // 3 — обязательная зависимость
      if (dep?.relationType === 5) conflicts.add(Number(dep.modId))
      if (dep?.relationType !== 3) continue
      if (!Number.isSafeInteger(dep.modId) || Number(dep.modId)<=0) throw new PresetError('Некорректная обязательная зависимость CurseForge')
      const id = Number(dep.modId)
      if (!picked.has(id) && !queue.includes(id)) queue.push(id)
    }
  }
  if ([...picked.keys()].some(id=>conflicts.has(id))) throw new PresetError('CurseForge указал несовместимые зависимости')
  const names = await call<{ id?: unknown; name?: unknown; allowModDistribution?: boolean }[]>(`${CF}/mods`, { modIds: [...picked.keys()] })
  for (const id of picked.keys()) {
    const mod = names.find(m=>m.id===id)
    if (!mod || mod.allowModDistribution===false) throw new PresetError(`Распространение проекта ${id} через лаунчер недоступно`)
  }
  return [...picked.values()].map((f) => ({
    ...f, title: String(names.find((m) => m.id === f.modId)?.name ?? f.fileName).slice(0, 120),
  }))
}
