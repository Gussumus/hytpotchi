/**
 * Скриншоты в профиль (ROADMAP 28). Живут в хабе, видны только друзьям и только в лаунчере.
 *
 * Картинку лаунчер сжимает сам (JPEG) и шлёт кусками по ≤ PART_BYTES: у части российских провайдеров
 * соединение с Cloudflare обрывается после ~16 КБ, поэтому ни один запрос и ни один ответ не больше.
 * Рядом с картинкой — маленькая превью (обычно один кусок) для галереи.
 *
 *   POST /api/friends/shots/begin  {parts, thumbParts, w, h}   [🔑] → {id}        начать загрузку
 *   POST /api/friends/shots/part   {id, kind: f|t, n, data}    [🔑] → {ok}        кусок (base64)
 *   POST /api/friends/shots/finish {id}                        [🔑] → {shots}     все куски на месте — в профиль
 *   POST /api/friends/shots/list   {id?}                       [🔑] → {shots}     свои или друга
 *   POST /api/friends/shots/get    {owner, id, kind, n}        [🔑] → {data}      кусок картинки (себе и друзьям)
 *   POST /api/friends/shots/remove {id}                        [🔑] → {shots}     убрать свой
 *   POST /api/friends/shots/report {owner, id, reason}         [🔑] → {ok}        жалоба → обращение в поддержку
 * Админке: shots {nick} → {userId, shots}, shots/get {userId, id, kind, n} → {data},
 *          shots/delete {userId, id} → {shots} (игроку — уведомление).
 *
 * Хранилище: shots:<userId> — готовые [ShotMeta] (до MAX_SHOTS), shotup:<userId> — незаконченная загрузка,
 * shotp:<shotId>:<f|t><n> — куски (base64).
 */

export const MAX_SHOTS = 12
/** Кусок картинки, байт (base64 в JSON — около 12 КБ) */
export const PART_BYTES = 9000
/** Картинка не больше ~360 КБ, превью — ~18 КБ */
export const MAX_PARTS = 40
export const MAX_THUMB_PARTS = 2
/** Незаконченную загрузку держим час */
const UPLOAD_TTL = 3600_000
const MAX_REASON = 300

export interface ShotMeta {
  id: string
  at: number
  w: number
  h: number
  parts: number
  thumbParts: number
}

interface Upload extends ShotMeta {
  /** Пришедшие куски: f0, t0… */
  got: string[]
}

interface Storage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
}

interface Deps {
  storage: Storage
  now: () => number
  isFriend: (a: string, b: string) => Promise<boolean>
  /** Жалоба: сообщение в поддержку от имени игрока; false — слишком часто */
  report: (me: { id: string; nick: string }, text: string) => Promise<boolean>
  notify: (userId: string, text: string) => Promise<unknown>
  nickOf: (userId: string) => Promise<string | null>
}

export class ShotError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const ID_RE = /^[0-9a-f]{16}$/
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/

function newId() {
  const b = new Uint8Array(8)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

function int(v: unknown, min: number, max: number, what: string) {
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw new ShotError(400, `Некорректно: ${what}`)
  return n
}

function shotId(v: unknown) {
  const s = String(v ?? '')
  if (!ID_RE.test(s)) throw new ShotError(400, 'Нет такого скриншота')
  return s
}

function kindOf(v: unknown): 'f' | 't' {
  if (v === 'f' || v === 't') return v
  throw new ShotError(400, 'Некорректно: вид картинки')
}

/** Сколько байт в base64 */
function decodedSize(b64: string) {
  return Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)
}

export class Shots {
  private d: Deps
  constructor(deps: Deps) {
    this.d = deps
  }

  async list(userId: string): Promise<ShotMeta[]> {
    return (await this.d.storage.get<ShotMeta[]>(`shots:${userId}`)) ?? []
  }

  private async dropParts(meta: ShotMeta) {
    for (let n = 0; n < meta.parts; n++) await this.d.storage.delete(`shotp:${meta.id}:f${n}`)
    for (let n = 0; n < meta.thumbParts; n++) await this.d.storage.delete(`shotp:${meta.id}:t${n}`)
  }

  async begin(me: { id: string }, body: Record<string, unknown>) {
    if ((await this.list(me.id)).length >= MAX_SHOTS) throw new ShotError(409, `В профиле уже ${MAX_SHOTS} скриншотов — уберите какой-нибудь`)
    const old = await this.d.storage.get<Upload>(`shotup:${me.id}`)
    if (old) await this.dropParts(old)
    const up: Upload = {
      id: newId(),
      at: this.d.now(),
      w: int(body.w, 16, 4096, 'ширина'),
      h: int(body.h, 16, 4096, 'высота'),
      parts: int(body.parts, 1, MAX_PARTS, 'размер (слишком большая картинка)'),
      thumbParts: int(body.thumbParts, 1, MAX_THUMB_PARTS, 'размер превью'),
      got: [],
    }
    await this.d.storage.put(`shotup:${me.id}`, up)
    return { id: up.id }
  }

  private async upload(userId: string, id: string): Promise<Upload> {
    const up = await this.d.storage.get<Upload>(`shotup:${userId}`)
    if (!up || up.id !== id || this.d.now() - up.at > UPLOAD_TTL) throw new ShotError(410, 'Загрузка устарела — начните заново')
    return up
  }

