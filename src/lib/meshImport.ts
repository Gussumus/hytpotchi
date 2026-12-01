/**
 * Перевод 3D-моделей (.glb / .gltf) в меш-косметику Hytpotchi прямо в лаунчере — для вкладки
 * «Админ» → «3D-модели». Та же математика, что в tools/cosmetics-import/import.mjs:
 * модель упрощается, переводится в координаты модели Minecraft (пиксели, ось Y вниз, лицо в −Z),
 * масштабируется и садится на кость. Результат — файлы mesh*.json + tex*.png, которые сервер
 * раздаёт так же, как встроенные модели.
 *
 * Формат mesh.json: { format: 1, textures: ["tex0.png"], groups: [{ texture: 0 | -1, v, i }] },
 * v — по 11 чисел на вершину: x y z, u v, nx ny nz, r g b; i — треугольники.
 */
import { WebIO, type Document, type Node as GltfNode, type Texture, type TextureInfo } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer'
import type { CosmeticMesh, CosmeticMeshPart } from './types'

type V3 = [number, number, number]
export type Bone = 'head' | 'body' | 'left_arm' | 'right_arm'
export type Anim = '' | 'flap_left' | 'flap_right' | 'sway' | 'spin'

export interface ImportSettings {
  bone: Bone
  /** Поворот модели в градусах до посадки — если смотрит не туда */
  rotate: V3
  /** Размер: габарит по оси в пикселях или просто множитель (scale) */
  fit: { axis: 'x' | 'y' | 'z' | 'max' | 'scale'; size: number }
  /** Какая точка габарита садится на кость, доли [x, y, z] */
  anchor: V3
  /** Куда она садится: пиксели модели Minecraft (Y вниз, лицо в −Z). Макушка — [0, −8, 0] */
  at: V3
  anim: Anim
  /** Разрезать на левую и правую половины — крылья машут */
  split: boolean
  maxTriangles: number
  textureSize: number
  /** Узлы сцены, которые не брать (например, персонаж, на котором модель показана) */
  excludeNodes: string[]
}

export const DEFAULT_SETTINGS: ImportSettings = {
  bone: 'head',
  rotate: [0, 0, 0],
  fit: { axis: 'max', size: 10 },
  anchor: [0.5, 1, 0.5],
  at: [0, -8, 0],
  anim: '',
  split: false,
  maxTriangles: 2500,
  textureSize: 256,
  excludeNodes: [],
}

interface Vert {
  p: V3
  n: V3 | null
  uv: [number, number]
  c: V3
}

/** Кусок сетки одного узла с одним материалом */
interface Prim {
  node: string
  key: unknown
  image: Uint8Array | null
  mime: string
  alpha: string
  verts: Vert[]
  idx: number[]
}

export interface LoadedModel {
  name: string
  nodes: { path: string; triangles: number }[]
  prims: Prim[]
}

export interface ImportResult {
  /** Файлы для сервера: mesh*.json — объект, tex*.png — base64 */
  files: Record<string, unknown>
  /** Детали для каталога (file — имя mesh-файла из files) */
  parts: { bone: Bone; pivot: V3; anim?: Exclude<Anim, ''>; file: string }[]
  /** Для предпросмотра: детали как в каталоге и загрузчик их файлов */
  preview: { meshes: CosmeticMeshPart[]; load: (path: string) => Promise<{ mesh: CosmeticMesh; textures: string[] }> }
  triangles: { before: number; after: number }
  /** Размер в пикселях модели Minecraft (голова — 8 × 8 × 8) */
  size: V3
  bytes: number
}

const PREVIEW_DIR = 'cosmetics/preview_model/'

/** Расширения glTF, которые читаем (только нужные методы) */
interface SpecGloss {
  getDiffuseTextureInfo(): TextureInfo | null
  getDiffuseTexture(): Texture | null
  getDiffuseFactor(): number[]
}
interface TextureTransform {
  getOffset(): number[]
  getScale(): number[]
  getRotation(): number
}

// ── Математика ──────────────────────────────────────────────────────────────────

function mul3(a: number[], b: number[]) {
  const r: number[] = Array.from({ length: 9 }, () => 0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]
  return r
}

