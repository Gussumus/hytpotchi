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
 *     pays:<ник> — номера счетов игрока (для админки), последние 50,
 *     pend:<orderId> — счёт ждёт оплаты: крон раз в 5 минут перепроверяет его у LAVA (settlePending),
 *     если вебхук не дошёл. Исчезает, когда счёт оплачен или отменён, или сам через 2 дня.
 *     rfd:<orderId> — идёт возврат (ROADMAP 5): крон ждёт от LAVA статус refund и забирает предмет.
 *
 * Возврат денег (ROADMAP 5). Метода возврата в API LAVA нет — деньги возвращают в кабинете LAVA.
 * Админ жмёт «Вернуть деньги» с причиной → счёт `refunding` (повторное нажатие ничего не делает).
 * Как только LAVA покажет у счёта статус refund (вебхук или крон), предмет забирается, счёт —
 * `refunded`. Если LAVA статус не пришлёт, админ подтверждает возврат сам («Деньги вернул»).
 * Пока возврат не подтверждён, предмет остаётся у игрока; возврат можно отменить.
 *
 * Цена — с учётом акций (sales.ts). Покупка bundle_<акция> — набор: все предметы акции,
 * которых у игрока ещё нет, одним счётом.
 *
 * Подарок (ROADMAP 15): счёт с полем to — получатель записан при создании и потом не меняется, платит
 * и видит статус даритель (nick). Предмет — получателю только после оплаты. Если к оплате у получателя
 * предмет уже есть — он достаётся дарителю; есть и у него — владельцу сообщение (notify), деньги
 * возвращаются вручную в LAVA. Получатель узнаёт о подарке: gnew:<ник> — новые подарки (GET /api/shop/gifts).
 */
import { CATALOG } from './cosmetics.ts'
import { addSpent } from './badges.ts'
import { BUNDLE_PREFIX, bundleFor, salePrice, type ActiveSale } from './sales.ts'
import { modelAuthors } from './cosmetics-custom.ts'
import { makerShares } from './makers.ts'
import { exclusiveItems, extendPlus, PLUS_DAYS, PLUS_ITEM, plusConfig, plusDiscountFor, plusPrice, shortenPlus } from './plus.ts'
import type { ClaimKind, ClaimResult } from './payclaim.ts'

/** Durable Object хаба — для статистики продаж (необязателен) */
interface HubNamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(req: Request): Promise<Response> }
}

import { wallet } from './wallet.ts'
export interface ShopEnv {
  COIN_STORE?:string
  SKINS: KVNamespace
  LAVA_SHOP_ID?: string
  LAVA_SECRET_KEY?: string
  LAVA_ADDITIONAL_KEY?: string
  FRIENDS?: HubNamespace
}

export const LAVA_API = 'https://api.lava.ru/business'

export interface Payment {
  walletId?:string
  coins?:boolean
  attempt?:string
  nick: string
  /** Предмет или набор (bundle_<акция>) */
  item: string
  /** Что выдать после оплаты (для старых записей — только item) */
  items?: string[]
  /** Сумма в рублях */
  sum: number
  /** id счёта в LAVA */
  invoice?: string
  status: 'pending' | 'succeeded' | 'canceled' | 'refunding' | 'refunded'
  created: string
  /** Когда оплачен (ISO) — для «Денег» и чеков (ROADMAP 35) */
  paid?: string
  /** Возврат денег: кто начал, почему; done — когда подтверждён (lava — статус от LAVA, manual — админ) */
  refund?: { reason: string; by: string; at: string; done?: string; how?: 'lava' | 'manual'; doneBy?: string }
  /** Подарок: кому (ник в нижнем регистре) */
  to?: string
  /** Ники как их написали — для истории покупок */
  toName?: string
  fromName?: string
  /** Кому достался оплаченный подарок: получателю, дарителю (у получателя уже был) или никому (был у обоих) */
  gift?: 'to' | 'payer' | 'none'
}

/** Сообщить владельцу о спорном подарке (Telegram и журнал админов) */
export type Notify = (text: string) => Promise<void>

/** Новый подарок для уведомления получателя */
export interface GiftNotice {
  id: string
  from: string
  item: string
  at: string
}

/** gnew:<ник> — подарки, о которых получатель ещё не знает (последние 20) */
export async function newGifts(env: ShopEnv, nick: string): Promise<GiftNotice[]> {
  return JSON.parse((await env.SKINS.get(`gnew:${nick.toLowerCase()}`)) ?? '[]') as GiftNotice[]
}