  async part(me: { id: string }, body: Record<string, unknown>) {
    const up = await this.upload(me.id, shotId(body.id))
    const kind = kindOf(body.kind)
    const n = int(body.n, 0, (kind === 'f' ? up.parts : up.thumbParts) - 1, 'номер куска')
    const data = typeof body.data === 'string' ? body.data : ''
    if (!data || !B64_RE.test(data) || decodedSize(data) > PART_BYTES) throw new ShotError(400, 'Некорректный кусок картинки')
    // Повтор того же куска (обрыв связи) — просто перезаписываем
    await this.d.storage.put(`shotp:${up.id}:${kind}${n}`, data)
    if (!up.got.includes(`${kind}${n}`)) {
      up.got.push(`${kind}${n}`)
      await this.d.storage.put(`shotup:${me.id}`, up)
    }
    return { ok: true }
  }

  async finish(me: { id: string }, body: Record<string, unknown>) {
    const up = await this.upload(me.id, shotId(body.id))
    if (up.got.length !== up.parts + up.thumbParts) throw new ShotError(409, 'Дошли не все куски картинки — попробуйте ещё раз')
    const list = await this.list(me.id)
    if (list.length >= MAX_SHOTS) throw new ShotError(409, `В профиле уже ${MAX_SHOTS} скриншотов — уберите какой-нибудь`)
    const meta: ShotMeta = { id: up.id, at: this.d.now(), w: up.w, h: up.h, parts: up.parts, thumbParts: up.thumbParts }
    const shots = [meta, ...list]
    await this.d.storage.put(`shots:${me.id}`, shots)
    await this.d.storage.delete(`shotup:${me.id}`)
    return { shots }
  }

  /** Свои или друга */
  async view(me: { id: string }, body: Record<string, unknown>) {
    const owner = typeof body.id === 'string' && body.id ? body.id : me.id
    if (owner !== me.id && !(await this.d.isFriend(me.id, owner))) throw new ShotError(403, 'Скриншоты видны только друзьям')
    return { shots: await this.list(owner) }
  }

  private async read(owner: string, body: Record<string, unknown>) {
    const id = shotId(body.id)
    const meta = (await this.list(owner)).find((s) => s.id === id)
    if (!meta) throw new ShotError(404, 'Скриншот убрали из профиля')
    const kind = kindOf(body.kind)
    const n = int(body.n, 0, (kind === 'f' ? meta.parts : meta.thumbParts) - 1, 'номер куска')
    const data = await this.d.storage.get<string>(`shotp:${id}:${kind}${n}`)
    if (!data) throw new ShotError(404, 'Скриншот убрали из профиля')
    return { data }
  }

  async get(me: { id: string }, body: Record<string, unknown>) {
    const owner = String(body.owner ?? '')
    if (owner !== me.id && !(await this.d.isFriend(me.id, owner))) throw new ShotError(403, 'Скриншоты видны только друзьям')
    return this.read(owner, body)
  }

  private async drop(owner: string, id: string) {
    const list = await this.list(owner)
    const meta = list.find((s) => s.id === id)
    if (!meta) throw new ShotError(404, 'Скриншот уже убран')
    await this.dropParts(meta)
    const shots = list.filter((s) => s.id !== id)
    await this.d.storage.put(`shots:${owner}`, shots)
    return shots
  }

  async remove(me: { id: string }, body: Record<string, unknown>) {
    return { shots: await this.drop(me.id, shotId(body.id)) }
  }

  /** Жалоба друга: обращение в поддержку со ссылкой на скриншот */
  async report(me: { id: string; nick: string }, body: Record<string, unknown>) {
    const owner = String(body.owner ?? '')
    const id = shotId(body.id)
    if (owner === me.id) throw new ShotError(400, 'Это ваш скриншот')
    if (!(await this.d.isFriend(me.id, owner))) throw new ShotError(403, 'Скриншоты видны только друзьям')
    if (!(await this.list(owner)).some((s) => s.id === id)) throw new ShotError(404, 'Скриншот уже убран')
    const nick = (await this.d.nickOf(owner)) ?? '?'
    const reason = String(body.reason ?? '').trim().slice(0, MAX_REASON)
    const text = `Жалоба на скриншот в профиле игрока ${nick} (скриншот ${id}).${reason ? `\nПричина: ${reason}` : ''}\nУдалить — «Админ» → «Игроки» → ${nick} → «Скриншоты».`
    if (!(await this.d.report(me, text))) throw new ShotError(429, 'Слишком много сообщений в поддержку — подождите немного')
    return { ok: true }
  }

  // ---------- Админка ----------

  async adminList(userId: string) {
    return { userId, shots: await this.list(userId) }
  }

  async adminGet(body: Record<string, unknown>) {
    return this.read(String(body.userId ?? ''), body)
  }

  async adminDelete(body: Record<string, unknown>) {
    const userId = String(body.userId ?? '')
    const shots = await this.drop(userId, shotId(body.id))
    await this.d.notify(userId, 'Администратор убрал один из скриншотов из вашего профиля.')
    return { shots }
  }
}
