// Поиск модов на CurseForge по fingerprint: разбор ответа и проверка ссылок
import assert from 'node:assert/strict'

const { cleanFingerprints, lookupFingerprints, parseMatches, trustedCfUrl } = await import(
  new URL('../src/curseforge.ts', import.meta.url).href
)
const { Hub } = await import(new URL('../src/hub.ts', import.meta.url).href)

assert.ok(trustedCfUrl('https://edge.forgecdn.net/files/4567/890/create-1.20.1.jar'))
assert.ok(trustedCfUrl('https://mediafilez.forgecdn.net/files/4567/890/create.jar'))
assert.ok(!trustedCfUrl('http://edge.forgecdn.net/files/1/2/a.jar'))
assert.ok(!trustedCfUrl('https://evil.example/files/1/2/a.jar'))
assert.ok(!trustedCfUrl('https://edge.forgecdn.net.evil.example/files/1/2/a.jar'))
assert.ok(!trustedCfUrl(null))

assert.deepEqual(cleanFingerprints([1, 1, -1, 2 ** 32, 1.5, 'x', 4294967295]), [1, 4294967295])
assert.deepEqual(cleanFingerprints('nope'), [])

const sha1 = 'a'.repeat(40)
const reply = {
  data: {
    exactMatches: [
      {
        file: {
          id: 10, modId: 20, fileName: 'create.jar', fileLength: 123, fileFingerprint: 777,
          downloadUrl: 'https://edge.forgecdn.net/files/1/2/create.jar',
          hashes: [{ value: 'b'.repeat(32), algo: 2 }, { value: sha1.toUpperCase(), algo: 1 }],
        },
      },
      // Автор запретил раздачу в сторонних лаунчерах — ссылки нет
      { file: { id: 11, modId: 21, fileName: 'x.jar', fileLength: 1, fileFingerprint: 778, downloadUrl: null, hashes: [{ value: sha1, algo: 1 }] } },
      // Без SHA-1 не берём
      { file: { id: 12, modId: 22, fileName: 'y.jar', fileLength: 1, fileFingerprint: 779, downloadUrl: 'https://edge.forgecdn.net/files/1/3/y.jar', hashes: [] } },
    ],
  },
}
assert.deepEqual(parseMatches(reply), [
  { fingerprint: 777, modId: 20, fileId: 10, fileName: 'create.jar', size: 123, sha1, url: 'https://edge.forgecdn.net/files/1/2/create.jar' },
])
assert.deepEqual(parseMatches({}), [])

// Запрос к CurseForge: ключ в заголовке, без ключа — без запроса
let seen = null
const fake = async (url, init) => {
  seen = { url, init }
  return { ok: true, status: 200, json: async () => reply }
}
assert.equal((await lookupFingerprints('k', [777], fake)).length, 1)
assert.equal(seen.url, 'https://api.curseforge.com/v1/fingerprints/432')
assert.equal(seen.init.headers['x-api-key'], 'k')
assert.deepEqual(JSON.parse(seen.init.body), { fingerprints: [777] })
seen = null
assert.deepEqual(await lookupFingerprints('', [777], fake), [])
assert.equal(seen, null)

// Через хаб: только для вошедших, без настройки — enabled: false
function memoryStorage() {
  const map = new Map()
  return {
    async get(k) { const v = map.get(k); return v === undefined ? undefined : structuredClone(v) },
    async put(k, v) { map.set(k, structuredClone(v)) },
    async delete(k) { return map.delete(k) },
  }
}
async function call(hub, path, body, token) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const res = await hub.handle(new Request(`https://x${path}`, { method: 'POST', headers, body: JSON.stringify(body) }))
  return { status: res.status, body: await res.json() }
}
const asked = []
const hub = new Hub(memoryStorage(), null, Date.now, null, async (fp) => { asked.push(fp); return parseMatches(reply) })
const reg = await call(hub, '/api/account/register', { nick: 'CfHost', password: 'password-123' })
const token = reg.body.token
assert.equal((await call(hub, '/api/friends/cf/fingerprints', { fingerprints: [777] })).status, 401)
const r = await call(hub, '/api/friends/cf/fingerprints', { fingerprints: [777, 777, 'x'] }, token)
assert.equal(r.status, 200)
assert.equal(r.body.enabled, true)
assert.equal(r.body.matches[0].fileId, 10)
assert.deepEqual(asked, [[777]])
const off = new Hub(memoryStorage(), null)
const t2 = (await call(off, '/api/account/register', { nick: 'CfOff', password: 'password-123' })).body.token
assert.deepEqual((await call(off, '/api/friends/cf/fingerprints', { fingerprints: [1] }, t2)).body, { enabled: false, matches: [] })

