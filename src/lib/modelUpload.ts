import type { CosmeticMesh, CosmeticMeshPart } from './types'

type LoadMesh = (path: string) => Promise<{ mesh: CosmeticMesh; textures: string[] }>

async function textureData(url: string, file: string): Promise<string> {
  const prefix = 'data:image/png;base64,'
  if (url.startsWith(prefix)) {
    const data = url.slice(prefix.length)
    if (data.startsWith('iVBORw0KGgo')) return data
  } else if (url.startsWith('/server/skins/assets/')) {
    // Браузерный стенд отдаёт модели из каталога Vite.
    const response = await fetch(url)
    if (!response.ok) throw Error(file + ' — текстура недоступна (HTTP ' + response.status + ')')
    const bytes = new Uint8Array(await response.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 32768) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
    }
    const data = btoa(binary)
    if (data.startsWith('iVBORw0KGgo')) return data
  }
  throw Error(file + ' — не удалось прочитать PNG. Загрузите исходную модель заново.')
}

/** Индексы в группах локальны для детали, имена файлов общие для всей модели. */
export async function modelUpload(meshes: CosmeticMeshPart[], load: LoadMesh) {
  const files: Record<string, unknown> = {}
  const parts = []
  const byData = new Map<string, string>()
  for (const part of meshes) {
    const { mesh, textures } = await load(part.mesh)
    if (textures.length !== mesh.textures.length) throw Error('Не все текстуры модели загружены')
    const names: string[] = []
    for (const [k, url] of textures.entries()) {
      const data = await textureData(url, mesh.textures[k])
      let name = byData.get(data)
      if (!name) {
        if (byData.size >= 10) throw Error('В модели больше 10 разных текстур')
        name = 'tex' + byData.size + '.png'
        byData.set(data, name)
        files[name] = data
      }
      names.push(name)
    }
    const file = part.mesh.endsWith('-left.json') ? 'mesh-left.json' : part.mesh.endsWith('-right.json') ? 'mesh-right.json' : 'mesh.json'
    files[file] = { ...mesh, textures: names }
    parts.push({ bone: part.bone, pivot: part.pivot ?? [0, 0, 0], ...(part.rot && { rot: part.rot }), ...(part.anim && { anim: part.anim }), file })
  }
  return { files, parts }
}
