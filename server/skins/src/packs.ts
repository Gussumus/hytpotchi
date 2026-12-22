/**
 * Описи сборок: «Поделиться сборкой» по коду (ROADMAP 14) и «Мои сборки» в аккаунте (ROADMAP 17).
 * Храним только список: версия игры, загрузчик, имена файлов, хеши и ссылки. Самих файлов и миров нет.
 *
 *   POST /api/packs/create     {pack, source?} [🔑] → {code, expires}   source — id сборки автора
 *   POST /api/packs/get        {code}           → {from, pack, rev, expires}   без аккаунта: код открывает и новичок
 *   POST /api/packs/rev        {code}           → {rev}   лёгкая проверка: не обновил ли автор
 *   POST /api/packs/update     {code, pack} [🔑] → {rev, expires}   автор меняет список; код живёт ещё 90 дней
 *   POST /api/packs/mine       {}          [🔑] → {codes: [{code, source, name, mc, loader, files, at, expires}]}
 *   POST /api/packs/revoke     {code}      [🔑] → то же
 *   POST /api/packs/lib/list   {}          [🔑] → {packs: [{id, name, mc, loader, accent, files, missing, at}]}
 *   POST /api/packs/lib/put    {id, pack}  [🔑] → {ok}   одна сборка; остальные записи не трогаем
 *   POST /api/packs/lib/get    {id}        [🔑] → {pack}
 *   POST /api/packs/lib/remove {id}        [🔑] → то же, что list
 *
 * Живёт в отдельном экземпляре хаба (idFromName('packs'), index.ts): ежедневная копия читает хранилище
 * основного хаба целиком, и тысячи описей не должны мешать копировать аккаунты. В копию описи не входят:
 * потеряются — лаунчер отправит их заново.
 * Хранилище: share:<код> — о коде, sdata:<код> — опись, shares:<id> — мои коды,
 * libx:<id> — список «Моих сборок», lib:<id>:<сборка> — опись.
 */
import type { StorageLike } from './hub.ts'

/** Те же пределы — в лаунчере (engine/profiles/share.rs) */
export const MAX_FILES = 600
export const MAX_PACK = 512 * 1024
export const MAX_CODES = 20
export const MAX_LIB = 30
export const CODE_MS = 90 * 86_400_000
/** Без похожих букв и цифр: код диктуют голосом */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LEN = 10
const UUID = /^[0-9a-f-]{36}$/i
const URLS = ['https://cdn.modrinth.com/', 'https://edge.forgecdn.net/files/', 'https://mediafilez.forgecdn.net/files/']

export class PacksError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

interface PackFile {
  kind: string
  name: string
  sha1: string
  size: number
  url: string
}
interface Pack {
  name: string
  mc: string
  loader: string | null
  loaderVersion: string | null
  accent: string | null
  files: PackFile[]
  missing: string[]
}
interface Share {
  owner: string
  from: string
  name: string
  mc: string
  loader: string | null
  files: number
  at: number
  /** Id сборки автора: лаунчер узнаёт, какому коду она соответствует. Видит только автор */
  source: string | null
  /** Номер версии списка; у кодов до 3.3.0 его нет — это первая */
  rev?: number
}
interface LibEntry {
  id: string
  name: string
  mc: string
  loader: string | null
  accent: string | null
  files: number
  missing: number
  at: number
}

const line = (v: unknown, max: number) =>
  String(v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max)

