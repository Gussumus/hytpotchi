// Каталог CurseForge: поиск в формате Modrinth, подбор файла с зависимостями, файлы модпака
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { cfClient, cfSearch, cfResolve, cfFiles, cfHit, trustedCfFile, CfError } = await import(
  new URL('../src/cfcatalog.ts', import.meta.url).href
)

function fakeApi(routes) {
  const calls = []
  const fetchFn = async (url, init) => {
    calls.push({ url, init })
    assert.equal(init.headers['x-api-key'], 'key')
    const u = new URL(url)
    const key = u.pathname.replace('/v1', '')
    const body = routes[key]
    if (body === undefined) return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => (typeof body === 'function' ? body(u, init) : body) }
  }
  return { call: cfClient('key', fetchFn), calls }
}
const file = (id, modId, name, extra = {}) => ({
  id, modId, fileName: name, fileLength: 1000 + id, releaseType: 1, isAvailable: true,
  downloadUrl: `https://edge.forgecdn.net/files/${id}/1/${name}`, hashes: [{ algo: 2, value: 'x' }, { algo: 1, value: 'A'.repeat(40) }], ...extra,
})

test('ссылки только на CDN CurseForge, архивы jar и zip', () => {
  assert.ok(trustedCfFile('https://edge.forgecdn.net/files/1/2/pack.zip'))
  assert.ok(trustedCfFile('https://mediafilez.forgecdn.net/files/1/2/mod.jar'))
  assert.ok(!trustedCfFile('https://edge.forgecdn.net/files/1/2/run.exe'))
  assert.ok(!trustedCfFile('https://evil.example/files/1/2/mod.jar'))
  assert.ok(!trustedCfFile('https://edge.forgecdn.net/files/1/2/../x.jar'))
})

test('поиск: параметры и карточки в формате Modrinth', async () => {
  const { call, calls } = fakeApi({
    '/mods/search': {
      data: [{ id: 5, slug: 'jei', name: 'JEI', summary: 'Items', downloadCount: 10, thumbsUpCount: 2, classId: 6,
        logo: { thumbnailUrl: 'https://media.forgecdn.net/a.png' }, authors: [{ name: 'mezz' }], categories: [{ name: 'Utility' }],
        dateModified: '2026-01-01', allowModDistribution: false, latestFilesIndexes: [{ modLoader: 1 }, { modLoader: 6 }, { modLoader: 1 }] }],
      pagination: { totalCount: 50000 },
    },
  })
  const r = await cfSearch(call, { type: 'mod', query: 'jei', gameVersion: '1.20.1', loader: 'forge', sort: 'downloads', offset: 40, category: 421 })
  const q = new URL(calls[0].url).searchParams
  assert.equal(q.get('classId'), '6')
  assert.equal(q.get('searchFilter'), 'jei')
  assert.equal(q.get('modLoaderType'), '1')
  assert.equal(q.get('sortField'), '6')
  assert.equal(q.get('index'), '40')
  assert.equal(q.get('categoryId'), '421')
  assert.equal(r.total_hits, 9980)
  assert.deepEqual(r.hits[0].categories, ['forge', 'neoforge', 'Utility'])
  assert.equal(r.hits[0].project_id, 'cf:5')
  assert.equal(r.hits[0].distribution, false)
  // У ресурспаков загрузчик не передаётся
  await cfSearch(call, { type: 'resourcepack', query: '', loader: 'forge', offset: 0 })
  assert.equal(new URL(calls[1].url).searchParams.get('modLoaderType'), null)
  assert.equal(new URL(calls[1].url).searchParams.get('classId'), '12')
  await assert.rejects(cfSearch(call, { type: 'plugin', query: '', offset: 0 }), CfError)
  assert.equal(cfHit({ id: 1, logo: { thumbnailUrl: 'javascript:alert(1)' } }).icon_url, null)
})

