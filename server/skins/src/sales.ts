/**
 * Акции: в дни акции её предметы дешевле, а ещё их можно купить набором — одним платежом всё,
 * чего у игрока пока нет. Вне акций цены обычные.
 *
 * Два вида акций:
 *   — праздники (HOLIDAYS): каждый год в одни и те же даты по Москве, включительно;
 *     админ может отключить любой из них;
 *   — свои акции админа: название, скидка, предметы и точные даты начала и конца.
 * Если предмет сразу в нескольких акциях — действует самая большая скидка.
 * Бесплатные предметы в акции не входят.
 */
import { CATALOG, isDraft, isRemoved, isRetired, offSale, setWindows, windowOf, type SellWindow } from './cosmetics.ts'

export interface Holiday {
  id: string
  name: string
  /** Начало и конец: [месяц 1–12, день] */
  from: [number, number]
  to: [number, number]
  /** Скидка в процентах */
  discount: number
  items: string[]
}

/** Своя акция админа (хранится в хабе) */
export interface CustomSale {
  id: string
  name: string
  discount: number
  items: string[]
  /** Начало и конец, мс */
  from: number
  to: number
  by: string
}

/** Настройки акций в хабе */
export interface SalesConfig {
  custom: CustomSale[]
  /** id праздников, которые админ отключил */
  disabled: string[]
  /** Даты продажи отдельных предметов (ROADMAP 13) */
  windows?: Record<string, SellWindow>
  /** Постоянные наборы (ROADMAP 12) */
  sets?: ItemSet[]
}

/** Постоянный набор: вместе дешевле. На цену предметов по отдельности не влияет */
export interface ItemSet {
  id: string
  name: string
  discount: number
  items: string[]
  by: string
}

/** Акция, которая идёт сейчас (для каталога и покупки) */
export interface ActiveSale {
  id: string
  name: string
  discount: number
  items: string[]
  until: number
}

export const HOLIDAYS: Holiday[] = [
  { id: 'newyear', name: 'Новый год', from: [12, 20], to: [1, 10], discount: 20, items: ['santa_hat', 'crown', 'halo', 'angel_wings'] },
  { id: 'feb23', name: '23 февраля', from: [2, 20], to: [2, 23], discount: 10, items: ['viking_helmet', 'back_sword', 'quiver', 'mustache'] },
  { id: 'mar8', name: '8 марта', from: [3, 5], to: [3, 8], discount: 10, items: ['flower_crown', 'butterfly_wings', 'cat_ears', 'cat_tail'] },
  { id: 'summer', name: 'Начало лета', from: [6, 1], to: [6, 10], discount: 15, items: ['cowboy_hat', 'guitar', 'fox_tail', 'pixel_glasses'] },
  { id: 'sep1', name: '1 сентября', from: [8, 28], to: [9, 1], discount: 15, items: ['backpack', 'wizard_hat', 'pixel_glasses', 'top_hat'] },
  { id: 'halloween', name: 'Хеллоуин', from: [10, 25], to: [11, 3], discount: 15, items: ['horns', 'demon_wings', 'dragon_tail', 'jester_hat', 'rain_cloud'] },
]

export const EMPTY_SALES: SalesConfig = { custom: [], disabled: [] }

/** Префикс id набора в покупке: bundle_<акция> */
export const BUNDLE_PREFIX = 'bundle_'
export const MAX_CUSTOM_SALES = 30
/** id набора: bundle_set_<…>; у акций id начинается с «c» или это имя праздника — не пересекаются */
export const SET_PREFIX = 'set_'
export const MAX_SETS = 30
/** Наборы из настроек хаба: кладёт applyShopConfig, как setRetired для снятых */
let SETS: ItemSet[] = []

/** Применить даты продажи и наборы. Вызывать перед ценами, каталогом и покупкой */
export function applyShopConfig(config: SalesConfig) {
  setWindows(config.windows)
  SETS = config.sets ?? []
}
/** Самая большая скидка, которую можно поставить */
export const MAX_DISCOUNT = 90

export const MSK = 3 * 3600_000
export const DAY = 86_400_000

const ord = ([m, d]: [number, number]) => m * 100 + d

export function inRange(day: [number, number], from: [number, number], to: [number, number]): boolean {
  const x = ord(day)
  const a = ord(from)
  const b = ord(to)
  return a <= b ? x >= a && x <= b : x >= a || x <= b
}

/** Момент окончания праздника (конец последнего дня по Москве), мс */
export function holidayEnds(h: Pick<Holiday, 'from' | 'to'>, now = Date.now()): number {
  const d = new Date(now + MSK)
  let year = d.getUTCFullYear()
  // Праздник через Новый год: если сейчас его первая половина, конец — в следующем году
  if (ord(h.from) > ord(h.to) && d.getUTCMonth() + 1 >= h.from[0]) year++
  return Date.UTC(year, h.to[0] - 1, h.to[1]) + DAY - MSK
}