/** Переписываем опись только из известных полей: лишнее (например, аргументы Java) отсюда никуда не уйдёт */
export function cleanPack(raw: unknown): Pack {
  const bad = (why: string): never => {
    throw new PacksError(400, `Некорректная опись сборки: ${why}`)
  }
  if (!raw || typeof raw !== 'object') bad('пусто')
  const p = raw as Record<string, unknown>
  const mc = String(p.mc ?? '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,39}$/.test(mc) || mc.includes('..')) bad('версия игры')
  const loader = p.loader == null ? null : String(p.loader)
  if (loader && !['fabric', 'quilt', 'forge', 'neoforge'].includes(loader)) bad('загрузчик')
  const loaderVersion = p.loaderVersion == null ? null : String(p.loaderVersion)
  if (loaderVersion !== null && (!/^[A-Za-z0-9.+_-]{1,64}$/.test(loaderVersion) || loaderVersion.includes('..'))) bad('версия загрузчика')
  const files = Array.isArray(p.files) ? p.files : bad('нет списка файлов')
  const missing = Array.isArray(p.missing) ? p.missing : []
  if (files.length > MAX_FILES || missing.length > MAX_FILES) bad(`больше ${MAX_FILES} файлов`)
  return {
    name: line(p.name, 48) || 'Сборка',
    mc,
    loader,
    loaderVersion,
    accent: /^#[0-9a-f]{6}$/i.test(String(p.accent ?? '')) ? String(p.accent) : null,
    files: files.map((f: Record<string, unknown>) => {
      const kind = String(f?.kind ?? '')
      const name = String(f?.name ?? '')
      const url = String(f?.url ?? '')
      const sha1 = String(f?.sha1 ?? '').toLowerCase()
      const size = Number(f?.size)
      if (!['mod', 'resourcepack', 'shader'].includes(kind)) bad('вид файла')
      // eslint-disable-next-line no-control-regex
      if (name.length < 5 || name.length > 200 || /[<>:"/\\|?*\u0000-\u001f]/.test(name) || !name.endsWith(kind === 'mod' ? '.jar' : '.zip')) bad('имя файла')
      if (url.length > 600 || !URLS.some((u) => url.startsWith(u))) bad('ссылка на файл')
      if (!/^[0-9a-f]{40}$/.test(sha1) || !Number.isSafeInteger(size) || size < 0) bad('данные файла')
      return { kind, name, sha1, size, url }
    }),
    missing: missing.map((m: unknown) => line(m, 200)).filter(Boolean),
  }
}

/** Код можно ввести строчными, с дефисом и пробелами */
export const cleanCode = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

function newCode() {
  // 32 знака: остаток от деления байта на 32 распределён ровно
  return Array.from(crypto.getRandomValues(new Uint8Array(CODE_LEN)), (b) => ALPHABET[b % 32]).join('')
}

export class Packs {
  private storage: StorageLike
  private now: () => number
  /** Частота — в памяти: ради неё в хранилище не пишем */
  private rate = new Map<string, { minute: number; n: number }>()

  constructor(storage: StorageLike, now: () => number) {
    this.storage = storage
    this.now = now
  }

  private limit(key: string, max: number) {
    const minute = Math.floor(this.now() / 60_000)
    const r = this.rate.get(key)
    const n = r?.minute === minute ? r.n + 1 : 1
    if (n > max) throw new PacksError(429, 'Слишком много запросов, подождите минуту')
    if (this.rate.size > 10_000) this.rate.clear()
    this.rate.set(key, { minute, n })
  }

  /** Вход от воркера: кто просит, он уже проверил */
  async handle(op: string, body: Record<string, unknown>, me: { id: string; nick: string } | null, ip: string) {
    if (op === 'get') return this.open(body.code, ip)
    if (op === 'rev') return this.revision(body.code, ip)
    if (op === 'purge' && !me) return this.purge()
    if (!me) throw new PacksError(401, 'Войдите в аккаунт Hytpotchi')
    this.limit(`u:${me.id}`, 60)
    switch (op) {
      case 'create':
        return this.create(me, body.pack, body.source)
      case 'update':
        return this.update(me, cleanCode(body.code), body.pack)
      case 'mine':
        return this.mine(me.id)
      case 'revoke':
        return this.revoke(me.id, cleanCode(body.code))
      case 'lib/list':
        return { packs: await this.lib(me.id) }
      case 'lib/put':
        return this.libPut(me.id, body.id, body.pack)
      case 'lib/get':
        return this.libGet(me.id, body.id)
      case 'lib/remove':
        return this.libRemove(me.id, body.id)
      default:
        throw new PacksError(404, 'Нет такого действия')
    }
  }

  // ---------- По коду ----------

  private async codes(owner: string): Promise<{ code: string; share: Share }[]> {
    const out: { code: string; share: Share }[] = []
    for (const code of (await this.storage.get<string[]>(`shares:${owner}`)) ?? []) {
      const share = await this.storage.get<Share>(`share:${code}`)
      if (share && share.at + CODE_MS > this.now()) out.push({ code, share })
    }
    return out
  }

  private async create(me: { id: string; nick: string }, raw: unknown, source: unknown) {
    this.limit(`c:${me.id}`, 5)
    const pack = cleanPack(raw)
    const mine = await this.codes(me.id)
    if (mine.length >= MAX_CODES) throw new PacksError(409, `Кодов может быть до ${MAX_CODES}. Удалите ненужный`)
    let code = newCode()
    while (await this.storage.get(`share:${code}`)) code = newCode()
    const at = this.now()
    const share: Share = { owner: me.id, from: me.nick, name: pack.name, mc: pack.mc, loader: pack.loader, files: pack.files.length, at, source: UUID.test(String(source ?? '')) ? String(source) : null }
    await this.storage.put(`sdata:${code}`, JSON.stringify(pack))
    await this.storage.put(`share:${code}`, share)
    await this.storage.put(`shares:${me.id}`, [code, ...mine.map((m) => m.code)])
    return { code, expires: at + CODE_MS }
  }

  private async open(raw: unknown, ip: string) {
    this.limit(`ip:${ip}`, 30)
    const code = cleanCode(raw)
    const share = code.length === CODE_LEN ? await this.storage.get<Share>(`share:${code}`) : undefined
    const data = share && share.at + CODE_MS > this.now() ? await this.storage.get<string>(`sdata:${code}`) : undefined
    if (!share || !data) throw new PacksError(404, 'Такого кода нет. Проверьте буквы или попросите новый: код живёт 90 дней')
    return { from: share.from, pack: JSON.parse(data) as Pack, rev: share.rev ?? 1, expires: share.at + CODE_MS }
  }

  private async revision(raw: unknown, ip: string) {
    this.limit(`rev:${ip}`, 60)
    const code = cleanCode(raw)
    const share = code.length === CODE_LEN ? await this.storage.get<Share>(`share:${code}`) : undefined
    if (!share || share.at + CODE_MS <= this.now()) throw new PacksError(404, 'Такого кода нет')
    return { rev: share.rev ?? 1 }
  }

  private async update(me: { id: string; nick: string }, code: string, raw: unknown) {
    this.limit(`c:${me.id}`, 5)
    const pack = cleanPack(raw)
    const share = await this.storage.get<Share>(`share:${code}`)
    if (!share || share.at + CODE_MS <= this.now()) throw new PacksError(404, 'Этот код уже не работает. Создайте новый')
    if (share.owner !== me.id) throw new PacksError(403, 'Это не ваш код')
    const data = JSON.stringify(pack)
    // Ничего не поменялось — друзей зря не беспокоим, только продлеваем код
    const rev = (share.rev ?? 1) + ((await this.storage.get<string>(`sdata:${code}`)) === data ? 0 : 1)
    const at = this.now()
    await this.storage.put(`sdata:${code}`, data)
    await this.storage.put(`share:${code}`, { ...share, from: me.nick, name: pack.name, mc: pack.mc, loader: pack.loader, files: pack.files.length, at, rev })
    return { rev, expires: at + CODE_MS }
  }

  private async mine(owner: string) {
    return {
      codes: (await this.codes(owner)).map(({ code, share: { name, mc, loader, files, at, source } }) => ({ code, source, name, mc, loader, files, at, expires: at + CODE_MS })),
    }
  }

  private async drop(code: string) {
    await this.storage.delete(`share:${code}`)
    await this.storage.delete(`sdata:${code}`)
  }

  private async revoke(owner: string, code: string) {
    const share = await this.storage.get<Share>(`share:${code}`)
    if (share && share.owner !== owner) throw new PacksError(403, 'Это не ваш код')
    if (share) await this.drop(code)
    await this.storage.put(`shares:${owner}`, (await this.codes(owner)).map((c) => c.code))
    return this.mine(owner)
  }

  /** Раз в сутки: стереть просроченные коды. Описи при этом не читаем */
  async purge() {
    let removed = 0
    for (const [key, value] of (await this.storage.list?.({ prefix: 'share:' })) ?? []) {
      const share = value as Share
      if (share.at + CODE_MS > this.now()) continue
      await this.drop(key.slice('share:'.length))
      await this.storage.put(`shares:${share.owner}`, (await this.codes(share.owner)).map((c) => c.code))
      removed++
    }
    return { removed }
  }

  // ---------- Мои сборки ----------

  private async lib(owner: string): Promise<LibEntry[]> {
    return (await this.storage.get<LibEntry[]>(`libx:${owner}`)) ?? []
  }

  private libId(raw: unknown): string {
    const id = String(raw ?? '')
    if (!UUID.test(id)) throw new PacksError(400, 'Неверная сборка')
    return id
  }

  private async libPut(owner: string, rawId: unknown, raw: unknown) {
    const id = this.libId(rawId)
    const pack = cleanPack(raw)
    const data = JSON.stringify(pack)
    if ((await this.lib(owner)).filter((e) => e.id !== id).length >= MAX_LIB) {
      throw new PacksError(409, `В аккаунте помещается ${MAX_LIB} сборок. Удалите ненужные в «Моих сборках»`)
    }
    await this.storage.put(`lib:${owner}:${id}`, data)
    const entry: LibEntry = {
      id, name: pack.name, mc: pack.mc, loader: pack.loader, accent: pack.accent,
      files: pack.files.length, missing: pack.missing.length, at: this.now(),
    }
    // Список перечитываем после записи: рядом мог прийти запрос со второго компьютера
    await this.storage.put(`libx:${owner}`, [entry, ...(await this.lib(owner)).filter((e) => e.id !== id)])
    return { ok: true }
  }

  private async libGet(owner: string, rawId: unknown) {
    const data = await this.storage.get<string>(`lib:${owner}:${this.libId(rawId)}`)
    if (!data) throw new PacksError(404, 'Этой сборки в аккаунте уже нет')
    return { pack: JSON.parse(data) as Pack }
  }

  private async libRemove(owner: string, rawId: unknown) {
    const id = this.libId(rawId)
    await this.storage.delete(`lib:${owner}:${id}`)
    const packs = (await this.lib(owner)).filter((e) => e.id !== id)
    await this.storage.put(`libx:${owner}`, packs)
    return { packs }
  }
}