export async function clearNewGifts(env: ShopEnv, nick: string): Promise<void> {
  await env.SKINS.delete(`gnew:${nick.toLowerCase()}`)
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
async function recordSale(env: ShopEnv, items: string[], sum: number, nick?: string, orderId?: string) {
  if (!env.FRIENDS) return
  try {
    // 3D-модельерам — доля их предметов в сумме счёта (процент начислит хаб, makers.ts)
    let makers: ReturnType<typeof makerShares> = []
    if (orderId && items.length) {
      const { authors, prices } = await modelAuthors(env)
      if (Object.keys(authors).length) {
        const all = { ...Object.fromEntries(CATALOG.map((c) => [c.id, c.price])), ...prices }
        makers = makerShares(items, sum, authors, all)
      }
    }
    await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
      new Request('https://hub/internal/admin/sale', { method: 'POST', body: JSON.stringify({ items, sum, nick, orderId, makers }) }),
    )
  } catch (e) {
    console.error('Статистика продаж', e)
  }
}

/** Уведомление игроку в колокольчик (inbox.ts в хабе). Ошибки не мешают выдаче */
async function notifyHub(env: ShopEnv, nick: string, kind: string, text: string, from?: string) {
  if (!env.FRIENDS) return
  try {
    await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
      new Request('https://hub/internal/admin/notify', { method: 'POST', body: JSON.stringify({ nick, kind, text, from }) }),
    )
  } catch (e) {
    console.error('Уведомление игроку', e)
  }
}

/**
 * Застолбить счёт в хабе перед начислением (payclaim.ts, аудит 1.1): начисляет только первый из
 * вебхука, лаунчера и крона. Хаб не ответил — ошибка (вебхук LAVA повторит, лаунчер спросит снова):
 * лучше начислить чуть позже, чем дважды. Без хаба (старая настройка, часть тестов) — как раньше.
 */
async function claimOrder(env: ShopEnv, kind: ClaimKind, orderId: string): Promise<ClaimResult> {
  if (!env.FRIENDS) return { go: true, done: false }
  const res = await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
    new Request('https://hub/internal/admin/pay/claim', { method: 'POST', body: JSON.stringify({ kind, orderId }) }),
  )
  if (!res.ok) throw new Error(`Столб оплаты: хаб ответил ${res.status}`)
  return (await res.json()) as ClaimResult
}