/** Матрица поворота 3×3 (строки) по углам в градусах: X, потом Y, потом Z */
function rotation([ax, ay, az]: V3) {
  const [x, y, z] = [ax, ay, az].map((d) => (d * Math.PI) / 180)
  const rx = [1, 0, 0, 0, Math.cos(x), -Math.sin(x), 0, Math.sin(x), Math.cos(x)]
  const ry = [Math.cos(y), 0, Math.sin(y), 0, 1, 0, -Math.sin(y), 0, Math.cos(y)]
  const rz = [Math.cos(z), -Math.sin(z), 0, Math.sin(z), Math.cos(z), 0, 0, 0, 1]
  return mul3(rz, mul3(ry, rx))
}

const apply3 = (m: number[], [x, y, z]: V3): V3 => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z]

/** Точка через матрицу glTF 4×4 (по столбцам) */
const applyMat4 = (m: ArrayLike<number>, [x, y, z]: V3): V3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
]

/** Матрица нормалей (обратная транспонированная к 3×3 части), строками */
function normalMatrix(m: ArrayLike<number>) {
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]]
  const c0 = a4 * a8 - a5 * a7
  const c1 = a5 * a6 - a3 * a8
  const c2 = a3 * a7 - a4 * a6
  const det = a0 * c0 + a1 * c1 + a2 * c2 || 1
  return [
    c0 / det, c1 / det, c2 / det,
    (a2 * a7 - a1 * a8) / det, (a0 * a8 - a2 * a6) / det, (a1 * a6 - a0 * a7) / det,
    (a1 * a5 - a2 * a4) / det, (a2 * a3 - a0 * a5) / det, (a0 * a4 - a1 * a3) / det,
  ]
}

const norm = ([x, y, z]: V3): V3 => {
  const l = Math.hypot(x, y, z) || 1
  return [x / l, y / l, z / l]
}

const round = (v: number, d: number) => Math.round(v * d) / d || 0

// ── Чтение модели ───────────────────────────────────────────────────────────────

let ready: Promise<unknown> | null = null
const libs = () => (ready ??= Promise.all([MeshoptDecoder.ready, MeshoptSimplifier.ready]))

/**
 * Прочитать модель. Можно выбрать один .glb или .gltf вместе с его .bin и картинками.
 * Все треугольники — в мировых координатах glTF, по узлам и материалам.
 */