const paidItems = (ids: string[]) => ids.filter((id) => !isRetired(id) && !isRemoved(id) && (CATALOG.find((c) => c.id === id)?.price ?? 0) > 0)
/** Платные, которые можно купить прямо сейчас */
const sellable = (ids: string[], now: number) => paidItems(ids).filter((id) => !offSale(id, now) && !isDraft(id))

/** Акции, которые идут сейчас */
export function activeSales(config: SalesConfig = EMPTY_SALES, now = Date.now()): ActiveSale[] {
  const d = new Date(now + MSK)
  const day: [number, number] = [d.getUTCMonth() + 1, d.getUTCDate()]
  const out: ActiveSale[] = []
  for (const h of HOLIDAYS) {
    if (config.disabled.includes(h.id) || !inRange(day, h.from, h.to)) continue
    out.push({ id: h.id, name: h.name, discount: h.discount, items: sellable(h.items, now), until: holidayEnds(h, now) })
  }
  for (const s of config.custom) {
    if (now < s.from || now >= s.to) continue
    out.push({ id: s.id, name: s.name, discount: s.discount, items: sellable(s.items, now), until: s.to })
  }
  return out.filter((s) => s.items.length > 0)
}

const discounted = (price: number, discount: number) => Math.max(1, Math.round((price * (100 - discount)) / 100))

/** Цена предмета с учётом акций (undefined — нет такого) */
export function salePrice(id: string, sales: ActiveSale[]): number | undefined {
  const item = CATALOG.find((c) => c.id === id)
  if (!item || item.draft || offSale(id) || isRemoved(id)) return undefined
  if (item.price <= 0) return item.price
  const best = Math.max(0, ...sales.filter((s) => s.items.includes(id)).map((s) => s.discount))
  return best > 0 ? discounted(item.price, best) : item.price
}

/** Наборы, которые сейчас можно собрать: хотя бы два предмета в продаже */
export function activeSets(now = Date.now()): ItemSet[] {
  return SETS.map((s) => ({ ...s, items: sellable(s.items, now) })).filter((s) => s.items.length >= 2)
}

/** Набор акции: платные предметы, которых у игрока ещё нет, и их цена со скидкой */
export function bundleFor(
  saleId: string,
  owned: string[],
  sales: ActiveSale[],
): { name: string; items: string[]; price: number; prices: Record<string, number> } | null {
  if (saleId.startsWith(SET_PREFIX)) {
    const set = activeSets().find((s) => s.id === saleId)
    if (!set) return null
    const items = set.items.filter((id) => !owned.includes(id))
    // Скидка набора — за покупку вместе: на последний недостающий предмет она не действует
    const prices = Object.fromEntries(
      items.map((id) => {
        const single = salePrice(id, sales) ?? 0
        const base = CATALOG.find((c) => c.id === id)?.price ?? 0
        return [id, items.length >= 2 ? Math.min(single, discounted(base, set.discount)) : single]
      }),
    )
    return { name: set.name, items, prices, price: Object.values(prices).reduce((a, b) => a + b, 0) }
  }
  const sale = sales.find((s) => s.id === saleId)
  if (!sale) return null
  const items = sale.items.filter((id) => !owned.includes(id))
  const prices = Object.fromEntries(items.map((id) => [id, salePrice(id, sales) ?? 0]))
  return { name: sale.name, items, prices, price: Object.values(prices).reduce((a, b) => a + b, 0) }
}

/**
 * Каталог для лаунчера и сайта: цены с учётом акций и сами акции.
 * Черновики модельеров — только для мода в игре (drafts), в магазин они не попадают.
 * Снятые с продажи — для мода (drafts) и для тех, кто просит retired (новый лаунчер, сайт): с пометкой
 * retired, чтобы купившие видели их у себя, а в витрине их не было. Старые лаунчеры их не получают.
 */
export function catalogWithSales(sales: ActiveSale[], drafts = false, retired = false) {
  // Убранные полностью — нигде, и в игре тоже
  const items = CATALOG.filter((c) => !isRemoved(c.id) && (drafts || !c.draft) && (drafts || retired || !offSale(c.id))).map((c) => {
    if (c.draft) return c
    if (offSale(c.id)) return { ...c, retired: true }
    const price = salePrice(c.id, sales) ?? c.price
    const until = windowOf(c.id)?.to
    return { ...c, ...(price !== c.price && { price, basePrice: c.price }), ...(until && { saleUntil: until }) }
  })
  return {
    items,
    sales: sales.map((s) => ({ ...s, bundle: `${BUNDLE_PREFIX}${s.id}` })),
    sets: activeSets().map(({ id, name, discount, items }) => ({ id, name, discount, items, bundle: `${BUNDLE_PREFIX}${id}` })),
    // Для старых лаунчеров и сайта — первая акция
    sale: sales[0] ? { ...sales[0], bundle: `${BUNDLE_PREFIX}${sales[0].id}` } : null,
  }
}

