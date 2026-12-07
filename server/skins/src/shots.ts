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
 *   POST /api/friends/shots/report {owner, id, reason}         [🔑] → {ok}        жалоба → очередь модерации
 * Админке: shots {nick} → {userId, shots}, shots/get {userId, id, kind, n} → {data},
 *          shots/delete {userId, id} → {shots} (игроку — уведомление).
 *
 * Модерация (ROADMAP 33): reports — очередь жалоб, reports/resolve {id, action: ok|remove|remove_ban},
 *          reports/shot {id, kind, n} — картинка из жалобы. shotban:<userId> — запрет загрузки до (мс),
 *          repn:<userId> — сколько жалоб на игрока всего.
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

/** Жалобы в очереди: последние MAX_REPORTS (открытые и разобранные) */
export const MAX_REPORTS = 300
/** Сколько открытых жалоб поднимают игрока наверх очереди */
export const HOT_REPORTS = 3
/** «Убрать и запретить загрузку» — на 7 дней */
export const SHOT_BAN_MS = 7 * 86_400_000

export interface Report {
  id: string
  /** Чей скриншот */
  owner: string
  ownerNick: string
  shot: string
  /** Кто пожаловался */
  by: string
  byNick: string
  reason: string
  at: number
  status: 'open' | 'ok' | 'removed' | 'removed_ban'
  closedBy?: string
  closedAt?: number
}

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
    const banned = await this.d.storage.get<number>(`shotban:${me.id}`)
    if (banned && banned > this.d.now()) {
      throw new ShotError(403, `Загружать скриншоты нельзя до ${new Date(banned).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} (по МСК) — решение модератора`)
    }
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

  /** Жалоба друга: в очередь модерации (ROADMAP 33) */
  async report(me: { id: string; nick: string }, body: Record<string, unknown>) {
    const owner = String(body.owner ?? '')
    const id = shotId(body.id)
    if (owner === me.id) throw new ShotError(400, 'Это ваш скриншот')
    if (!(await this.d.isFriend(me.id, owner))) throw new ShotError(403, 'Скриншоты видны только друзьям')
    if (!(await this.list(owner)).some((s) => s.id === id)) throw new ShotError(404, 'Скриншот уже убран')
    const list = await this.reports()
    if (list.some((r) => r.status === 'open' && r.shot === id && r.by === me.id)) return { ok: true }
    // Не больше 10 жалоб в час от одного игрока
    const hourAgo = this.d.now() - 3600_000
    if (list.filter((r) => r.by === me.id && r.at > hourAgo).length >= 10) throw new ShotError(429, 'Слишком много жалоб — подождите немного')
    const report: Report = {
      id: newId(),
      owner,
      ownerNick: (await this.d.nickOf(owner)) ?? '?',
      shot: id,
      by: me.id,
      byNick: me.nick,
      reason: String(body.reason ?? '').trim().slice(0, MAX_REASON),
      at: this.d.now(),
      status: 'open',
    }
    await this.d.storage.put('reports', [report, ...list].slice(0, MAX_REPORTS))
    await this.d.storage.put(`repn:${owner}`, ((await this.d.storage.get<number>(`repn:${owner}`)) ?? 0) + 1)
    return { ok: true }
  }

  // ---------- Модерация (ROADMAP 33) ----------

  async reports(): Promise<Report[]> {
    return (await this.d.storage.get<Report[]>('reports')) ?? []
  }

  /** Очередь: открытые жалобы (на кого 3+ — наверху), сколько жалоб на игрока всего; и 30 последних разобранных */
  async queue() {
    const list = await this.reports()
    const open = list.filter((r) => r.status === 'open')
    const perOwner = new Map<string, number>()
    for (const r of open) perOwner.set(r.owner, (perOwner.get(r.owner) ?? 0) + 1)
    const total: Record<string, number> = {}
    for (const owner of perOwner.keys()) total[owner] = (await this.d.storage.get<number>(`repn:${owner}`)) ?? 0
    const hot = (r: Report) => ((perOwner.get(r.owner) ?? 0) >= HOT_REPORTS ? 1 : 0)
    open.sort((a, b) => hot(b) - hot(a) || a.at - b.at)
    // Размер картинки — чтобы собрать её из кусков; null — скриншот уже убран
    const metas = new Map<string, ShotMeta>()
    for (const owner of perOwner.keys()) for (const m of await this.list(owner)) metas.set(m.id, m)
    return {
      open: open.map((r) => {
        const m = metas.get(r.shot)
        return { ...r, openOnOwner: perOwner.get(r.owner) ?? 0, totalOnOwner: total[r.owner] ?? 0, parts: m?.parts ?? null, thumbParts: m?.thumbParts ?? null }
      }),
      closed: list.filter((r) => r.status !== 'open').slice(0, 30),
    }
  }

  async reportById(id: unknown): Promise<Report> {
    const r = (await this.reports()).find((x) => x.id === id)
    if (!r) throw new ShotError(404, 'Жалоба не найдена')
    return r
  }

  /** Картинка из жалобы — модератор видит только то, на что пожаловались */
  async reportShot(body: Record<string, unknown>) {
    const r = await this.reportById(body.id)
    return this.read(r.owner, { ...body, id: r.shot })
  }

  /**
   * Решение по жалобе. ok — всё в порядке; remove — убрать скриншот (игроку уведомление);
   * remove_ban — ещё и запретить загрузку на 7 дней. Все открытые жалобы на этот скриншот закрываются.
   */
  async resolve(body: Record<string, unknown>, by: string) {
    const action = body.action
    if (action !== 'ok' && action !== 'remove' && action !== 'remove_ban') throw new ShotError(400, 'action: ok, remove или remove_ban')
    const r = await this.reportById(body.id)
    if (r.status !== 'open') throw new ShotError(409, 'Эту жалобу уже разобрали')
    const status: Report['status'] = action === 'ok' ? 'ok' : action === 'remove' ? 'removed' : 'removed_ban'
    if (action !== 'ok') {
      const exists = (await this.list(r.owner)).some((s) => s.id === r.shot)
      if (exists) await this.drop(r.owner, r.shot)
      if (action === 'remove_ban') await this.d.storage.put(`shotban:${r.owner}`, this.d.now() + SHOT_BAN_MS)
      await this.d.notify(
        r.owner,
        action === 'remove'
          ? 'Модератор убрал один из скриншотов из вашего профиля по жалобе.'
          : 'Модератор убрал скриншот из вашего профиля по жалобе. Загружать скриншоты нельзя 7 дней.',
      )
    }
    const list = (await this.reports()).map((x) =>
      x.status === 'open' && x.owner === r.owner && x.shot === r.shot ? { ...x, status, closedBy: by, closedAt: this.d.now() } : x,
    )
    await this.d.storage.put('reports', list)
    return this.queue()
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