export async function loadModel(files: File[]): Promise<LoadedModel> {
  await libs()
  const main = files.find((f) => /\.glb$/i.test(f.name)) ?? files.find((f) => /\.gltf$/i.test(f.name))
  if (!main) throw new Error('Выберите файл .glb или .gltf (из Blockbench: File → Export → glTF)')
  const io = new WebIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
  let doc: Document
  try {
    if (/\.glb$/i.test(main.name)) {
      doc = await io.readBinary(new Uint8Array(await main.arrayBuffer()))
    } else {
      const json = JSON.parse(await main.text())
      // Файлы, на которые ссылается .gltf (часто в подпапке textures/), ищем по имени без папки
      const resources: Record<string, Uint8Array<ArrayBuffer>> = {}
      const byName = new Map(files.filter((f) => f !== main).map((f) => [f.name.toLowerCase(), f]))
      const uris = [...(json.buffers ?? []), ...(json.images ?? [])].map((x: { uri?: string }) => x.uri).filter((u): u is string => !!u && !u.startsWith('data:'))
      for (const uri of uris) {
        const f = byName.get(decodeURIComponent(uri).split('/').pop()!.toLowerCase())
        if (f) resources[uri] = new Uint8Array(await f.arrayBuffer())
      }
      const missing = uris.filter((u) => !resources[u])
      if (missing.length) throw new Error(`Не хватает файлов модели: ${missing.map((u) => u.split('/').pop()).join(', ')} — выберите их вместе с .gltf или возьмите .glb`)
      doc = await io.readJSON({ json, resources })
    }
  } catch (e) {
    const msg = (e as Error).message ?? String(e)
    if (msg.startsWith('Не хватает файлов')) throw e
    if (/draco/i.test(msg)) throw new Error('Модель сжата Draco — сохраните её без сжатия')
    if (/resource|uri|\.bin/i.test(msg)) throw new Error('Не хватает файлов модели: выберите .gltf вместе с .bin и текстурами или возьмите .glb')
    throw new Error(`Не удалось прочитать модель: ${msg}`)
  }

  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  if (!scene) throw new Error('В модели нет сцены')
  const prims: Prim[] = []
  const nodes = new Map<string, number>()
  const pathOf = (node: GltfNode) => {
    const names: string[] = []
    for (let n: GltfNode | null = node; n; n = n.getParentNode()) names.unshift(n.getName() || '?')
    return names.join('/')
  }

  scene.traverse((node) => {
    const mesh = node.getMesh()
    if (!mesh) return
    let path = pathOf(node)
    // Одинаковые имена у разных узлов — различаем номером
    if (nodes.has(path)) path += ` #${nodes.size + 1}`
    const world = node.getSkin() ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : node.getWorldMatrix()
    const nmat = normalMatrix(world)
    let triangles = 0
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue // только треугольники
      const pos = prim.getAttribute('POSITION')
      if (!pos) continue
      const mat = prim.getMaterial()
      const sg = mat?.getExtension('KHR_materials_pbrSpecularGlossiness') as unknown as SpecGloss | null
      const texInfo = sg ? sg.getDiffuseTextureInfo() : mat?.getBaseColorTextureInfo()
      const tex = sg ? sg.getDiffuseTexture() : mat?.getBaseColorTexture()
      const factor = (sg ? sg.getDiffuseFactor() : mat?.getBaseColorFactor()) ?? [1, 1, 1, 1]
      const uvAttr = prim.getAttribute(`TEXCOORD_${texInfo?.getTexCoord() ?? 0}`)
      const nAttr = prim.getAttribute('NORMAL')
      const cAttr = prim.getAttribute('COLOR_0')
      const xf = texInfo?.getExtension('KHR_texture_transform') as unknown as TextureTransform | null
      const textured = !!(tex && uvAttr && tex.getImage())
      const p: Prim = {
        node: path,
        key: textured ? tex : `color:${mat?.getName() ?? ''}:${factor.join(',')}`,
        image: textured ? tex!.getImage() : null,
        mime: tex?.getMimeType() ?? 'image/png',
        alpha: mat?.getAlphaMode() ?? 'OPAQUE',
        verts: [],
        idx: [],
      }
      const count = pos.getCount()
      const el: number[] = []
      for (let i = 0; i < count; i++) {
        const pt = applyMat4(world, pos.getElement(i, el).slice(0, 3) as V3)
        const n = nAttr ? norm(apply3(nmat, nAttr.getElement(i, el).slice(0, 3) as V3)) : null
        let uv = (uvAttr ? uvAttr.getElement(i, el).slice(0, 2) : [0, 0]) as [number, number]
        if (xf) {
          const [ox, oy] = xf.getOffset()
          const [sx, sy] = xf.getScale()
          const c = Math.cos(xf.getRotation())
          const s = Math.sin(xf.getRotation())
          const x = uv[0] * sx
          const y = uv[1] * sy
          uv = [c * x + s * y + ox, -s * x + c * y + oy]
        }
        const col = cAttr ? cAttr.getElement(i, el) : [1, 1, 1]
        p.verts.push({ p: pt, n, uv, c: [col[0] * factor[0], col[1] * factor[1], col[2] * factor[2]] })
      }
      const ind = prim.getIndices()
      if (ind) {
        const arr = ind.getArray()!
        for (let i = 0; i < arr.length; i++) p.idx.push(arr[i])
      } else {
        for (let i = 0; i < count; i++) p.idx.push(i)
      }
      if (p.idx.length >= 3) {
        prims.push(p)
        triangles += p.idx.length / 3
      }
    }
    if (triangles) nodes.set(path, (nodes.get(path) ?? 0) + triangles)
  })
  if (!prims.length) throw new Error('В модели нет треугольников')
  return { name: main.name, nodes: [...nodes].map(([path, triangles]) => ({ path, triangles })), prims }
}

/** Габарит модели (по всем узлам) в единицах файла */
export function modelSize(model: LoadedModel): V3 {
  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (const p of model.prims) {
    for (const v of p.verts) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], v.p[k])
        hi[k] = Math.max(hi[k], v.p[k])
      }
    }
  }
  return [0, 1, 2].map((k) => (hi[k] > lo[k] ? hi[k] - lo[k] : 0)) as V3
}

/**
 * Множитель «родного» размера для моделей, сделанных под Minecraft (Blockbench, ItemsAdder):
 * у них 1 единица = 1 блок = 16 пикселей модели игрока. Тогда маленький хвост остаётся маленьким,
 * длинный — длинным, а уши — по размеру головы. null — модель не похожа на Minecraft-модель
 * (получилась бы меньше 2 или больше 24 пикселей) — размер подгоняется под место.
 */
export const MC_SCALE = 16
export function naturalScale(model: LoadedModel): number | null {
  const px = Math.max(...modelSize(model)) * MC_SCALE
  return px >= 2 && px <= 24 ? MC_SCALE : null
}