/** Начислено и записано: закрыть столб. Не вышло — не страшно, счёт в KV уже не «ждёт оплаты» */
async function closeClaim(env: ShopEnv, kind: ClaimKind, orderId: string, owner: string | undefined) {
  if (!env.FRIENDS || !owner) return
  try {
    await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
      new Request('https://hub/internal/admin/pay/done', { method: 'POST', body: JSON.stringify({ kind, orderId, owner }) }),
    )
  } catch (e) {
    console.error('Столб оплаты: закрыть', orderId, e)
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

export async function grant(env: ShopEnv, nick: string, items: string[]): Promise<string[]> {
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

export class InvoiceDeclined extends ShopError {}

export async function lava<T>(env: ShopEnv, method: string, params: Record<string, unknown>): Promise<T> {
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
    if(method==='invoice/create'&&[400,422].includes(res.status)&&json?.error&&!json.data)
      throw new InvoiceDeclined('Сервис отклонил создание счёта. Проверьте сумму и повторите попытку.',502)
    throw new ShopError('Платёжный сервис не ответил — попробуйте позже', 502)
  }
  return json.data
}

/** Создать счёт за предмет или набор акции. Возвращает страницу оплаты LAVA */
export async function createPayment(
  env: ShopEnv,
  nick: string,
  item: string,
  origin: string,
  sales: ActiveSale[] = [],
  to?: string,
  /** Куда LAVA вернёт игрока после оплаты (без VPN — через сайт, sitelink.ts publicBase); вебхук — всегда origin */
  back: string = origin,
  pay?:{uid:string;attempt:string;confirm:number;topup?:boolean;quote?:boolean},
) {
  if (!shopEnabled(env)) throw new ShopError('Магазин пока не работает', 503)
  if (to !== undefined && item.startsWith(BUNDLE_PREFIX)) throw new ShopError('Наборы пока нельзя дарить — подарите предметы по одному', 400)
  if (to !== undefined && to.toLowerCase() === nick.toLowerCase()) throw new ShopError('Себе подарить нельзя — просто купите предмет', 400)
  // Для подарка «уже есть» — у получателя
  const have = await owned(env, to ?? nick)
  let items: string[]
  let price: number
  let name: string
  if(pay?.topup){
    if(to||item!=='coins'||!Number.isSafeInteger(pay.confirm)||pay.confirm<10||pay.confirm>10000)throw new ShopError('Пополнение от 10 до 10 000 ₽',400)
    price=pay.confirm
    items=[]
    name='Пополнение на '+price+' монет'
  }else if (item.startsWith(BUNDLE_PREFIX)) {
    // Предмет месяца Plus в набор не входит (не продаётся) — исключаем до расчёта, чтобы скидка набора
    // не досталась единственному оставшемуся; подписчику — по каждому предмету бо́льшая из скидок
    const exclusive = exclusiveItems(await plusConfig(env))
    const id = item.slice(BUNDLE_PREFIX.length)
    if (bundleFor(id, have, sales)?.items.length === 0) throw new ShopError('Все предметы этого набора уже куплены', 409)
    const bundle = bundleFor(id, [...have, ...exclusive], sales)
    if (!bundle) throw new ShopError('Этого набора уже нет в продаже', 404)
    items = bundle.items
    if (items.length === 0) throw new ShopError('В этом наборе не осталось предметов, которые можно купить', 409)
    const discount = await plusDiscountFor(env, nick)
    price = items.reduce((sum, id) => sum + plusPrice(CATALOG.find((c) => c.id === id)?.price ?? 0, bundle.prices[id] ?? 0, discount), 0)
    if (price <= 0) throw new ShopError('Этот набор бесплатный', 400)
    name = `набор «${bundle.name}»`
  } else if (item === PLUS_ITEM) {
    // Подписка Plus (ROADMAP 26): предметов нет — после оплаты продлевается подписка (себе или получателю)
    const c = await plusConfig(env)
    items = []
    price = c.price
    name = 'Hytpotchi Plus на 30 дней'
  } else if (item.startsWith('theme_')) {
    // Тема лаунчера (ROADMAP 20): цену ставит админ при публикации (themes:prices — пишет admin-routes)
    const prices = JSON.parse((await env.SKINS.get('themes:prices')) ?? '{}') as Record<string, { price: number; name: string }>
    const t = prices[item]
    if (!t) throw new ShopError('Этой темы нет в магазине', 404)
    if (have.includes(item)) throw new ShopError(to !== undefined ? `У ${to} уже есть эта тема` : 'Эта тема уже куплена', 409)
    items = [item]
    price = t.price
    name = `тему «${t.name}»`
  } else {
    let p = priceOf(item, sales)
    if (p === undefined) throw new ShopError('Такого предмета нет', 404)
    // Предмет месяца Plus в магазине не продаётся
    if (exclusiveItems(await plusConfig(env)).has(item)) throw new ShopError('Этот предмет — только для подписчиков Plus (предмет месяца)', 403)
    // Подписчику Plus — его скидка, если она больше скидки акции (не складываются)
    const base = CATALOG.find((c) => c.id === item)!.price
    p = plusPrice(base, p, await plusDiscountFor(env, nick))
    if (p <= 0) throw new ShopError('Этот предмет бесплатный', 400)
    if (have.includes(item)) throw new ShopError(to !== undefined ? `У ${to} уже есть этот предмет` : 'Этот предмет уже куплен', 409)
    items = [item]
    price = p
    name = `«${CATALOG.find((c) => c.id === item)!.name}»`
  }
  const orderId = crypto.randomUUID()
  const record: Payment = { nick: nick.toLowerCase(), item, items, sum: price, status: 'pending', created: new Date().toISOString() }
  if (to !== undefined) Object.assign(record, { to: to.toLowerCase(), toName: to, fromName: nick })
  if(pay){
    if(pay.quote)return {paymentId:'',url:'',price}
    if(!Number.isSafeInteger(price)||price<1||price!==pay.confirm)throw new ShopError('Цена изменилась. Сейчас '+price+' монет. Обновите магазин.',409)
    record.walletId=pay.uid
    if(!pay.topup){
      record.coins=true
      record.attempt=pay.attempt
      // Keep the reservation separate from the final receipt. KV throttles repeated writes to one key.
      await env.SKINS.put('reserved:'+orderId,JSON.stringify(record))
      const debit=await wallet(env,{action:'spend',uid:pay.uid,attempt:pay.attempt,reserve:true,id:orderId,sum:price,item})
      if(debit.error||debit.duplicate){
        await env.SKINS.delete('reserved:'+orderId)
        if(debit.error)throw new ShopError(debit.error,409)
        return {paymentId:debit.order!,url:''}
      }
      await env.SKINS.put(PENDING_PREFIX+orderId,'1',{expirationTtl:PENDING_TTL})
      await raiseFlag(env,PENDING_FLAG)
      const list=await paymentsOf(env,nick)
      await env.SKINS.put('pays:'+record.nick,JSON.stringify([orderId,...list].slice(0,50)))
      await settle(env,orderId)
      return {paymentId:orderId,url:''}
    }
  }
  // Запись — до счёта: вебхук может прийти раньше, чем мы получим ответ
  await env.SKINS.put(`pay:${orderId}`, JSON.stringify(record))
  const pays = await paymentsOf(env, nick)
  await env.SKINS.put(`pays:${nick.toLowerCase()}`, JSON.stringify([orderId, ...pays].slice(0, 50)))
  const invoice = await lava<LavaInvoice>(env, 'invoice/create', {
    sum: price,
    orderId,
    shopId: env.LAVA_SHOP_ID,
    hookUrl: `${origin}/api/shop/lava`,
    successUrl: `${back}/shop/return`,
    failUrl: `${back}/shop/return?fail=1`,
    comment: (pay?.topup ? name+' · '+nick : to !== undefined ? `Подарок Hytpotchi ${name} от ${nick} для ${to}` : item === PLUS_ITEM ? `${name} для ${nick}` : `Косметика Hytpotchi ${name} для ${nick}`).slice(0, 128),
    customFields: JSON.stringify(to !== undefined ? { nick: record.nick, item, to: record.to } : { nick: record.nick, item }),
  })
  if (!invoice.url) throw new ShopError('Платёжный сервис не дал ссылку на оплату', 502)
  record.invoice = invoice.id
  await env.SKINS.put(`pay:${orderId}`, JSON.stringify(record))
  // Счёт ждёт оплаты — крон будет перепроверять его, даже если вебхук LAVA не дойдёт,
  // а игрок закроет лаунчер или купил на сайте (там статус никто не спрашивает)
  await env.SKINS.put(`${PENDING_PREFIX}${orderId}`, '1', { expirationTtl: PENDING_TTL })
  await raiseFlag(env, PENDING_FLAG)
  return { paymentId: orderId, url: invoice.url }
}

/**
 * Флаги очередей крона: flag:pend — есть неоплаченные счета, flag:rfd — есть начатые возвраты.
 * Список ключей KV на бесплатном тарифе Cloudflare — всего 1000 в сутки, а чтение — 100 000,
 * поэтому крон сначала читает флаг и смотрит список, только если в очереди что-то есть.
 * Значение — время последней постановки в очередь; 'idle' — очередь пуста.
 * Флага нет вовсе (сервер только что обновился) — крон один раз смотрит список и заводит флаг.
 */
export const PENDING_FLAG = 'flag:pend'
export const REFUND_FLAG = 'flag:rfd'
/** Флаг поднят недавно — не переписываем на каждом счёте (запись в KV — 1000 в сутки) */
const FLAG_REFRESH_MS = 5 * 60_000
/**
 * Опустить флаг, только если в очередь давно никто не вставал: новый ключ появляется в списке KV
 * с задержкой до минуты, и пустой список сразу после нового счёта ещё ничего не значит
 */
const FLAG_QUIET_MS = 10 * 60_000

async function raiseFlag(env: ShopEnv, flag: string, now = Date.now()) {
  const raw = await env.SKINS.get(flag)
  const at = raw === null || raw === 'idle' ? NaN : Number(raw)
  if (Number.isFinite(at) && now - at >= 0 && now - at < FLAG_REFRESH_MS) return
  await env.SKINS.put(flag, String(now))
}

/** Очередь пуста: опустить флаг, если за это время никто не встал в очередь */
async function lowerFlag(env: ShopEnv, flag: string, seen: string | null, now = Date.now()) {
  if (seen === 'idle') return
  const at = Number(seen)
  if (seen !== null && Number.isFinite(at) && now - at < FLAG_QUIET_MS) return
  // Пока смотрели список, могли выставить новый счёт — тогда флаг не трогаем
  if ((await env.SKINS.get(flag)) !== seen) return
  await env.SKINS.put(flag, 'idle')
}

/** pend:<orderId> — счёт ещё не оплачен и не отменён; сам исчезает через PENDING_TTL */
export const PENDING_PREFIX = 'pend:'
export const PENDING_TTL = 2 * 86_400
/** Сколько счетов перепроверять за один запуск крона (лимит подзапросов воркера) */
export const PENDING_PER_RUN = 20

/**
 * Крон раз в 10 минут: перепроверить у LAVA счета, которые ещё ждут оплаты, и выдать оплаченное.
 * Страховка на случай, если вебхук LAVA не дошёл (у части провайдеров соединения с Cloudflare
 * обрываются). Возвращает, сколько счетов проверено и сколько завершилось.
 */
export async function settlePending(env: ShopEnv, notify?: Notify): Promise<{ checked: number; done: number }> {
  if (!shopEnabled(env)) return { checked: 0, done: 0 }
  const flag = await env.SKINS.get(PENDING_FLAG)
  if (flag === 'idle') return { checked: 0, done: 0 }
  const page = await env.SKINS.list({ prefix: PENDING_PREFIX, limit: PENDING_PER_RUN })
  if (page.keys.length === 0) await lowerFlag(env, PENDING_FLAG, flag)
  let done = 0
  for (const { name } of page.keys) {
    const id = name.slice(PENDING_PREFIX.length)
    try {
      const status = await settle(env, id, notify)
      if (status !== 'pending') done++
    } catch (e) {
      // LAVA не ответила — попробуем в следующий раз
      console.error('Перепроверка счёта', id, e)
    }
  }
  return { checked: page.keys.length, done }
}

/** Наш счёт по orderId (ник владельца, предмет, статус) */
export async function paymentRecord(env: ShopEnv, id: string): Promise<Payment | null> {
  if (!/^[0-9a-f-]{20,64}$/.test(id)) return null
  const raw = await env.SKINS.get(`pay:${id}`)??await env.SKINS.get('reserved:'+id)
  return raw ? (JSON.parse(raw) as Payment) : null
}

/**
 * Перепроверить счёт у LAVA и, если оплачен, выдать предмет. Вызывается из вебхука
 * и когда лаунчер спрашивает статус (если вебхук потерялся).
 */
export async function settle(env: ShopEnv, id: string, notify?: Notify): Promise<Payment['status'] | null> {
  const record = await paymentRecord(env, id)
  if (!record) {
    if (/^[0-9a-f-]{20,64}$/.test(id)) await env.SKINS.delete(`${PENDING_PREFIX}${id}`)
    return null
  }
  if (record.status === 'refunding') {
    await env.SKINS.delete(`${PENDING_PREFIX}${id}`)
    if(record.coins)return (await finishRefund(env,id,'manual','Кошелёк',notify)).status
    if (!shopEnabled(env)) return record.status
    const inv = await lava<LavaInvoice>(env, 'invoice/status', { shopId: env.LAVA_SHOP_ID, orderId: id })
    if (inv.order_id === id && inv.shop_id === env.LAVA_SHOP_ID && inv.status === 'refund') {
      try {
        return (await finishRefund(env, id, 'lava', 'LAVA', notify)).status
      } catch (e) {
        // Возврат прямо сейчас проводит админ или другой запуск крона
        if (e instanceof ShopError && e.status === 409) return record.status
        throw e
      }
    }
    return record.status
  }
  if (record.status !== 'pending') {
    if(record.coins&&record.status==='succeeded')await wallet(env,{action:'finish',uid:record.walletId!,id})
    await env.SKINS.delete(`${PENDING_PREFIX}${id}`)
    return record.status
  }
  if (!shopEnabled(env)&&!record.coins) return record.status
  if(record.coins){
    const paid=await wallet(env,{uid:record.walletId!,action:'lookup',attempt:record.attempt})
    if(paid.order!==id)return record.status
  }
  const inv = record.coins?{order_id:id,shop_id:env.LAVA_SHOP_ID,status:'success',amount:record.sum}:await lava<LavaInvoice>(env, 'invoice/status', { shopId: env.LAVA_SHOP_ID, orderId: id })
  if (inv.order_id !== id || inv.shop_id !== env.LAVA_SHOP_ID) return record.status
  let owner: string | undefined
  if (inv.status === 'fail' || inv.status === 'expired' || inv.status === 'refund') {
    record.status = 'canceled'
  } else if (inv.status === 'success' && Number(inv.amount) === record.sum) {
    // Начисляет только застолбивший счёт первым; остальные отвечают, что видно сейчас
    const claim = await claimOrder(env, 'pay', id)
    if (!claim.go) return claim.done ? 'succeeded' : record.status
    owner = claim.owner
    if (claim.takeover) console.log('Счёт забран у упавшего обработчика', id)
    const items = record.items ?? [record.item]
    if(record.item==='coins'&&record.walletId){
      const credit=await wallet(env,{action:'credit',uid:record.walletId,id,sum:record.sum,item:record.item})
      if(credit.error)throw new ShopError(credit.error,409)
    }else if (record.item === PLUS_ITEM) {
      // Plus: продлить себе или получателю подарка
      const holder = record.to ?? record.nick
      await extendPlus(env, holder, PLUS_DAYS, { kind: record.to ? 'gift' : 'paid', orderId: id, ...(record.to && { by: record.fromName ?? record.nick }) })
      if (record.to) {
        record.gift = 'to'
        await env.SKINS.put(`gave:${record.nick.toLowerCase()}`, '1')
        await env.SKINS.put(`gotgift:${record.to}`, '1')
        const pays = await paymentsOf(env, record.to)
        if (!pays.includes(id)) await env.SKINS.put(`pays:${record.to}`, JSON.stringify([id, ...pays].slice(0, 50)))
        await notifyHub(env, record.to, 'gift', `${record.fromName ?? record.nick} подарил(а) вам Hytpotchi Plus на 30 дней ⭐`, record.fromName ?? record.nick)
      } else {
        await notifyHub(env, record.nick, 'gift', '⭐ Hytpotchi Plus продлён на 30 дней — спасибо!')
      }
    } else if (record.to) {
      await settleGift(env, id, record, items, notify)
    } else {
      await grant(env, record.nick, items)
    }
    // Значок «Спонсор» (badges.ts): сумма покупок — до записи счёта оплаченным, чтобы не посчитать дважды
    if(record.item!=='coins')await addSpent(env, record.nick, record.sum, id)
    record.status = 'succeeded'
    record.paid = new Date().toISOString()
    // nick и номер счёта — чтобы начислить блогеру, если покупатель пришёл по его коду (ROADMAP 31)
    if(record.item!=='coins')await recordSale(env, items, record.sum, record.nick, id)
  } else {
    return record.status
  }
  await env.SKINS.put(`pay:${id}`, JSON.stringify(record))
  await env.SKINS.delete(`${PENDING_PREFIX}${id}`)
  if (record.status === 'succeeded') {
    if(record.coins){
      await wallet(env,{action:'finish',uid:record.walletId!,id})
      await env.SKINS.delete('reserved:'+id)
    }
    else await syncLedger(env, id, record)
    await closeClaim(env, 'pay', id, owner)
  }
  return record.status
}

/** Копия оплаченного счёта в журнал «Денег» хаба (ROADMAP 35). Ошибки не мешают оплате и возврату */
async function syncLedger(env: ShopEnv, id: string, record: Payment) {
  if (!env.FRIENDS) return
  try {
    await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
      new Request('https://hub/internal/admin/ledger', { method: 'POST', body: JSON.stringify({ id, record }) }),
    )
  } catch (e) {
    console.error('Журнал «Денег»', e)
  }
}

