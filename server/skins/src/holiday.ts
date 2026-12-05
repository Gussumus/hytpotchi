/**
 * Праздничное оформление лаунчера и сайта: снег, зимний фон, плашка с отсчётом — и подарок.
 * Включается само по датам (THEMES, по Москве, включительно), админ может включить сразу или
 * выключить. Новые праздники добавляются сюда темами — лаунчер их рисует без выпуска новой версии,
 * если знает тему по id, а незнакомую просто не показывает.
 *
 *   GET  /api/holiday              → {holiday: {id, name, until, countdownTo, sale, gift} | null}
 *   POST /api/holiday/gift   [🔑]  → {gift: {item, name} | null, granted}   подарок — один раз за праздник
 *
 * Админке (владелец и админы, см. admin-routes.ts):
 *   holiday                         → {config, active}
 *   holiday/set {mode?, gift?}      → {config, active}   mode: auto | on | off; gift — id предмета или null
 */
import { CATALOG, isRemoved, isRetired } from './cosmetics.ts'
import { DAY, holidayEnds, inRange, MSK, type ActiveSale } from './sales.ts'

export interface HolidayTheme {
  id: string
  name: string
  /** Когда оформление включается само: [месяц, день] по Москве, включительно */
  from: [number, number]
  to: [number, number]
  /** Отсчёт до этого дня (полночь по Москве); после него — «С праздником!» */
  countdown?: [number, number]
  /** Акция праздника из sales.ts — её скидка и кнопка на плашке */
  sale?: string
  /** Когда выдаётся подарок, если админ его выбрал */
  gift?: { from: [number, number]; to: [number, number] }
}

export const THEMES: HolidayTheme[] = [
  { id: 'newyear', name: 'Новый год', from: [12, 15], to: [1, 10], countdown: [1, 1], sale: 'newyear', gift: { from: [12, 31], to: [1, 10] } },
]

export interface HolidayConfig {
  /** auto — по датам, on — включено сейчас (первая тема), off — выключено */
  mode: 'auto' | 'on' | 'off'
  /** Подарок: id предмета каталога; null — без подарка */
  gift: string | null
}

export const EMPTY_HOLIDAY: HolidayConfig = { mode: 'auto', gift: null }

export interface ActiveHoliday {
  id: string
  name: string
  /** Когда оформление само выключится, мс */
  until: number
  /** Полночь праздника (мс) — для отсчёта; null — праздник уже наступил */
  countdownTo: number | null
  sale: { id: string; name: string; discount: number; until: number } | null
  gift: { item: string; name: string } | null
}

const mskDay = (now: number): [number, number] => {
  const d = new Date(now + MSK)
  return [d.getUTCMonth() + 1, d.getUTCDate()]
}

/** Ближайшая полночь дня [месяц, день] по Москве не раньше начала праздника */
function nextMidnight([m, d]: [number, number], now: number): number {
  const year = new Date(now + MSK).getUTCFullYear()
  const at = Date.UTC(year, m - 1, d) - MSK
  return at > now - DAY ? at : Date.UTC(year + 1, m - 1, d) - MSK
}

/** Ключ праздника «этого сезона»: newyear2027 — по году его окончания */
export function seasonKey(theme: HolidayTheme, now = Date.now()): string {
  return `${theme.id}${new Date(holidayEnds(theme, now) + MSK).getUTCFullYear()}`
}

/** Праздник, который идёт сейчас (с настройками админа), или null */
export function activeHoliday(config: HolidayConfig = EMPTY_HOLIDAY, sales: ActiveSale[] = [], now = Date.now()): ActiveHoliday | null {
  if (config.mode === 'off') return null
  const day = mskDay(now)
  const theme = config.mode === 'on' ? THEMES[0] : THEMES.find((t) => inRange(day, t.from, t.to))
  if (!theme) return null
  // «Включить сейчас» вне дат: конец этого сезона уже прошёл — берём ближайший будущий,
  // иначе лаунчер и сайт сочтут праздник закончившимся и ничего не покажут
  let until = holidayEnds(theme, now)
  if (until <= now) until = holidayEnds(theme, now + 365 * DAY)
  let countdownTo: number | null = null
  if (theme.countdown) {
    const at = nextMidnight(theme.countdown, now)
    // Праздник ещё впереди (и наступит до конца оформления)
    if (at > now && at < until + DAY) countdownTo = at
  }
  const s = sales.find((x) => x.id === theme.sale)
  const item = config.gift ? CATALOG.find((c) => c.id === config.gift && !c.draft && !isRetired(c.id) && !isRemoved(c.id)) : undefined
  const giftNow = !!item && !!theme.gift && inRange(day, theme.gift.from, theme.gift.to)
  return {
    id: theme.id,
    name: theme.name,
    until,
    countdownTo,
    sale: s ? { id: s.id, name: s.name, discount: s.discount, until: s.until } : null,
    gift: giftNow ? { item: item!.id, name: item!.name } : null,
  }
}

/** Проверить настройки от админа. Бросает Error с понятным текстом */
export function cleanHolidayConfig(raw: Record<string, unknown>, prev: HolidayConfig): HolidayConfig {
  const mode = raw.mode === undefined ? prev.mode : raw.mode
  if (mode !== 'auto' && mode !== 'on' && mode !== 'off') throw new Error('Режим: по датам, включить или выключить')
  let gift = raw.gift === undefined ? prev.gift : raw.gift
  if (gift === '' || gift === null) gift = null
  else {
    const item = typeof gift === 'string' ? CATALOG.find((c) => c.id === gift) : undefined
    if (!item || item.draft) throw new Error('Нет такого предмета')
    if (isRetired(item.id) || isRemoved(item.id)) throw new Error('Этот предмет снят с продажи или убран — сначала верните его в «3D-модели»')
  }
  return { mode, gift: gift as string | null }
}
