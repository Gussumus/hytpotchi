/**
 * Магазин косметики: покупка предмета навсегда через LAVA Business (https://developer.lava.ru).
 *
 *   POST /api/shop/buy {nick, item}     → {paymentId, url}   владелец ника; url — страница оплаты LAVA
 *   GET  /api/shop/payment/<id>         → {status, owned}    владелец ника; заодно перепроверяет счёт
 *   POST /api/shop/lava                 ← вебхуки LAVA (hookUrl счёта)
 *   GET  /shop/return                   ← сюда LAVA возвращает игрока после оплаты (successUrl/failUrl)
 *
 * paymentId — наш orderId счёта (UUID). Вебхукам не верим: из тела берём только номер заказа, а
 * статус сервер сам спрашивает у LAVA (POST /business/invoice/status) и выдаёт предмет, только если
 * счёт оплачен, магазин наш, а сумма — ровно цена предмета из нашей записи. Выдача идемпотентна.
 *
 * Подпись: каждый запрос к LAVA — заголовок Signature = hex(HMAC-SHA256(тело, секретный ключ)).
 * Вебхук LAVA подписывает тем же способом, но дополнительным ключом.
 *
 * Ключи магазина — секретами Worker'а (без первых двух магазин выключен, бесплатные предметы работают):
 *   npx wrangler secret put LAVA_SHOP_ID          id проекта (shopId)
 *   npx wrangler secret put LAVA_SECRET_KEY       секретный ключ — подпись наших запросов
 *   npx wrangler secret put LAVA_ADDITIONAL_KEY   дополнительный ключ — проверка подписи вебхуков
 *
 * KV: own:<ник> — купленные предметы, pay:<orderId> — наш счёт (ник, предметы, сумма, статус),
 *     pays:<ник> — номера счетов игрока (для админки), последние 50.
 *
 * Цена — с учётом акций (sales.ts). Покупка bundle_<акция> — набор: все предметы акции,
 * которых у игрока ещё нет, одним счётом.
 */
import { CATALOG } from './cosmetics.ts'
import { BUNDLE_PREFIX, bundleFor, salePrice, type ActiveSale } from './sales.ts'

/** Durable Object хаба — для статистики продаж (необязателен) */
interface HubNamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(req: Request): Promise<Response> }
}

export interface ShopEnv {
  SKINS: KVNamespace
  LAVA_SHOP_ID?: string
  LAVA_SECRET_KEY?: string
  LAVA_ADDITIONAL_KEY?: string
  FRIENDS?: HubNamespace
}

export const LAVA_API = 'https://api.lava.ru/business'

export interface Payment {
  nick: string
  /** Предмет или набор (bundle_<акция>) */
  item: string
  /** Что выдать после оплаты (для старых записей — только item) */
  items?: string[]
  /** Сумма в рублях */
  sum: number
  /** id счёта в LAVA */
  invoice?: string
  status: 'pending' | 'succeeded' | 'canceled'
  created: string
}

type LavaStatus = 'created' | 'success' | 'fail' | 'expired' | 'refund'

/** Ответ LAVA: {data, status, status_check} или {error, data: null} */
interface LavaResponse<T> {
  data: T | null
  error?: unknown
  status_check?: boolean | null
}

interface LavaInvoice {
  id: string
  url?: string
  status?: LavaStatus
  shop_id?: string
  order_id?: string
  amount?: number | string
}

export class ShopError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export const shopEnabled = (env: ShopEnv) => !!(env.LAVA_SHOP_ID && env.LAVA_SECRET_KEY)

/** Цена предмета в рублях с учётом акций (0 — бесплатный), undefined — такого нет */
export function priceOf(id: string, sales: ActiveSale[] = []): number | undefined {
  return salePrice(id, sales)
}

/** Записать продажу в статистику хаба. Ошибки не мешают выдаче */
async function recordSale(env: ShopEnv, items: string[], sum: number) {
  if (!env.FRIENDS) return
  try {
    await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
      new Request('https://hub/internal/admin/sale', { method: 'POST', body: JSON.stringify({ items, sum }) }),
    )
  } catch (e) {
    console.error('Статистика продаж', e)
  }
}

