/**
 * Праздничное оформление: сервер говорит, какой праздник идёт (GET /api/holiday), а как он
 * выглядит — описано здесь. Незнакомый праздник (новая тема на сервере, старый лаунчер) не
 * показывается. Настройки игрока не меняются: после праздника всё само возвращается.
 */
import type { Appearance } from './appearance'

export interface HolidayInfo {
  id: string
  name: string
  /** Когда оформление выключится, мс */
  until: number
  /** Полночь праздника для отсчёта; null — уже наступил */
  countdownTo: number | null
  sale: { id: string; name: string; discount: number; until: number } | null
  gift: { item: string; name: string } | null
}

export interface HolidayTheme {
  /** Акцент вместо цвета игрока */
  accent: string
  /** Фон вместо фона игрока */
  background: string
  snow: boolean
  /** Плашка на «Главной»: до праздника и после наступления */
  before: string
  after: string
  emoji: string
}

export const HOLIDAY_THEMES: Record<string, HolidayTheme> = {
  newyear: {
    accent: '#5ec8ff',
    background:
      'radial-gradient(1100px 600px at 80% -10%, rgba(94, 200, 255, .28), transparent 60%), radial-gradient(900px 600px at 0% 110%, rgba(140, 110, 255, .22), transparent 60%), radial-gradient(700px 400px at 50% 120%, rgba(255, 255, 255, .10), transparent 60%), linear-gradient(180deg, #071226 0%, #0b1a33 55%, #101d33 100%)',
    snow: true,
    before: 'До Нового года',
    after: 'С Новым годом!',
    emoji: '🎄',
  },
}

/** Тема праздника, если праздник идёт, игрок его не выключил и лаунчер знает эту тему */
export function themeOf(holiday: HolidayInfo | null, enabled: boolean): HolidayTheme | null {
  if (!holiday || !enabled || holiday.until <= Date.now()) return null
  return HOLIDAY_THEMES[holiday.id] ?? null
}

/** Оформление игрока с праздничным цветом поверх (сами настройки не меняются).
 *  Праздничный акцент поверх оформления; купленная тема (ROADMAP 20) важнее — её цвета не трогаем */
export const festive = (a: Appearance, theme: HolidayTheme | null): Appearance => (theme && !a.theme ? { ...a, accent: theme.accent } : a)

/** «12 д 5 ч», «5 ч 20 мин», «20 мин» */
export function countdown(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000))
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const min = m % 60
  if (d > 0) return `${d} д ${h} ч`
  if (h > 0) return `${h} ч ${min} мин`
  return `${Math.max(1, min)} мин`
}