/** Проверить и почистить акцию от админа. Бросает Error с понятным текстом */
export function cleanCustomSale(raw: Record<string, unknown>, by: string, now = Date.now()): CustomSale {
  const name = typeof raw.name === 'string' ? raw.name.replace(/\s+/g, ' ').trim().slice(0, 40) : ''
  if (!name) throw new Error('Укажите название акции')
  const discount = Math.round(Number(raw.discount))
  if (!(discount >= 1 && discount <= MAX_DISCOUNT)) throw new Error(`Скидка — от 1 до ${MAX_DISCOUNT}%`)
  const items = Array.isArray(raw.items) ? [...new Set(raw.items.filter((x): x is string => typeof x === 'string'))] : []
  const unknown = items.filter((id) => isDraft(id) || !CATALOG.some((c) => c.id === id))
  if (unknown.length) throw new Error(`Нет такого предмета: ${unknown.join(', ')}`)
  if (paidItems(items).length === 0) throw new Error('Выберите хотя бы один платный предмет')
  const from = Number(raw.from)
  const to = Number(raw.to)
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('Укажите даты начала и конца')
  if (to <= from) throw new Error('Конец акции должен быть позже начала')
  if (to <= now) throw new Error('Акция уже закончилась')
  if (to - from > 92 * DAY) throw new Error('Акция — не дольше 3 месяцев')
  const id = typeof raw.id === 'string' && /^c[0-9a-z]{4,16}$/.test(raw.id) ? raw.id : `c${now.toString(36)}`
  return { id, name, discount, items: paidItems(items), from, to, by }
}

/** Даты продажи предмета от админа; обе границы пустые — продаётся всегда (null) */
export function cleanWindow(raw: Record<string, unknown>): { id: string; window: SellWindow | null } {
  const id = String(raw.id ?? '')
  if (isDraft(id) || !CATALOG.some((c) => c.id === id)) throw new Error(`Нет такого предмета: ${id}`)
  const at = (v: unknown) => {
    if (v === null || v === undefined || v === '') return null
    const n = Number(v)
    if (!Number.isFinite(n) || n <= 0) throw new Error('Неверная дата')
    return n
  }
  const from = at(raw.from)
  const to = at(raw.to)
  if (from === null && to === null) return { id, window: null }
  if (from !== null && to !== null && to <= from) throw new Error('Конец продажи должен быть позже начала')
  return { id, window: { from, to } }
}

/** Проверить и почистить постоянный набор от админа */
export function cleanSet(raw: Record<string, unknown>, by: string, now = Date.now()): ItemSet {
  const name = typeof raw.name === 'string' ? raw.name.replace(/\s+/g, ' ').trim().slice(0, 40) : ''
  if (!name) throw new Error('Укажите название набора')
  const discount = Math.round(Number(raw.discount))
  if (!(discount >= 1 && discount <= MAX_DISCOUNT)) throw new Error(`Скидка — от 1 до ${MAX_DISCOUNT}%`)
  const items = Array.isArray(raw.items) ? [...new Set(raw.items.filter((x): x is string => typeof x === 'string'))] : []
  const unknown = items.filter((id) => isDraft(id) || !CATALOG.some((c) => c.id === id))
  if (unknown.length) throw new Error(`Нет такого предмета: ${unknown.join(', ')}`)
  const paid = paidItems(items)
  if (paid.length < 2 || paid.length > 10) throw new Error('В наборе — от 2 до 10 платных предметов')
  const id = typeof raw.id === 'string' && /^set_[0-9a-z]{4,16}$/.test(raw.id) ? raw.id : `${SET_PREFIX}${now.toString(36)}`
  return { id, name, discount, items: paid, by }
}

/** Все акции для админки: праздники (с отметкой «отключён» и ближайшими датами) и свои */
export function salesOverview(config: SalesConfig, now = Date.now()) {
  const active = new Set(activeSales(config, now).map((s) => s.id))
  return {
    holidays: HOLIDAYS.map((h) => ({
      id: h.id,
      name: h.name,
      discount: h.discount,
      items: paidItems(h.items),
      from: h.from,
      to: h.to,
      disabled: config.disabled.includes(h.id),
      active: active.has(h.id),
    })),
    custom: config.custom
      .filter((s) => s.to > now)
      .map((s) => ({ ...s, active: active.has(s.id) })),
    windows: config.windows ?? {},
    sets: config.sets ?? [],
  }
}
