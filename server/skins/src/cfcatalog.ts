/**
 * Каталог CurseForge для лаунчера: поиск, категории, подбор файла с зависимостями, файлы модпака.
 * Ключ API живёт только здесь (CURSEFORGE_API_KEY). Лаунчер получает готовые ссылки на CDN CurseForge
 * и сам сверяет SHA-1 и размер. Файлы, которые автор запретил раздавать (нет downloadUrl), не выдаются.
 */

const CF = 'https://api.curseforge.com/v1'
const GAME = 432

/** Раздел CurseForge для вкладки каталога */
export const CF_CLASS: Record<string, number> = { mod: 6, resourcepack: 12, shader: 6552, modpack: 4471, datapack: 6945 }
/** Тип загрузчика в API CurseForge. Quilt запускает моды Fabric. */
export const CF_LOADER: Record<string, number> = { forge: 1, fabric: 4, quilt: 4, neoforge: 6 }
const CF_LOADER_NAME: Record<number, string> = { 1: 'forge', 4: 'fabric', 5: 'quilt', 6: 'neoforge' }
/** Сортировка каталога → поле CurseForge */
const SORT: Record<string, number> = { relevance: 1, downloads: 6, follows: 2, updated: 3 }
const MAX_TREE = 12

export class CfError extends Error {}

