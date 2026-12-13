/**
 * 3D-модели косметики, которые админы загружают из лаунчера (вкладка «Админ» → «3D-модели»).
 *
 * Лаунчер сам переводит .glb/.gltf в формат меш-косметики (как tools/cosmetics-import) и
 * присылает готовые файлы. Сервер их проверяет и кладёт в KV:
 *   models:index                 → [StoredModel]     список загруженных предметов
 *   models:file:u_<id>/<имя>     → mesh-JSON или PNG
 * Файлы отдаются по GET /cosmetics/u_<id>/<имя> — так же, как встроенные модели из assets/,
 * поэтому мод, лаунчер и сайт рисуют их без изменений. В именах — номер загрузки (rev), чтобы
 * новая версия не путалась со старой в кешах и в текстурах, уже зарегистрированных игрой.
 *
 * Админские действия (POST /api/admin/<действие>, см. admin-routes.ts):
 *   models                                → {items: [StoredModel]}
 *   models/save {id, name, slot, spot?, price, parts, files} → {items}
 *       parts — [{bone, pivot, rot?, anim?, file}], file — имя mesh-файла из files;
 *       files — {"mesh.json": {...}, "tex0.png": "<base64>"}
 *   models/delete {id}                    → {items}
 *
 * 3D-модельер (роль из вкладки «Админ» → «Админы») загружает только черновики: их нет в магазине,
 * в каталоге они видны только моду в игре, надеть черновик может только автор (models/wear).
 * Готовый черновик модельер отправляет на рассмотрение (models/submit), админ одобряет
 * (models/approve — предмет уходит в магазин, автору выдаётся бесплатно) или отклоняет с
 * комментарием (models/reject). Модельер видит и меняет только свои черновики.
 *
 * Админ тоже может сохранить модель черновиком (models/save {draft: true}, ROADMAP 5): её нет в магазине,
 * примерить может только он; «Опубликовать» (models/publish) — сразу в магазин, без рассмотрения.
 */
import { BASE_CATALOG, CATALOG, DEFAULT_RETIRED, removedList, retiredList, setCustomItems, setRemoved, setRetired, type CustomItem, type MeshPart } from './cosmetics.ts'

export interface ModelsEnv {
  SKINS: KVNamespace
}

/** Что хранится о загруженной модели: предмет каталога + служебное */
export interface StoredModel extends CustomItem {
  rev: number
  files: string[]
  by: string
  at: number
  /** Черновик модельера и где он сейчас; нет — опубликован (в магазине) */
  status?: ModelStatus
  /** Почему админ отклонил */
  note?: string
  /** Сделана по личному заказу (orders.ts); exclusive — её никому больше не выдают и не продают */
  own?: 'order' | 'exclusive'
  orderId?: string
}

export type ModelStatus = 'draft' | 'review' | 'rejected'

/** Кто действует: админ/владелец (staff) или 3D-модельер */
export interface ModelActor {
  nick: string
  staff: boolean
}

export class ModelError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

const INDEX_KEY = 'models:index'
const RETIRED_KEY = 'retired'
const REMOVED_KEY = 'removed'
const FILE_PREFIX = 'models:file:'
const BONES = ['head', 'body', 'left_arm', 'right_arm'] as const
const ANIMS = ['flap_left', 'flap_right', 'sway', 'spin'] as const
const SLOTS = ['head', 'face', 'back', 'tail', 'float']
const SPOTS = ['hat', 'ears', 'eyes', 'mouth', 'above', 'back', 'tail']
const MAX_PARTS = 4
const MAX_TEXTURES = 8
const MAX_TRIANGLES = 6000
const MAX_PNG = 1024 * 1024
const MAX_TOTAL = 4 * 1024 * 1024
const MAX_MODELS = 100
/** Черновиков у одного модельера */
const MAX_DRAFTS = 10
/** Как часто сервер перечитывает список из KV (другие копии Worker'а могли его поменять) */
const REFRESH_MS = 30_000

export const dirOf = (id: string) => `u_${id}`

// ── Каталог ─────────────────────────────────────────────────────────────────────

let cache: { at: number; raw: string | null } = { at: 0, raw: null }

async function readIndex(env: ModelsEnv): Promise<StoredModel[]> {
  const raw = await env.SKINS.get(INDEX_KEY)
  apply(raw)
  return parse(raw)
}