/** Номера счетов игрока, новые первыми */
export async function paymentsOf(env: ShopEnv, nick: string): Promise<string[]> {
  return JSON.parse((await env.SKINS.get(`pays:${nick.toLowerCase()}`)) ?? '[]') as string[]
}

/** Купленные игроком предметы */
export async function owned(env: ShopEnv, nick: string): Promise<string[]> {
  const raw = await env.SKINS.get(`own:${nick.toLowerCase()}`)
  return raw ? (JSON.parse(raw) as string[]) : []
}

/** Заменить список купленного целиком (админка) */
export async function setOwned(env: ShopEnv, nick: string, list: string[]): Promise<void> {
  await env.SKINS.put(`own:${nick.toLowerCase()}`, JSON.stringify(list))
}

async function grant(env: ShopEnv, nick: string, items: string[]): Promise<string[]> {
  const list = await owned(env, nick)
  const add = items.filter((id) => !list.includes(id))
  if (add.length) {
    list.push(...add)
    await env.SKINS.put(`own:${nick.toLowerCase()}`, JSON.stringify(list))
  }
  return list
}

/** hex(HMAC-SHA256(body, key)) — подпись LAVA */
export async function lavaSign(body: string, key: string): Promise<string> {
  const enc = new TextEncoder()
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(body)))
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Сравнение подписей без утечки времени */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function lava<T>(env: ShopEnv, method: string, params: Record<string, unknown>): Promise<T> {
  // Подписываем ровно ту строку, что уходит в теле
  const body = JSON.stringify(params)
  const res = await fetch(`${LAVA_API}/${method}`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      signature: await lavaSign(body, env.LAVA_SECRET_KEY!),
    },
    body,
  })
  const json = (await res.json().catch(() => null)) as LavaResponse<T> | null
  if (!res.ok || !json?.data) {
    console.error('LAVA', method, res.status, JSON.stringify(json?.error ?? json).slice(0, 300))
    throw new ShopError('Платёжный сервис не ответил — попробуйте позже', 502)
  }
  return json.data
}

/** Создать счёт за предмет или набор акции. Возвращает страницу оплаты LAVA */
export async function createPayment(env: ShopEnv, nick: string, item: string, origin: string, sales: ActiveSale[] = []) {
  if (!shopEnabled(env)) throw new ShopError('Магазин пока не работает', 503)
  const have = await owned(env, nick)
  let items: string[]
  let price: number
  let name: string
  if (item.startsWith(BUNDLE_PREFIX)) {
    const bundle = bundleFor(item.slice(BUNDLE_PREFIX.length), have, sales)
    if (!bundle) throw new ShopError('Эта акция уже закончилась', 404)
    if (bundle.items.length === 0) throw new ShopError('Все предметы этого набора уже куплены', 409)
    items = bundle.items
    price = bundle.price
    name = `набор «${bundle.name}»`
  } else {
    const p = priceOf(item, sales)
    if (p === undefined) throw new ShopError('Такого предмета нет', 404)
    if (p <= 0) throw new ShopError('Этот предмет бесплатный', 400)
    if (have.includes(item)) throw new ShopError('Этот предмет уже куплен', 409)
    items = [item]
    price = p
    name = `«${CATALOG.find((c) => c.id === item)!.name}»`
  }
  const orderId = crypto.randomUUID()
  const record: Payment = { nick: nick.toLowerCase(), item, items, sum: price, status: 'pending', created: new Date().toISOString() }
  // Запись — до счёта: вебхук может прийти раньше, чем мы получим ответ
  await env.SKINS.put(`pay:${orderId}`, JSON.stringify(record))
  const pays = await paymentsOf(env, nick)
  await env.SKINS.put(`pays:${nick.toLowerCase()}`, JSON.stringify([orderId, ...pays].slice(0, 50)))
  const invoice = await lava<LavaInvoice>(env, 'invoice/create', {
    sum: price,
    orderId,
    shopId: env.LAVA_SHOP_ID,
    hookUrl: `${origin}/api/shop/lava`,
    successUrl: `${origin}/shop/return`,
    failUrl: `${origin}/shop/return?fail=1`,
    comment: `Косметика Hytpotchi ${name} для ${nick}`.slice(0, 128),
    customFields: JSON.stringify({ nick: record.nick, item }),
  })
  if (!invoice.url) throw new ShopError('Платёжный сервис не дал ссылку на оплату', 502)
  record.invoice = invoice.id
  await env.SKINS.put(`pay:${orderId}`, JSON.stringify(record))
  return { paymentId: orderId, url: invoice.url }
}