test('подбор файла: стабильная версия и обязательные зависимости', async () => {
  const { call, calls } = fakeApi({
    '/mods/1': { data: { id: 1, name: 'Create', classId: 6 } },
    '/mods/2': { data: { id: 2, name: 'Flywheel', classId: 6 } },
    '/mods/1/files': { data: [file(11, 1, 'create-beta.jar', { releaseType: 2 }),
      file(10, 1, 'create.jar', { dependencies: [{ modId: 2, relationType: 3 }, { modId: 9, relationType: 2 }] })] },
    '/mods/2/files': { data: [file(20, 2, 'flywheel.jar', { dependencies: [{ modId: 1, relationType: 3 }] })] },
  })
  const files = await cfResolve(call, 1, { game: '1.20.1', loader: 'forge' })
  assert.deepEqual(files.map((f) => [f.title, f.fileId, f.type]), [['Create', 10, 'mod'], ['Flywheel', 20, 'mod']])
  assert.equal(files[0].sha1, 'a'.repeat(40))
  assert.ok(calls.some((c) => c.url.includes('/mods/1/files?pageSize=50&gameVersion=1.20.1&modLoaderType=1')))
  assert.ok(!calls.some((c) => c.url.includes('/mods/9')))
})

test('подбор файла: «Все версии» и запрет раздачи', async () => {
  const { call, calls } = fakeApi({
    '/mods/3': { data: { id: 3, name: 'Faithful', classId: 12 } },
    '/mods/3/files': { data: [file(30, 3, 'faithful.zip')] },
    '/mods/4': { data: { id: 4, name: 'OptiFine-like', classId: 6 } },
    '/mods/4/files': { data: [file(40, 4, 'locked.jar', { downloadUrl: null })] },
    '/mods/5': { data: { id: 5, name: 'Empty', classId: 6 } },
    '/mods/6': { data: { id: 6, name: 'ATM', classId: 4471 } },
    '/mods/6/files': { data: [file(60, 6, 'All the Mods 9-0.3.zip', { downloadUrl: 'https://edge.forgecdn.net/files/60/1/All the Mods 9-0.3.zip' })] },
    '/mods/5/files': { data: [] },
  })
  const [pack] = await cfResolve(call, 3, { loader: 'forge' })
  assert.equal(pack.type, 'resourcepack')
  const q = new URL(calls[1].url).searchParams
  assert.equal(q.get('gameVersion'), null)
  assert.equal(q.get('modLoaderType'), null, 'загрузчик только для модов')
  await assert.rejects(cfResolve(call, 4, { game: '1.20.1' }), /запретил/)
  await assert.rejects(cfResolve(call, 5, { game: '1.20.1' }), /нет версии для Minecraft 1\.20\.1/)
  const [atm] = await cfResolve(call, 6, {})
  assert.equal(atm.url, 'https://edge.forgecdn.net/files/60/1/All%20the%20Mods%209-0.3.zip')
  assert.equal(atm.type, 'modpack')
})

test('модпак: серверный пакет не выбирается вместо клиентского', async () => {
  const { call } = fakeApi({
    '/mods/7': { data: { id: 7, name: 'Pack', classId: 4471 } },
    '/mods/7/files': { data: [file(71, 7, 'Pack-Server-1.1.zip', { isServerPack: true }), file(70, 7, 'Pack-1.1.zip')] },
  })
  const [pack] = await cfResolve(call, 7, {})
  assert.equal(pack.fileId, 70)
})

test('файлы модпака: ссылки, типы и запрещённые файлы', async () => {
  const { call } = fakeApi({
    '/mods/files': (_u, init) => ({ data: JSON.parse(init.body).fileIds.map((id) => file(id, id * 10, 'f' + id + '.jar', id === 2 ? { downloadUrl: null } : {})) }),
    '/mods': { data: [{ id: 10, name: 'Mod A', classId: 6 }, { id: 20, name: 'Locked', classId: 6 }, { id: 30, name: 'Pack', classId: 12 }] },
  })
  const files = await cfFiles(call, [1, 2, 3])
  assert.deepEqual(files.map((f) => [f.title, f.type, !!f.url]), [['Mod A', 'mod', true], ['Locked', 'mod', false], ['Pack', 'resourcepack', true]])
  assert.equal(files[1].sha1, null)
  await assert.rejects(cfFiles(call, []), CfError)
  await assert.rejects(cfFiles(call, [1.5]), CfError)
  await assert.rejects(cfFiles(call, Array.from({ length: 201 }, (_, i) => i + 1)), CfError)
})

test('без ключа CurseForge — понятная ошибка', () => {
  assert.throws(() => cfClient(''), CfError)
})