function parse(raw: string | null): StoredModel[] {
  if (!raw) return []
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

function readList(raw: string | null): string[] | null {
  try {
    const list = raw === null ? null : JSON.parse(raw)
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : null
  } catch {
    return null
  }
}
function applyRetired(raw: string | null) {
  if (raw === null) return setRetired(DEFAULT_RETIRED)
  const list = readList(raw)
  if (list) setRetired(list)
}
function applyRemoved(raw: string | null) {
  setRemoved(readList(raw) ?? [])
}

export type ItemState = 'sale' | 'retired' | 'removed'
const STATES: ItemState[] = ['sale', 'retired', 'removed']

/** Что сейчас с предметами: сняты с продажи и убраны полностью (для админки) */
export async function itemStates(env: ModelsEnv) {
  const [retired, removed] = await Promise.all([env.SKINS.get(RETIRED_KEY), env.SKINS.get(REMOVED_KEY)])
  applyRetired(retired)
  applyRemoved(removed)
  return withNames({ retired: retiredList(), removed: removedList() })
}

/** Названия и цены — убранных в каталоге для лаунчера уже нет, а админке их надо показать */
function withNames(s: { retired: string[]; removed: string[] }) {
  const items = [...s.retired, ...s.removed].map((id) => CATALOG.find((c) => c.id === id)).filter((c) => !!c)
  return { ...s, items: items.map((c) => ({ id: c.id, name: c.name, price: c.price })) }
}

/**
 * Админ: предмет в продаже, снят с продажи (у купивших остаётся) или убран полностью (нет ни у кого,
 * покупки помнятся — вернуть можно в любой момент)
 */
export async function setItemState(env: ModelsEnv, id: unknown, state: unknown) {
  const item = typeof id === 'string' ? CATALOG.find((c) => c.id === id) : undefined
  if (!item || item.draft) throw new ModelError('Нет такого предмета')
  if (!STATES.includes(state as ItemState)) throw new ModelError('Состояние: в продаже, снят с продажи или убран')
  if (state === 'sale' && (await exclusiveIds(env)).has(item.id)) throw new ModelError('Это эксклюзивный личный заказ — продавать его нельзя')
  const now = await itemStates(env)
  const retired = new Set(now.retired)
  const removed = new Set(now.removed)
  retired.delete(item.id)
  removed.delete(item.id)
  if (state === 'retired') retired.add(item.id)
  if (state === 'removed') removed.add(item.id)
  await Promise.all([env.SKINS.put(RETIRED_KEY, JSON.stringify([...retired])), env.SKINS.put(REMOVED_KEY, JSON.stringify([...removed]))])
  setRetired([...retired])
  setRemoved([...removed])
  return withNames({ retired: [...retired], removed: [...removed] })
}

function apply(raw: string | null) {
  if (raw !== cache.raw) setCustomItems(parse(raw).map(toItem))
  cache = { at: Date.now(), raw }
}

const toItem = (m: StoredModel): CustomItem => ({
  id: m.id,
  name: m.name,
  slot: m.slot,
  ...(m.spot !== undefined && { spot: m.spot }),
  price: m.price,
  meshes: m.meshes,
  ...(m.status && { draft: true, author: m.author ?? '' }),
})

/** Подтянуть загруженные модели в каталог (не чаще раза в REFRESH_MS). Зовётся перед запросами API */
export async function syncCatalog(env: ModelsEnv) {
  if (Date.now() - cache.at < REFRESH_MS) return
  try {
    const [raw, retired, removed] = await Promise.all([env.SKINS.get(INDEX_KEY), env.SKINS.get(RETIRED_KEY), env.SKINS.get(REMOVED_KEY)])
    applyRetired(retired)
    applyRemoved(removed)
    apply(raw)
  } catch (e) {
    console.error('Загруженные модели недоступны', e)
    cache = { ...cache, at: Date.now() }
  }
}

// ── Файлы ───────────────────────────────────────────────────────────────────────

const FILE_RE = /^\/cosmetics\/(u_[a-z_]{2,30})\/([a-z0-9_-]{1,32}\.(?:json|png))$/

/** GET /cosmetics/u_<id>/<имя> — файл загруженной модели; null — путь не наш */
export async function serveModelFile(request: Request, env: ModelsEnv, path: string): Promise<Response | null> {
  const m = FILE_RE.exec(path)
  if (!m || (request.method !== 'GET' && request.method !== 'HEAD')) return null
  const body = await env.SKINS.get(FILE_PREFIX + m[1] + '/' + m[2], 'arrayBuffer')
  const headers = {
    'access-control-allow-origin': '*',
    'content-type': m[2].endsWith('.png') ? 'image/png' : 'application/json; charset=utf-8',
    // Имена с номером загрузки — содержимое под именем не меняется
    'cache-control': body ? 'public, max-age=86400' : 'no-store',
  }
  if (!body) return new Response('not found', { status: 404, headers })
  return new Response(request.method === 'HEAD' ? null : body, { headers })
}

// ── Проверка присланного ────────────────────────────────────────────────────────

const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
const vec3 = (v: unknown, what: string, limit: number): [number, number, number] => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => num(x) && Math.abs(x) <= limit)) {
    throw new ModelError(`${what}: три числа, не больше ${limit} по модулю`)
  }
  return v.map((x) => Math.round(x * 1000) / 1000) as [number, number, number]
}