/** rfd:<orderId> — идёт возврат; крон ждёт от LAVA статус refund. Сам исчезает через 60 дней */
export const REFUND_PREFIX = 'rfd:'
const REFUND_TTL = 60 * 86_400

const itemName = (record: Payment) =>
  record.item==='coins'?'пополнение кошелька':record.item === PLUS_ITEM ? 'Hytpotchi Plus' : record.item.startsWith(BUNDLE_PREFIX) ? 'набор' : `«${CATALOG.find((c) => c.id === record.item)?.name ?? record.item}»`

/** Начать возврат оплаченного счёта: дальше — вернуть деньги в кабинете LAVA */
export async function startRefund(env: ShopEnv, id: string, by: string, reason: unknown): Promise<Payment> {
  const record = await paymentRecord(env, id)
  if (!record) throw new ShopError('Счёт не найден', 404)
  const why = typeof reason === 'string' ? reason.trim() : ''
  if (why.length < 3 || why.length > 300) throw new ShopError('Напишите причину возврата (3–300 символов)', 400)
  if (record.status === 'refunding') throw new ShopError('Возврат по этому счёту уже начат', 409)
  if (record.status === 'refunded') throw new ShopError('Деньги по этому счёту уже возвращены', 409)
  if (record.status !== 'succeeded') throw new ShopError('Вернуть можно только оплаченный счёт', 400)
  record.status = 'refunding'
  record.refund = { reason: why, by, at: new Date().toISOString() }
  await env.SKINS.put(`pay:${id}`, JSON.stringify(record))
  await env.SKINS.put(`${REFUND_PREFIX}${id}`, '1', { expirationTtl: REFUND_TTL })
  await raiseFlag(env, REFUND_FLAG)
  if(!record.coins)await syncLedger(env, id, record)
  return record
}

