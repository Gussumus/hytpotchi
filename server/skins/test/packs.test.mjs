// Сборки по коду и «Мои сборки» (ROADMAP 14, 17): отдельный экземпляр хаба, воркер проверяет вход
import assert from 'node:assert/strict'

const worker = (await import(new URL('../src/index.ts', import.meta.url).href)).default
const { Hub } = await import(new URL('../src/hub.ts', import.meta.url).href)
const { CODE_MS, MAX_CODES, MAX_FILES, MAX_LIB } = await import(new URL('../src/packs.ts', import.meta.url).href)

let clock = 1_800_000_000_000
const stores = {}
const hubs = {}
const hubFor = (name) =>
  (hubs[name] ??= (() => {
    const map = (stores[name] = new Map())
    const hub = new Hub(
      {
        get: async (k) => (map.has(k) ? structuredClone(map.get(k)) : undefined),
        put: async (k, v) => void map.set(k, structuredClone(v)),
        delete: async (k) => map.delete(k),
        list: async ({ prefix = '' } = {}) => new Map([...map].filter(([k]) => k.startsWith(prefix))),
      },
      null,
      () => clock,
    )
    return { fetch: (r) => hub.handle(r) }
  })())
const env = { SKINS: { get: async () => null }, FRIENDS: { idFromName: (n) => n, get: hubFor } }
const raw = async (path, body, token, headers = {}) => {
  const res = await worker.fetch(
    new Request(`https://srv.test${path}`, { method: 'POST', body: JSON.stringify(body ?? {}), headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } }),
    env,
  )
  return { status: res.status, body: await res.json() }
}
const packs = (op, body, token, headers) => raw(`/api/packs/${op}`, body, token, headers)
const reg = async (nick) => (await raw('/api/account/register', { nick, password: 'password-1' })).body.token
const [A, B] = [await reg('Alice'), await reg('Bob_2')]

const file = (over = {}) => ({ kind: 'mod', name: 'sodium.jar', sha1: 'a'.repeat(40), size: 10, url: 'https://cdn.modrinth.com/data/x/sodium.jar', ...over })
const pack = (over = {}) => ({ name: 'Моя', mc: '1.21.4', loader: 'fabric', loaderVersion: '0.16.9', accent: '#3ddc84', files: [file()], missing: ['own.jar'], ...over })