/** Наш счёт по orderId (ник владельца, предмет, статус) */
export async function paymentRecord(env: ShopEnv, id: string): Promise<Payment | null> {
  if (!/^[0-9a-f-]{20,64}$/.test(id)) return null
  const raw = await env.SKINS.get(`pay:${id}`)
  return raw ? (JSON.parse(raw) as Payment) : null
}

/**
 * Перепроверить счёт у LAVA и, если оплачен, выдать предмет. Вызывается из вебхука
 * и когда лаунчер спрашивает статус (если вебхук потерялся).
 */
export async function settle(env: ShopEnv, id: string): Promise<Payment['status'] | null> {
  const record = await paymentRecord(env, id)
  if (!record) return null
  if (record.status !== 'pending' || !shopEnabled(env)) return record.status
  const inv = await lava<LavaInvoice>(env, 'invoice/status', { shopId: env.LAVA_SHOP_ID, orderId: id })
  if (inv.order_id !== id || inv.shop_id !== env.LAVA_SHOP_ID) return record.status
  if (inv.status === 'fail' || inv.status === 'expired' || inv.status === 'refund') {
    record.status = 'canceled'
  } else if (inv.status === 'success' && Number(inv.amount) === record.sum) {
    const items = record.items ?? [record.item]
    await grant(env, record.nick, items)
    record.status = 'succeeded'
    await recordSale(env, items, record.sum)
  } else {
    return record.status
  }
  await env.SKINS.put(`pay:${id}`, JSON.stringify(record))
  return record.status
}

/** Вебхук LAVA: проверяем подпись дополнительным ключом и берём из тела только номер заказа */
export async function handleNotification(env: ShopEnv, request: Request): Promise<Response> {
  const raw = await request.text()
  if (env.LAVA_ADDITIONAL_KEY) {
    const got = (request.headers.get('signature') ?? request.headers.get('authorization') ?? '').trim().toLowerCase()
    if (!sameHex(got, await lavaSign(raw, env.LAVA_ADDITIONAL_KEY))) {
      console.error('Вебхук LAVA: неверная подпись')
      return new Response('bad signature', { status: 401 })
    }
  }
  let body: { order_id?: unknown; orderId?: unknown } | null = null
  try {
    body = JSON.parse(raw)
  } catch {}
  const id = typeof body?.order_id === 'string' ? body.order_id : typeof body?.orderId === 'string' ? body.orderId : ''
  try {
    await settle(env, id)
  } catch (e) {
    // 5xx — LAVA пришлёт вебхук ещё раз
    console.error('Вебхук LAVA', id, e)
    return new Response('retry', { status: 500 })
  }
  return new Response('ok')
}

/** Страница, куда LAVA возвращает игрока после оплаты */
export function returnPage(fail = false): Response {
  const [title, text] = fail
    ? ['Оплата не прошла', 'Деньги не списаны. Попробуйте ещё раз из лаунчера Hytpotchi — вкладка «Косметика». Это окно можно закрыть.']
    : ['Спасибо!', 'Если оплата прошла, предмет появится в лаунчере Hytpotchi через несколько секунд — во вкладке «Косметика». Это окно можно закрыть.']
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Hytpotchi — оплата</title><style>body{font:16px system-ui,sans-serif;background:#111418;color:#e8eaed;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:420px;padding:24px;text-align:center}h1{font-size:22px;font-weight:600}p{color:#9aa0a6;line-height:1.5}</style></head>
<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}