// ── Сборка предмета ─────────────────────────────────────────────────────────────

interface Group {
  image: Uint8Array | null
  mime: string
  alpha: string
  verts: Vert[]
  idx: number[]
}

/** Склеить куски по материалу (без исключённых узлов); вершины копируются — исходник не меняется */
function mergeGroups(model: LoadedModel, exclude: string[]): Group[] {
  const groups = new Map<unknown, Group>()
  for (const p of model.prims) {
    if (exclude.includes(p.node)) continue
    let g = groups.get(p.key)
    if (!g) {
      g = { image: p.image, mime: p.mime, alpha: p.alpha, verts: [], idx: [] }
      groups.set(p.key, g)
    }
    const base = g.verts.length
    for (const v of p.verts) g.verts.push({ p: [...v.p], n: v.n && [...v.n], uv: [...v.uv], c: [...v.c] })
    for (const i of p.idx) g.idx.push(base + i)
  }
  return [...groups.values()]
}

/** Нормали по граням, где в модели их нет */
function fillNormals(g: Group) {
  if (g.verts.every((v) => v.n)) return
  const acc = g.verts.map(() => [0, 0, 0])
  for (let t = 0; t < g.idx.length; t += 3) {
    const [a, b, c] = [g.idx[t], g.idx[t + 1], g.idx[t + 2]].map((i) => g.verts[i].p)
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    for (const i of [g.idx[t], g.idx[t + 1], g.idx[t + 2]]) for (let k = 0; k < 3; k++) acc[i][k] += n[k]
  }
  g.verts.forEach((v, i) => (v.n ??= norm(acc[i] as V3)))
}

function simplify(groups: Group[], maxTriangles: number) {
  const total = groups.reduce((n, g) => n + g.idx.length / 3, 0)
  if (total <= maxTriangles) return total
  const ratio = maxTriangles / total
  let after = 0
  for (const g of groups) {
    const positions = new Float32Array(g.verts.flatMap((v) => v.p))
    const indices = new Uint32Array(g.idx)
    const target = Math.max(3, Math.floor((indices.length * ratio) / 3) * 3)
    let [out] = MeshoptSimplifier.simplify(indices, positions, 3, target, 0.05, [])
    // Швы текстуры не дают схлопнуть сетку — тогда грубее, без сохранения топологии
    if (out.length > target * 1.3) [out] = MeshoptSimplifier.simplifySloppy(indices, positions, 3, null, target, 0.05)
    g.idx = [...out]
    after += g.idx.length / 3
  }
  return after
}

/** Убрать вершины, на которые больше не ссылаются треугольники */
function compact(g: Group) {
  const map = new Map<number, number>()
  const verts: Vert[] = []
  g.idx = g.idx.map((i) => {
    let j = map.get(i)
    if (j === undefined) {
      j = verts.length
      map.set(i, j)
      verts.push(g.verts[i])
    }
    return j
  })
  g.verts = verts
}