/** Передумали: возврат не делали — счёт снова оплачен */
export async function cancelRefund(env: ShopEnv, id: string): Promise<Payment> {
  const record = await paymentRecord(env, id)
  if (!record) throw new ShopError('Счёт не найден', 404)
  if (record.status !== 'refunding') throw new ShopError('По этому счёту возврат не идёт', 409)
  record.status = 'succeeded'
  delete record.refund
  await env.SKINS.put(`pay:${id}`, JSON.stringify(record))
  await env.SKINS.delete(`${REFUND_PREFIX}${id}`)
  if(!record.coins)await syncLedger(env, id, record)
  return record
}

/**
 * Деньги вернули: забрать предмет у того, кому он достался, вычесть из суммы покупок (значок
 * «Спонсор»), снять начисление блогеру, сообщить игроку. Повторный вызов ничего не делает.
 */
export async function finishRefund(env: ShopEnv, id: string, how: 'lava' | 'manual', by: string, notify?: Notify): Promise<Payment> {
  const record = await paymentRecord(env, id)
  if (!record) throw new ShopError('Счёт не найден', 404)
  if (record.status === 'refunded') return record
  if (record.status !== 'refunding') throw new ShopError('Сначала начните возврат', 409)
  // Крон (LAVA подтвердила) и админ («деньги вернул») могут нажать одновременно — проводит один
  const claim = await claimOrder(env, 'refund', id)
  if (!claim.go) {
    if (claim.done) return { ...record, status: 'refunded' }
    throw new ShopError('Возврат по этому счёту уже проводится — обновите через минуту', 409)
  }
  const items = record.items ?? [record.item]
  const holder = record.to ? (record.gift === 'to' ? record.to : record.gift === 'payer' ? record.nick : null) : record.nick
  if(record.walletId){
    const reversal=await wallet(env,{action:'reverse',uid:record.walletId,id,sum:record.sum,item:record.item})
    if(reversal.error)throw new ShopError(reversal.error,409)
  }
  if (record.item === PLUS_ITEM && holder) {
    // Подписка укорачивается на оплаченные дни; предметы месяцев остаются
    await shortenPlus(env, holder, PLUS_DAYS, id)
  } else if (holder) {
    const list = await owned(env, holder)
    const left = list.filter((i) => !items.includes(i))
    if (left.length !== list.length) await setOwned(env, holder, left)
  }
  if(record.item!=='coins')await addSpent(env, record.nick, -record.sum, `-${id}`)
  record.status = 'refunded'
  record.refund = { ...(record.refund ?? { reason: '', by, at: new Date().toISOString() }), done: new Date().toISOString(), how, doneBy: by }
  await env.SKINS.put(`pay:${id}`, JSON.stringify(record))
  await env.SKINS.delete(`${REFUND_PREFIX}${id}`)
  if(record.item!=='coins')await recordRefund(env, record.sum, id)
  if(!record.coins)await syncLedger(env, id, record)
  await closeClaim(env, 'refund', id, claim.owner)
  const name = itemName(record)
  // Вид support: у старых лаунчеров нет своего вида для возвратов, а «Вам подарок» тут не к месту
  await notifyHub(env, record.nick, 'support', record.coins?'Возврат за '+name+' · +'+record.sum+' HC':record.item==='coins'?'Возврат пополнения · −'+record.sum+' HC':`Деньги за ${name} (${record.sum} ₽) возвращены${holder ? (record.item === PLUS_ITEM ? ', подписка укорочена' : ', предмет убран') : ''}`)
  if (holder && holder !== record.nick) await notifyHub(env, holder, 'support', `Подарок ${name} убран: дарителю вернули деньги`)
  try {
    await notify?.(`↩️ Возврат по счёту ${id}: ${name}, ${record.sum} ₽, ${record.fromName ?? record.nick}. ` +
      `Причина: ${record.refund.reason}. ${how === 'lava' ? 'LAVA подтвердила возврат' : `Подтвердил ${by}`}.`)
  } catch (e) {
    console.error('Возврат: сообщение владельцу', e)
  }
  return record
}