function decodeBase64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Сетка в формате мода: {format: 1, textures, groups: [{texture, v, i}]} — проверка и пересборка */
function cleanMesh(raw: unknown, textureNames: Map<string, string>, file: string) {
  const m = raw as { format?: unknown; textures?: unknown; groups?: unknown }
  if (!m || typeof m !== 'object' || m.format !== 1) throw new ModelError(`${file}: не та версия формата модели`)
  const textures = Array.isArray(m.textures) ? m.textures : []
  if (textures.length > MAX_TEXTURES) throw new ModelError(`${file}: слишком много текстур`)
  const renamed = textures.map((t) => {
    const name = typeof t === 'string' ? textureNames.get(t) : undefined
    if (!name) throw new ModelError(`${file}: нет файла текстуры ${String(t)}`)
    return name
  })
  if (!Array.isArray(m.groups) || !m.groups.length) throw new ModelError(`${file}: пустая модель`)
  let triangles = 0
  const groups = m.groups.map((g: { texture?: unknown; v?: unknown; i?: unknown }) => {
    if (!g || !Array.isArray(g.v) || !Array.isArray(g.i)) throw new ModelError(`${file}: повреждённая сетка`)
    const v = g.v
    const i = g.i
    if (v.length % 11 !== 0 || !v.every(num)) throw new ModelError(`${file}: повреждённые вершины`)
    const n = v.length / 11
    if (i.length % 3 !== 0 || !i.every((x) => Number.isInteger(x) && x >= 0 && x < n)) {
      throw new ModelError(`${file}: повреждённые треугольники`)
    }
    // Точки — в пикселях модели Minecraft от точки опоры: больше 64 — явно ошибка масштаба
    for (let k = 0; k < v.length; k += 11) {
      if (Math.abs(v[k]) > 64 || Math.abs(v[k + 1]) > 64 || Math.abs(v[k + 2]) > 64) {
        throw new ModelError(`${file}: модель слишком большая — уменьшите размер`)
      }
    }
    triangles += i.length / 3
    const texture = Number.isInteger(g.texture) && (g.texture as number) >= 0 && (g.texture as number) < renamed.length ? g.texture : -1
    return { texture, v, i }
  })
  if (triangles > MAX_TRIANGLES) throw new ModelError(`${file}: ${triangles} треугольников, можно до ${MAX_TRIANGLES}`)
  return { format: 1, triangles, textures: renamed, groups }
}

interface Prepared {
  model: StoredModel
  files: Map<string, string | Uint8Array>
}