/** Текстура: уменьшить до size по большей стороне (не увеличивать), PNG в base64 */
async function encodeTexture(g: Group, size: number): Promise<string> {
  const bitmap = await createImageBitmap(new Blob([g.image as BlobPart], { type: g.mime }))
  const k = Math.min(1, size / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * k))
  const h = Math.max(1, Math.round(bitmap.height * k))
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()
  if (g.alpha === 'OPAQUE') {
    const data = ctx.getImageData(0, 0, w, h)
    for (let i = 3; i < data.data.length; i += 4) data.data[i] = 255
    ctx.putImageData(data, 0, 0)
  }
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Собрать предмет по настройкам: файлы для сервера и всё для предпросмотра */
export async function buildCosmetic(model: LoadedModel, s: ImportSettings): Promise<ImportResult> {
  await libs()
  const groups = mergeGroups(model, s.excludeNodes).filter((g) => g.idx.length >= 3)
  if (!groups.length) throw new Error('Все узлы модели исключены')
  const before = groups.reduce((n, g) => n + g.idx.length / 3, 0)
  for (const g of groups) fillNormals(g)
  const after = simplify(groups, Math.max(50, Math.min(6000, s.maxTriangles)))
  for (const g of groups) compact(g)

  // glTF (Y вверх, лицо +Z) → Minecraft (Y вниз, лицо −Z): поворот на 180° вокруг X
  const rot = rotation(s.rotate)
  const toMc = ([x, y, z]: V3): V3 => [x, -y, -z]
  for (const g of groups) {
    for (const v of g.verts) {
      v.p = toMc(apply3(rot, v.p))
      v.n = norm(toMc(apply3(rot, v.n!)))
    }
  }

  const lo: V3 = [Infinity, Infinity, Infinity]
  const hi: V3 = [-Infinity, -Infinity, -Infinity]
  for (const g of groups) {
    for (const t of g.idx) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], g.verts[t].p[k])
        hi[k] = Math.max(hi[k], g.verts[t].p[k])
      }
    }
  }
  // Размер и посадка: точка anchor (доли габарита) встаёт в точку at кости
  const dims = [0, 1, 2].map((k) => hi[k] - lo[k]) as V3
  const ref = s.fit.axis === 'max' ? Math.max(...dims) : s.fit.axis === 'scale' ? 1 : dims['xyz'.indexOf(s.fit.axis)]
  const scale = s.fit.axis === 'scale' ? s.fit.size : s.fit.size / (ref || 1)
  const anchor = [0, 1, 2].map((k) => lo[k] + dims[k] * s.anchor[k])
  for (const g of groups) for (const v of g.verts) v.p = v.p.map((c, k) => (c - anchor[k]) * scale) as V3

  const files: Record<string, unknown> = {}
  const textureIds = new Map<Uint8Array, number>()
  const dataUrls: string[] = []
  let bytes = 0
  for (const g of groups) {
    if (!g.image || textureIds.has(g.image)) continue
    if (textureIds.size >= 8) throw new Error('В модели больше 8 текстур — объедините их')
    const b64 = await encodeTexture(g, s.textureSize)
    const name = `tex${textureIds.size}.png`
    files[name] = b64
    dataUrls.push(`data:image/png;base64,${b64}`)
    bytes += Math.ceil((b64.length * 3) / 4)
    textureIds.set(g.image, textureIds.size)
  }
  const texNames = [...textureIds.values()].map((i) => `tex${i}.png`)

  // Одна деталь или левая/правая половины (для взмахов крыльями)
  const halves: { file: string; keep: (x: number) => boolean; anim?: Exclude<Anim, ''> }[] = s.split
    ? [
        { file: 'mesh-left.json', keep: (x) => x >= 0, anim: 'flap_left' },
        { file: 'mesh-right.json', keep: (x) => x < 0, anim: 'flap_right' },
      ]
    : [{ file: 'mesh.json', keep: () => true, ...(s.anim && { anim: s.anim }) }]
  const parts: ImportResult['parts'] = []
  const meshes = new Map<string, CosmeticMesh>()
  for (const half of halves) {
    const out = []
    for (const g of groups) {
      const idx: number[] = []
      for (let t = 0; t < g.idx.length; t += 3) {
        const cx = (g.verts[g.idx[t]].p[0] + g.verts[g.idx[t + 1]].p[0] + g.verts[g.idx[t + 2]].p[0]) / 3
        if (half.keep(cx)) idx.push(g.idx[t], g.idx[t + 1], g.idx[t + 2])
      }
      if (!idx.length) continue
      const part: Group = { ...g, idx }
      compact(part)
      out.push({
        texture: g.image ? textureIds.get(g.image)! : -1,
        v: part.verts.flatMap((v) => [
          round(v.p[0], 1000), round(v.p[1], 1000), round(v.p[2], 1000),
          round(v.uv[0], 10000), round(v.uv[1], 10000),
          round(v.n![0], 100), round(v.n![1], 100), round(v.n![2], 100),
          round(v.c[0], 1000), round(v.c[1], 1000), round(v.c[2], 1000),
        ]),
        i: part.idx,
      })
    }
    if (!out.length) continue
    const mesh = { format: 1, triangles: out.reduce((n, g) => n + g.i.length / 3, 0), textures: texNames, groups: out }
    files[half.file] = mesh
    bytes += JSON.stringify(mesh).length
    meshes.set(PREVIEW_DIR + half.file, mesh as unknown as CosmeticMesh)
    parts.push({ bone: s.bone, pivot: [...s.at], ...(half.anim && { anim: half.anim }), file: half.file })
  }

  return {
    files,
    parts,
    preview: {
      meshes: parts.map((p) => ({ bone: p.bone, pivot: p.pivot, ...(p.anim && { anim: p.anim }), mesh: PREVIEW_DIR + p.file }) as CosmeticMeshPart),
      load: async (path) => ({ mesh: meshes.get(path)!, textures: dataUrls }),
    },
    triangles: { before, after },
    size: dims.map((d) => round(d * scale, 10)) as V3,
    bytes,
  }
}