/** Снять начисление блогеру за возвращённый счёт. Ошибки не мешают возврату */
async function recordRefund(env: ShopEnv, sum: number, orderId: string) {
  if (!env.FRIENDS) return
  try {
    await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(
      new Request('https://hub/internal/admin/refund', { method: 'POST', body: JSON.stringify({ sum, orderId }) }),
    )
  } catch (e) {
    console.error('Возврат: блогер', e)
  }
}

/** Крон: счета с начатым возвратом — спросить LAVA, вернули ли деньги */
export async function settleRefunds(env: ShopEnv, notify?: Notify): Promise<{ checked: number; done: number }> {
  if (!shopEnabled(env)) return { checked: 0, done: 0 }
  const flag = await env.SKINS.get(REFUND_FLAG)
  if (flag === 'idle') return { checked: 0, done: 0 }
  const page = await env.SKINS.list({ prefix: REFUND_PREFIX, limit: PENDING_PER_RUN })
  if (page.keys.length === 0) await lowerFlag(env, REFUND_FLAG, flag)
  let done = 0
  for (const { name } of page.keys) {
    const id = name.slice(REFUND_PREFIX.length)
    try {
      if ((await settle(env, id, notify)) === 'refunded') done++
    } catch (e) {
      console.error('Проверка возврата', id, e)
    }
  }
  return { checked: page.keys.length, done }
}