/** Проверить присланное админом и разложить по файлам с именами этой загрузки */
export function prepareModel(body: Record<string, unknown>, prev: StoredModel | undefined, by: string): Prepared {
  const id = typeof body.id === 'string' ? body.id.trim() : ''
  if (!/^[a-z_]{2,30}$/.test(id)) throw new ModelError('id: 2–30 символов, строчная латиница и _')
  const base = BASE_CATALOG.find((c) => c.id === id)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!base && !name) throw new ModelError('Укажите название предмета')
  if (name.length > 40) throw new ModelError('Название — до 40 символов')
  const slot = typeof body.slot === 'string' && SLOTS.includes(body.slot) ? body.slot : (base?.slot ?? '')
  if (!slot) throw new ModelError(`Слот: ${SLOTS.join(', ')}`)
  const price = Number(body.price)
  if (!Number.isInteger(price) || price < 0 || price > 10000) throw new ModelError('Цена — целое число рублей от 0 до 10000')
  let spot: string | undefined
  if (typeof body.spot === 'string') {
    if (body.spot && !SPOTS.includes(body.spot)) throw new ModelError(`Место: ${SPOTS.join(', ')} или пусто`)
    spot = body.spot
  }

  const rev = (prev?.rev ?? 0) + 1
  const dir = dirOf(id)
  const files = new Map<string, string | Uint8Array>()
  const sent = (body.files ?? {}) as Record<string, unknown>
  if (typeof sent !== 'object' || Array.isArray(sent)) throw new ModelError('Нет файлов модели')
  let total = 0

  // Текстуры: tex<k>.png → tex<номер загрузки по кругу * 10 + k>.png (мод принимает tex + до 3 цифр)
  const textureNames = new Map<string, string>()
  for (const [file, data] of Object.entries(sent)) {
    const t = /^tex(\d)\.png$/.exec(file)
    if (!t) continue
    if (typeof data !== 'string') throw new ModelError(`${file}: ждали PNG в base64`)
    let bytes: Uint8Array
    try {
      bytes = decodeBase64(data)
    } catch {
      throw new ModelError(`${file}: повреждённый base64`)
    }
    if (bytes.length > MAX_PNG || !PNG_SIGNATURE.every((b, k) => bytes[k] === b)) throw new ModelError(`${file}: не PNG или больше 1 МБ`)
    total += bytes.length
    const renamed = `tex${(rev % 100) * 10 + Number(t[1])}.png`
    textureNames.set(file, renamed)
    files.set(renamed, bytes)
  }

  const parts = Array.isArray(body.parts) ? body.parts : []
  if (!parts.length || parts.length > MAX_PARTS) throw new ModelError(`Деталей модели: от 1 до ${MAX_PARTS}`)
  const meshes: MeshPart[] = parts.map((raw, k) => {
    const p = (raw ?? {}) as Record<string, unknown>
    const bone = BONES.find((b) => b === p.bone)
    if (!bone) throw new ModelError(`Кость: ${BONES.join(', ')}`)
    const anim = p.anim ? ANIMS.find((a) => a === p.anim) : undefined
    if (p.anim && !anim) throw new ModelError(`Анимация: ${ANIMS.join(', ')}`)
    const file = typeof p.file === 'string' ? p.file : ''
    if (!/^mesh(-left|-right)?\.json$/.test(file) || !(file in sent)) throw new ModelError(`Деталь ${k + 1}: нет файла модели`)
    const mesh = cleanMesh(sent[file], textureNames, file)
    const text = JSON.stringify(mesh)
    total += text.length
    const renamed = `m${rev}${file.slice('mesh'.length)}`
    files.set(renamed, text)
    return {
      bone,
      pivot: vec3(p.pivot ?? [0, 0, 0], 'Точка опоры', 32),
      ...(p.rot !== undefined && { rot: vec3(p.rot, 'Поворот', 7) }),
      ...(anim && { anim }),
      mesh: `cosmetics/${dir}/${renamed}`,
    }
  })
  if (total > MAX_TOTAL) throw new ModelError('Модель вместе с текстурами больше 4 МБ — уменьшите текстуры или треугольники')

  const model: StoredModel = {
    id,
    name: name || base!.name,
    slot,
    ...(spot !== undefined && { spot }),
    price,
    meshes,
    rev,
    files: [...files.keys()],
    by,
    at: Date.now(),
  }
  return { model, files }
}

// ── Действия админки ────────────────────────────────────────────────────────────

async function writeIndex(env: ModelsEnv, next: StoredModel[]) {
  const raw = JSON.stringify(next)
  await env.SKINS.put(INDEX_KEY, raw)
  apply(raw)
}

const STAFF: ModelActor = { nick: '', staff: true }

const mine = (m: StoredModel, actor: ModelActor) => !!m.status && m.author === actor.nick.toLowerCase()

/** Модель, которую этот человек может менять: админ — любую, модельер — свой черновик */
async function editable(env: ModelsEnv, id: unknown, actor: ModelActor) {
  const list = await readIndex(env)
  const model = list.find((m) => m.id === id)
  if (!model || (!actor.staff && !mine(model, actor))) throw new ModelError('Такой модели нет', 404)
  return { list, model }
}

