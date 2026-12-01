import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { countdown, themeOf } from '../lib/holiday'

/**
 * Плашка праздника на «Главной»: отсчёт до праздника (или поздравление) и кнопка акции в
 * «Косметику». Видна, пока идёт праздник и игрок не выключил оформление в «Настройках».
 */
export function HolidayBanner() {
  const holiday = useStore((s) => s.holiday)
  const theme = useStore((s) => themeOf(s.holiday, s.prefs.holiday))
  const setScreen = useStore((s) => s.setScreen)
  const [now, setNow] = useState(() => Date.now())

  // Отсчёт обновляем раз в 20 секунд — минуты на плашке не отстают
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000)
    return () => clearInterval(t)
  }, [])

  if (!holiday || !theme) return null
  const left = holiday.countdownTo !== null && holiday.countdownTo > now ? holiday.countdownTo - now : null
  const sale = holiday.sale && holiday.sale.until > now ? holiday.sale : null

  return (
    <section className="holiday-banner" aria-label={holiday.name}>
      <span className="holiday-emoji" aria-hidden="true">
        {theme.emoji}
      </span>
      <div className="holiday-text">
        {left !== null ? (
          <>
            <span className="muted small">{theme.before}</span>
            <strong className="holiday-count">{countdown(left)}</strong>
          </>
        ) : (
          <strong className="holiday-count">{theme.after}</strong>
        )}
        {sale ? (
          <span className="muted small">
            Акция «{sale.name}»: −{sale.discount}% на праздничную косметику
          </span>
        ) : (
          holiday.gift && <span className="muted small">В подарок всем — «{holiday.gift.name}»</span>
        )}
      </div>
      <span className="spacer" />
      <button className="btn primary sm" onClick={() => setScreen('cosmetics')}>
        {sale ? 'Новогодняя акция' : 'В «Косметику»'}
      </button>
    </section>
  )
}