/** Ссылки только на CDN CurseForge: архивы модов, паков и модпаков */
export function trustedCfFile(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/(edge|mediafilez)\.forgecdn\.net\/files\/\d+\/\d+\/[^\s?#/\\]+\.(jar|zip)$/i.test(url)
}

export type CfFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export function cfClient(key: string | null | undefined, fetchFn: CfFetch = fetch as unknown as CfFetch) {
  if (!key) throw new CfError('CurseForge не подключён на сервере')
  return async <T>(path: string, body?: unknown): Promise<T> => {
    const res = await fetchFn(CF + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-api-key': key, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (!res.ok) throw new Error(`CurseForge ответил ${res.status}`)
    return (await res.json() as { data: T; pagination?: unknown }) as unknown as T
  }
}
type Call = ReturnType<typeof cfClient>

interface CfMod {
  id?: unknown; slug?: unknown; name?: unknown; summary?: unknown; downloadCount?: unknown; thumbsUpCount?: unknown
  logo?: { thumbnailUrl?: unknown } | null; authors?: { name?: unknown }[]; categories?: { name?: unknown }[]
  dateModified?: unknown; classId?: unknown; allowModDistribution?: unknown
  latestFilesIndexes?: { modLoader?: unknown }[]
}
interface CfFile {
  id?: unknown; modId?: unknown; fileName?: unknown; fileLength?: unknown; downloadUrl?: unknown
  releaseType?: unknown; isAvailable?: unknown; isServerPack?: unknown; hashes?: { value?: unknown; algo?: unknown }[]
  dependencies?: { modId?: unknown; relationType?: unknown }[]
}

const str = (v: unknown, max = 300) => typeof v === 'string' ? v.slice(0, max) : ''
const typeOf = (classId: unknown) => Object.keys(CF_CLASS).find((k) => CF_CLASS[k] === classId) ?? 'mod'

/** Карточка в том же виде, что у Modrinth (SearchHit). id — «cf:<номер>». */
export function cfHit(m: CfMod) {
  const loaders = [...new Set((m.latestFilesIndexes ?? []).map((f) => CF_LOADER_NAME[Number(f?.modLoader)]).filter(Boolean))]
  return {
    project_id: 'cf:' + Number(m.id),
    slug: str(m.slug, 120),
    title: str(m.name, 120),
    description: str(m.summary, 400),
    author: str(m.authors?.[0]?.name, 80),
    downloads: Number(m.downloadCount) || 0,
    follows: Number(m.thumbsUpCount) || 0,
    icon_url: typeof m.logo?.thumbnailUrl === 'string' && m.logo.thumbnailUrl.startsWith('https://') ? m.logo.thumbnailUrl : null,
    project_type: typeOf(m.classId),
    categories: [...loaders, ...(m.categories ?? []).map((c) => str(c?.name, 60)).filter(Boolean)].slice(0, 12),
    date_modified: str(m.dateModified, 40),
    source: 'curseforge',
    distribution: m.allowModDistribution !== false,
  }
}

export interface CfSearch { type: string; query: string; gameVersion?: string; loader?: string; sort?: string; offset: number; category?: number }

export async function cfSearch(call: Call, p: CfSearch) {
  const classId = CF_CLASS[p.type]
  if (!classId) throw new CfError('Неверный раздел')
  const q = new URLSearchParams({
    gameId: String(GAME), classId: String(classId), index: String(p.offset), pageSize: '20',
    sortField: String(SORT[p.sort ?? ''] ?? 2), sortOrder: 'desc',
  })
  if (p.query) q.set('searchFilter', p.query)
  if (p.gameVersion) q.set('gameVersion', p.gameVersion)
  if (p.loader && CF_LOADER[p.loader] && p.type === 'mod') q.set('modLoaderType', String(CF_LOADER[p.loader]))
  if (p.category) q.set('categoryId', String(p.category))
  const r = await call<{ data: CfMod[]; pagination?: { totalCount?: number } }>('/mods/search?' + q)
  // CurseForge отдаёт не дальше 10 000 позиций
  return { hits: (r.data ?? []).map(cfHit), offset: p.offset, limit: 20, total_hits: Math.min(10_000 - 20, Number(r.pagination?.totalCount) || 0) }
}

export async function cfCategories(call: Call, type: string) {
  const classId = CF_CLASS[type]
  if (!classId) throw new CfError('Неверный раздел')
  const r = await call<{ data: { id?: unknown; name?: unknown; classId?: unknown; isClass?: unknown }[] }>(`/categories?gameId=${GAME}&classId=${classId}`)
  return (r.data ?? []).filter((c) => !c.isClass && Number.isInteger(c.id)).map((c) => ({ id: c.id as number, name: str(c.name, 60) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export interface CfPicked { modId: number; fileId: number; title: string; fileName: string; size: number; sha1: string; url: string; type: string }

/** В ссылках CurseForge бывают пробелы из имени файла */
const cdnUrl = (u: unknown) => (typeof u === 'string' ? u.replace(/ /g, '%20') : u)

function usable(f: CfFile) {
  f.downloadUrl = cdnUrl(f.downloadUrl)
  const sha1 = f.hashes?.find((h) => h?.algo === 1)?.value
  return f.isAvailable !== false && trustedCfFile(f.downloadUrl) && Number.isInteger(f.fileLength) &&
    typeof sha1 === 'string' && /^[0-9a-f]{40}$/i.test(sha1)
}
const sha1Of = (f: CfFile) => String(f.hashes!.find((h) => h?.algo === 1)!.value).toLowerCase()

/**
 * Файл проекта под версию игры (и загрузчик — для модов) и его обязательные зависимости.
 * game не задан — самая новая версия без учёта игры (переключатель «Все версии»).
 */
export async function cfResolve(call: Call, root: number, opts: { game?: string; loader?: string }): Promise<CfPicked[]> {
  const queue = [root]
  const picked = new Map<number, Omit<CfPicked, 'title' | 'type'>>()
  const info = new Map<number, CfMod>()
  while (queue.length) {
    const modId = queue.shift()!
    if (picked.has(modId)) continue
    if (picked.size >= MAX_TREE) throw new CfError('Слишком много зависимостей')
    const mod = (await call<{ data: CfMod }>(`/mods/${modId}`)).data
    info.set(modId, mod)
    const type = typeOf(mod.classId)
    const q = new URLSearchParams({ pageSize: '50' })
    if (opts.game) q.set('gameVersion', opts.game)
    if (type === 'mod' && opts.loader && CF_LOADER[opts.loader]) q.set('modLoaderType', String(CF_LOADER[opts.loader]))
    const files = (await call<{ data: CfFile[] }>(`/mods/${modId}/files?` + q)).data ?? []
    // Серверный пакет модпака не содержит manifest.json: лаунчер ставит только клиентский архив
    const ok = files.filter((f) => usable(f) && !(type === 'modpack' && f.isServerPack === true))
    // Стабильная версия, если есть; иначе самая новая. Ответ CurseForge отсортирован по дате.
    const file = ok.find((f) => f.releaseType === 1) ?? ok[0]
    if (!file) {
      const name = str(mod.name, 80) || 'Проект'
      if (files.length && !files.some((f) => trustedCfFile(cdnUrl(f.downloadUrl)))) throw new CfError(`${name}: автор запретил скачивание в сторонних лаунчерах. Скачайте с сайта CurseForge`)
      throw new CfError(`${name}: нет версии${opts.game ? ' для Minecraft ' + opts.game : ''}`)
    }
    picked.set(modId, { modId, fileId: Number(file.id) || 0, fileName: str(file.fileName, 200), size: file.fileLength as number, sha1: sha1Of(file), url: file.downloadUrl as string })
    for (const dep of file.dependencies ?? []) {
      // 3 — обязательная зависимость
      if (dep?.relationType === 3 && Number.isInteger(dep.modId) && !picked.has(dep.modId as number)) queue.push(dep.modId as number)
    }
  }
  return [...picked.values()].map((f) => ({ ...f, title: str(info.get(f.modId)?.name, 120) || f.fileName, type: typeOf(info.get(f.modId)?.classId) }))
}

/** Файлы модпака по номерам из manifest.json. url: null — автор запретил раздачу, такой файл ставится вручную. */
export async function cfFiles(call: Call, fileIds: number[]) {
  if (!fileIds.length || fileIds.length > 200 || !fileIds.every((n) => Number.isInteger(n) && n > 0)) throw new CfError('Неверный список файлов')
  const files: CfFile[] = []
  files.push(...((await call<{ data: CfFile[] }>('/mods/files', { fileIds })).data ?? []))
  const modIds = [...new Set(files.map((f) => Number(f.modId)).filter(Number.isInteger))]
  const mods: CfMod[] = []
  if (modIds.length) mods.push(...((await call<{ data: CfMod[] }>('/mods', { modIds })).data ?? []))
  const byId = new Map(mods.map((m) => [Number(m.id), m]))
  return files.map((f) => {
    const mod = byId.get(Number(f.modId))
    return {
      fileId: Number(f.id), modId: Number(f.modId), title: str(mod?.name, 120) || str(f.fileName, 120),
      fileName: str(f.fileName, 200), size: Number(f.fileLength) || 0,
      sha1: usable(f) ? sha1Of(f) : null, url: usable(f) ? f.downloadUrl as string : null,
      type: typeOf(mod?.classId),
    }
  })
}