/** Список загруженных моделей: админу — все, модельеру — свои черновики */
/** Опубликованные модели: автор и цена — для процента модельеру с продаж (makers.ts) */
export async function modelAuthors(env: ModelsEnv): Promise<{ authors: Record<string, string>; prices: Record<string, number> }> {
  const authors: Record<string, string> = {}
  const prices: Record<string, number> = {}
  for (const m of await readIndex(env)) {
    if (m.status) continue
    prices[m.id] = m.price
    if (m.author) authors[m.id] = m.author
  }
  return { authors, prices }
}

export async function listModels(env: ModelsEnv, actor: ModelActor = STAFF) {
  const items = await readIndex(env)
  return { items: actor.staff ? items : items.filter((m) => mine(m, actor)) }
}

/** Сохранить модель (новую или новую версию): файлы, потом список, потом удалить старые файлы */
export async function saveModel(env: ModelsEnv, body: Record<string, unknown>, actor: ModelActor | string) {
  const who: ModelActor = typeof actor === 'string' ? { nick: actor, staff: true } : actor
  const me = who.nick.toLowerCase()
  const list = await readIndex(env)
  const prev = list.find((m) => m.id === body.id)
  if (!who.staff) {
    if (prev && !prev.status) throw new ModelError('Предмет с таким id уже в магазине — выберите другой id', 409)
    if (prev && prev.author !== me) throw new ModelError('Этот id уже занят другим модельером — выберите другой', 409)
    if (!prev && BASE_CATALOG.some((c) => c.id === body.id)) throw new ModelError('Этот id занят встроенным предметом — выберите другой', 409)
    if (!prev && list.filter((m) => m.status && m.author === me).length >= MAX_DRAFTS) {
      throw new ModelError(`У вас уже ${MAX_DRAFTS} черновиков — удалите ненужные`)
    }
  }
  if (!prev && list.length >= MAX_MODELS) throw new ModelError(`Загружено уже ${MAX_MODELS} моделей — удалите ненужные`)
  const { model, files } = prepareModel(body, prev, who.nick)
  if (prev?.own) Object.assign(model, { own: prev.own, orderId: prev.orderId })
  if (!who.staff) {
    // Изменённый черновик заново ждёт отправки на рассмотрение
    model.status = 'draft'
    model.author = me
  } else if (prev?.status) {
    // Админ поправил черновик — он остаётся черновиком того же автора
    model.status = prev.status
    model.author = prev.author
    if (prev.note) model.note = prev.note
  } else if (body.draft === true) {
    // Админ сохраняет новую модель черновиком: в магазине её нет, пока не опубликует
    if (prev) throw new ModelError('Эта модель уже в магазине — чтобы спрятать её, снимите с продажи')
    model.status = 'draft'
    model.author = me
  }
  const dir = dirOf(model.id)
  for (const [name, data] of files) await env.SKINS.put(`${FILE_PREFIX}${dir}/${name}`, data)
  await writeIndex(env, [...list.filter((m) => m.id !== model.id), model])
  for (const name of prev?.files ?? []) {
    if (!files.has(name)) await env.SKINS.delete(`${FILE_PREFIX}${dir}/${name}`)
  }
  return listModels(env, who)
}

/** Удалить модель: новый предмет пропадает из каталога, у встроенного возвращается прежняя модель */
export async function deleteModel(env: ModelsEnv, id: unknown, actor: ModelActor = STAFF) {
  const { list, model: prev } = await editable(env, id, actor)
  await writeIndex(
    env,
    list.filter((m) => m.id !== id),
  )
  for (const name of prev.files) await env.SKINS.delete(`${FILE_PREFIX}${dirOf(prev.id)}/${name}`)
  return listModels(env, actor)
}

/** Модельер: отправить черновик на рассмотрение */
export async function submitModel(env: ModelsEnv, id: unknown, actor: ModelActor) {
  const { list, model } = await editable(env, id, actor)
  if (!model.status) throw new ModelError('Эта модель уже в магазине')
  if (model.status === 'review') throw new ModelError('Модель уже на рассмотрении')
  const { note: _note, ...rest } = model
  await writeIndex(
    env,
    list.map((m) => (m.id === model.id ? { ...rest, status: 'review' as const } : m)),
  )
  return listModels(env, actor)
}

