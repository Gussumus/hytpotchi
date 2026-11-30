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

console.log('curseforge: ok')