// Набор FTB Quests: корень по slug, обязательные зависимости, стабильная версия, только разрешённые ссылки
{
  const { presetFiles, PresetError } = await import(new URL('../src/curseforge.ts', import.meta.url).href)
  const h = (c) => [{ algo: 1, value: c.repeat(40) }]
  const file = (id, modId, name, extra = {}) => ({
    id, modId, fileName: name, fileLength: 100 + id, releaseType: 1, isAvailable: true,
    downloadUrl: `https://edge.forgecdn.net/files/${id}/1/${name}`, hashes: h('a'), ...extra,
  })
  const calls = []
  const api = {
    '/mods/289412/files': [
      file(11, 289412, 'ftb-quests-beta.jar', { releaseType: 2, dependencies: [] }),
      file(10, 289412, 'ftb-quests.jar', { dependencies: [{ modId: 2, relationType: 3 }, { modId: 9, relationType: 2 }] }),
    ],
    '/mods/2/files': [
      file(21, 2, 'no-distribution.jar', { downloadUrl: null }),
      file(20, 2, 'ftb-library.jar', { dependencies: [{ modId: 3, relationType: 3 }, { modId: 289412, relationType: 3 }] }),
    ],
    '/mods/3/files': [file(30, 3, 'architectury.jar')],
    '/mods': [{ id: 438496, name: 'Fabric' }, { id: 289412, name: 'FTB Quests' }, { id: 2, name: 'FTB Library' }, { id: 3, name: 'Architectury API' }],
  }
  const fake = async (url, init) => {
    calls.push(url)
    assert.equal(init.headers['x-api-key'], 'key')
    const path = new URL(url).pathname.replace('/v1', '')
    return { ok: true, status: 200, json: async () => ({ data: api[path] }) }
  }
  const files = await presetFiles('key', 'ftb-quests', '1.20.1', 'forge', fake)
  assert.deepEqual(files.map((f) => [f.title, f.fileId]), [['FTB Quests', 10], ['FTB Library', 20], ['Architectury API', 30]])
  assert.equal(files[0].sha1, 'a'.repeat(40))
  assert.ok(calls.some((u) => u.includes('/mods/289412/files?gameVersion=1.20.1&modLoaderType=1')))
  assert.ok(!calls.some((u) => u.includes('/mods/9/')), 'необязательные зависимости не ставим')
  await assert.rejects(presetFiles('key', 'ftb-quests', '1.20.1', 'vanilla', fake), PresetError)
  await assert.rejects(presetFiles('key', 'create', '1.20.1', 'forge', fake), PresetError)
  await assert.rejects(presetFiles(null, 'ftb-quests', '1.20.1', 'forge', fake), PresetError)
  for (const [loader, project, type] of [['fabric',438496,4],['quilt',438496,5],['neoforge',289412,6]]) {
    calls.length = 0
    api['/mods/'+project+'/files'] = [
      file(41,project,'wrong.jar',{ gameVersions:['1.20.1','Forge'] }),
      file(42,project,'wrong-version.jar',{ gameVersions:['1.20.2',loader] }),
      file(43,project,'quests.jar',{ gameVersions:['1.20.1',loader], dependencies:[{modId:2,relationType:3}] }),
    ]
    api['/mods/2/files'][1].dependencies[1].modId = project
    const list=await presetFiles('key','ftb-quests','1.20.1',loader,fake)
    assert.deepEqual(list.map(f=>f.fileId),[43,20,30])
    assert.ok(calls[0].includes('/mods/'+project+'/files?'))
    assert.ok(calls.slice(0,-1).every(u=>u.includes('modLoaderType='+type+'&')))
  }
  await assert.rejects(presetFiles('key','ftb-quests','1.20.1','fabric',fake),/Нет версии/)
  api['/mods/438496/files']=[file(44,438496,'quests.jar',{dependencies:[{modId:3,relationType:3}]})]
  api['/mods'][3].allowModDistribution=false
  await assert.rejects(presetFiles('key','ftb-quests','1.20.1','fabric',fake),/Распространение/)
  api['/mods'][3].allowModDistribution=true
  api['/mods/3/files'] = []
  await assert.rejects(presetFiles('key', 'ftb-quests', '1.20.1', 'fabric', fake), /зависимость/)
}

console.log('curseforge: ok')