/** Админ: одобрить черновик — он уходит в магазин. Название и цену можно поправить */
export async function approveModel(env: ModelsEnv, body: Record<string, unknown>, actor: ModelActor) {
  const { list, model } = await editable(env, body.id, actor)
  if (model.status !== 'review') throw new ModelError('Одобрить можно только модель, отправленную на рассмотрение')
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : model.name
  if (name.length > 40) throw new ModelError('Название — до 40 символов')
  const price = body.price === undefined ? model.price : Number(body.price)
  if (!Number.isInteger(price) || price < 0 || price > 10000) throw new ModelError('Цена — целое число рублей от 0 до 10000')
  const { status: _s, note: _n, ...rest } = model
  await writeIndex(
    env,
    list.map((m) => (m.id === model.id ? { ...rest, name, price } : m)),
  )
  return { ...(await listModels(env, actor)), author: model.author ?? '' }
}

/** Админ: опубликовать свой черновик — сразу в магазин, без рассмотрения (чужой — через «Одобрить») */
export async function publishModel(env: ModelsEnv, id: unknown, actor: ModelActor) {
  if (!actor.staff) throw new ModelError('Опубликовать может только админ', 403)
  const { list, model } = await editable(env, id, actor)
  if (!model.status) throw new ModelError('Эта модель уже в магазине')
  if (model.author !== actor.nick.toLowerCase()) throw new ModelError('Это черновик модельера — одобрите его после рассмотрения')
  const { status: _s, note: _n, ...rest } = model
  await writeIndex(
    env,
    list.map((m) => (m.id === model.id ? rest : m)),
  )
  return listModels(env, actor)
}

/** Эксклюзивные предметы личных заказов: их не выдают и не продают никому, кроме заказчика */
export async function exclusiveIds(env: ModelsEnv): Promise<Set<string>> {
  return new Set((await readIndex(env)).filter((m) => m.own === 'exclusive').map((m) => m.id))
}

/**
 * Личный заказ: черновик выходит из черновиков сразу снятым с продажи — в магазине он не был ни минуты.
 * Повторный вызов с тем же заказом ничего не меняет (на случай сбоя посреди выдачи).
 */
export async function publishForOrder(env: ModelsEnv, id: unknown, order: { id: string; price: number; exclusive: boolean }) {
  const list = await readIndex(env)
  const model = list.find((m) => m.id === id)
  if (!model) throw new ModelError('Такой модели нет', 404)
  if (model.orderId === order.id && !model.status) return model
  if (!model.status) throw new ModelError('Эта модель уже в магазине — под заказ нужен черновик')
  if (BASE_CATALOG.some((c) => c.id === model.id)) throw new ModelError('Это встроенный предмет — под заказ нужна новая модель')
  // Сначала «снят с продажи», потом список: наоборот предмет на миг оказался бы в магазине
  const retired = [...new Set([...(await itemStates(env)).retired, model.id])]
  await env.SKINS.put(RETIRED_KEY, JSON.stringify(retired))
  setRetired(retired)
  const { status: _s, note: _n, ...rest } = model
  const own = order.exclusive ? ('exclusive' as const) : ('order' as const)
  const ready: StoredModel = { ...rest, price: order.price, own, orderId: order.id }
  await writeIndex(
    env,
    list.map((m) => (m.id === model.id ? ready : m)),
  )
  return ready
}

/** Админ: вернуть модель автору с комментарием, что исправить */
export async function rejectModel(env: ModelsEnv, body: Record<string, unknown>, actor: ModelActor) {
  const { list, model } = await editable(env, body.id, actor)
  if (model.status !== 'review') throw new ModelError('Отклонить можно только модель, отправленную на рассмотрение')
  const note = typeof body.note === 'string' ? body.note.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
  if (!note) throw new ModelError('Напишите автору, что исправить')
  await writeIndex(
    env,
    list.map((m) => (m.id === model.id ? { ...model, status: 'rejected' as const, note } : m)),
  )
  return listModels(env, actor)
}

/** Свой черновик модельера — для примерки в игре */
export async function ownDraft(env: ModelsEnv, id: unknown, actor: ModelActor) {
  const { model } = await editable(env, id, actor)
  if (!mine(model, actor)) throw new ModelError('Примерить в игре можно только свой черновик')
  return model
}

/** Аккаунт переименовали — его черновики остаются за ним */
export async function renameAuthor(env: ModelsEnv, from: string, to: string) {
  const a = from.toLowerCase()
  const b = to.toLowerCase()
  const list = await readIndex(env)
  if (a === b || !list.some((m) => m.author === a)) return
  await writeIndex(
    env,
    list.map((m) => (m.author === a ? { ...m, author: b } : m)),
  )
}

/** Только для тестов: забыть кеш списка */
export function resetModelsCache() {
  cache = { at: 0, raw: null }
  setCustomItems([])
}