// ---------- Код ----------
assert.equal((await packs('create', { pack: pack() })).status, 401, 'код создаёт только вошедший')
let r = await packs('create', { pack: pack({ jvmArgs: '-javaagent:evil.jar', memoryMb: 1 }) }, A)
assert.equal(r.status, 200)
const code = r.body.code
assert.match(code, /^[A-HJ-NP-Z2-9]{10}$/)
// Открывает кто угодно, регистр и дефис не важны; лишние поля не пересылаются
r = await packs('get', { code: `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase() })
assert.equal(r.status, 200)
assert.equal(r.body.from, 'Alice')
assert.deepEqual(r.body.pack, pack())
assert.ok(!('source' in r.body), 'id сборки автора чужим не виден')
assert.equal((await packs('get', { code: 'AAAAAAAAAA' })).status, 404)
assert.equal((await packs('get', { code: '__proto__' })).status, 404)

// Автор обновляет список в том же коде: чужим нельзя, без изменений номер прежний, срок продлевается
assert.deepEqual((await packs('rev', { code })).body, { rev: 1 }, 'проверка без аккаунта и без описи')
assert.equal((await packs('update', { code, pack: pack({ mc: '1.20.1' }) })).status, 401)
assert.equal((await packs('update', { code, pack: pack({ mc: '1.20.1' }) }, B)).status, 403)
assert.equal((await packs('update', { code: 'AAAAAAAAAA', pack: pack() }, A)).status, 404)
assert.equal((await packs('update', { code, pack: pack({ mc: '../1' }) }, A)).status, 400)
clock += 80 * 86_400_000
assert.equal((await packs('update', { code, pack: pack() }, A)).body.rev, 1)
assert.equal((await packs('update', { code, pack: pack({ files: [] }) }, A)).body.rev, 2)
clock += 80 * 86_400_000
r = await packs('get', { code })
assert.deepEqual([r.status, r.body.rev, r.body.pack.files.length], [200, 2, 0])
assert.equal((await packs('rev', { code: 'AAAAAAAAAA' })).status, 404)

// Чужое не удалить, своё — сразу перестаёт работать
assert.equal((await packs('revoke', { code }, B)).status, 403)
assert.equal((await packs('mine', {}, B)).body.codes.length, 0)
assert.equal((await packs('mine', {}, A)).body.codes[0].code, code)
assert.equal((await packs('revoke', { code }, A)).body.codes.length, 0)
assert.equal((await packs('get', { code })).status, 404)

// Опасные описи
for (const [why, p] of Object.entries({
  'чужая ссылка': pack({ files: [file({ url: 'https://evil.example/a.jar' })] }),
  'похожий адрес': pack({ files: [file({ url: 'https://cdn.modrinth.com.evil.example/a.jar' })] }),
  'выход из папки': pack({ files: [file({ name: '../a.jar' })] }),
  'не мод': pack({ files: [file({ name: 'run.exe' })] }),
  'вид файла': pack({ files: [file({ kind: 'config' })] }),
  хеш: pack({ files: [file({ sha1: 'x' })] }),
  'версия игры': pack({ mc: '../1.20' }),
  загрузчик: pack({ loader: 'evil' }),
  'версия загрузчика': pack({ loaderVersion: '../x' }),
  'нет файлов': { mc: '1.20.1' },
  'слишком много': pack({ files: Array.from({ length: MAX_FILES + 1 }, () => file()) }),
  пусто: null,
})) {
  clock += 60_000
  assert.equal((await packs('create', { pack: p }, A)).status, 400, why)
}

// Самая большая сборка проходит, лишнее — нет
clock += 60_000
const big = pack({ files: Array.from({ length: MAX_FILES }, (_, i) => file({ name: `${'m'.repeat(60)}${i}.jar`, url: `https://cdn.modrinth.com/data/${'x'.repeat(150)}/${i}.jar` })) })
assert.equal((await packs('create', { pack: big }, A)).status, 200)
assert.equal((await packs('create', { pack: pack(), junk: 'x'.repeat(600 * 1024) }, A)).status, 413)

// Не больше MAX_CODES; просроченные места не занимают и стираются раз в сутки
for (let i = 1; i < MAX_CODES; i++) {
  clock += 60_000
  assert.equal((await packs('create', { pack: pack() }, A)).status, 200)
}
clock += 60_000
assert.equal((await packs('create', { pack: pack() }, A)).status, 409)
const live = (await packs('mine', {}, A)).body.codes[0].code
clock += CODE_MS
assert.equal((await packs('get', { code: live })).status, 404, 'код истёк')
await worker.scheduled({ cron: '* * * * *', scheduledTime: Date.UTC(2026, 0, 1, 1, 0) }, env).catch(() => {})
assert.equal([...stores.packs.keys()].filter((k) => /^s(hare|data):/.test(k)).length, 0, 'просроченное стёрто')

// Подбор кодов ограничен по адресу
let last
for (let i = 0; i < 31; i++) last = await packs('get', { code: 'BBBBBBBBBB' }, null, { 'cf-connecting-ip': '5.5.5.5' })
assert.equal(last.status, 429)
assert.equal((await packs('get', { code: 'BBBBBBBBBB' }, null, { 'cf-connecting-ip': '6.6.6.6' })).status, 404)

// ---------- Мои сборки ----------
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
clock += 60_000
assert.equal((await packs('lib/list', {})).status, 401)
assert.equal((await packs('lib/put', { id: '../x', pack: pack() }, A)).status, 400)
assert.equal((await packs('lib/put', { id: id(1), pack: pack() }, A)).status, 200)
assert.equal((await packs('lib/put', { id: id(1), pack: pack({ name: 'Новое имя' }) }, A)).status, 200)
r = await packs('lib/list', {}, A)
assert.equal(r.body.packs.length, 1, 'та же сборка обновляется, а не копится')
assert.deepEqual([r.body.packs[0].name, r.body.packs[0].files, r.body.packs[0].missing], ['Новое имя', 1, 1])
assert.equal((await packs('lib/get', { id: id(1) }, B)).status, 404, 'чужие сборки не видны')
assert.equal((await packs('lib/list', {}, B)).body.packs.length, 0)
assert.equal((await packs('lib/get', { id: id(1) }, A)).body.pack.name, 'Новое имя')
for (let i = 2; i <= MAX_LIB; i++) {
  clock += 60_000
  assert.equal((await packs('lib/put', { id: id(i), pack: pack() }, A)).status, 200)
}
assert.equal((await packs('lib/put', { id: id(99), pack: pack() }, A)).status, 409)
assert.equal((await packs('lib/put', { id: id(1), pack: pack() }, A)).status, 200, 'свою обновить можно и при полном списке')
assert.equal((await packs('lib/remove', { id: id(1) }, A)).body.packs.length, MAX_LIB - 1)
assert.equal((await packs('lib/get', { id: id(1) }, A)).status, 404)

// Служебное снаружи не вызвать, а описи не попадают в хранилище аккаунтов (и в ежедневную копию)
assert.notEqual((await packs('purge', {})).status, 200)
assert.notEqual((await packs('purge', {}, A)).status, 200)
assert.equal((await raw('/internal/packs/lib/list', { me: { id: 'x', nick: 'x' } })).status, 404)
assert.ok(![...stores.hub.keys()].some((k) => /^(share|sdata|shares|lib|libx):/.test(k)))
console.log('packs ok')