/** Оплаченный подарок: получателю; у него уже есть — дарителю; есть у обоих — сообщить владельцу */
async function settleGift(env: ShopEnv, id: string, record: Payment, items: string[], notify?: Notify) {
  const to = record.to!
  // Значок «Щедрая душа» (achievements.ts)
  await env.SKINS.put(`gave:${record.nick.toLowerCase()}`, '1')
  const theirs = await owned(env, to)
  // Счёт уже в истории получателя — прошлая попытка выбрала его и упала: выдаём ему же, а не дарителю
  const pays = await paymentsOf(env, to)
  if (pays.includes(id) || items.some((i) => !theirs.includes(i))) {
    // В истории покупок получателя — «подарок от …». До выдачи: по этой отметке повтор узнает получателя
    if (!pays.includes(id)) await env.SKINS.put(`pays:${to}`, JSON.stringify([id, ...pays].slice(0, 50)))
    await grant(env, to, items)
    record.gift = 'to'
    // Значок «Сюрприз!» (achievements.ts)
    await env.SKINS.put(`gotgift:${to}`, '1')
    const notes = await newGifts(env, to)
    if (!notes.some((n) => n.id === id)) {
      await notifyHub(env, to, 'gift', `${record.fromName ?? record.nick} подарил(а) вам «${CATALOG.find((c) => c.id === record.item)?.name ?? record.item}»`, record.fromName ?? record.nick)
      const note: GiftNotice = { id, from: record.fromName ?? record.nick, item: record.item, at: new Date().toISOString() }
      await env.SKINS.put(`gnew:${to}`, JSON.stringify([note, ...notes].slice(0, 20)))
    }
    return
  }
  const mine = await owned(env, record.nick)
  const name = CATALOG.find((c) => c.id === record.item)?.name ?? record.item
  if (items.some((i) => !mine.includes(i))) {
    await grant(env, record.nick, items)
    record.gift = 'payer'
    return
  }
  record.gift = 'none'
  try {
    await notify?.(
      `🎁 Подарок «${name}» от ${record.fromName ?? record.nick} для ${record.toName ?? to} оплачен (${record.sum} ₽), ` +
        `но предмет уже есть у обоих. Верните деньги в кабинете LAVA (счёт ${id}).`,
    )
  } catch (e) {
    console.error('Подарок: сообщение владельцу', e)
  }
}

/** Вебхук LAVA: проверяем подпись дополнительным ключом и берём из тела только номер заказа */
export async function handleNotification(env: ShopEnv, request: Request, notify?: Notify): Promise<Response> {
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
    await settle(env, id, notify)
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
