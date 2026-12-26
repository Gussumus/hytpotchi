import { useState } from 'react'
import { useStore } from '../store'
import { api, type ThemeCard } from '../lib/ipc'
import { IconCheck } from './Icons'

/** Мини-лаунчер в цветах темы: фон, карточка, текст и кнопка акцента */
export function ThemeSwatch({ colors, image }: { colors: ThemeCard['colors']; image?: string | null }) {
  return (
    <div
      className="theme-swatch"
      style={{ background: image ? `center / cover url(${image}), ${colors.bg}` : colors.bg, color: colors.text }}
      aria-hidden="true"
    >
      <span className="theme-swatch-side" style={{ background: colors.bg }} />
      <span className="theme-swatch-card" style={{ background: colors.surface }}>
        <span className="theme-swatch-line" style={{ background: colors.text }} />
        <span className="theme-swatch-line short" style={{ background: colors.text, opacity: 0.55 }} />
        <span className="theme-swatch-btn" style={{ background: colors.accent }} />
      </span>
    </div>
  )
}

/** Применить купленную тему: цвета, акцент, затемнение, размытие и фон (скачивается один раз) */
export function useApplyTheme() {
  const set = useStore((s) => s.setAppearance)
  const toast = useStore((s) => s.toast)
  const prefs = useStore((s) => s.prefs)
  const setPrefs = useStore((s) => s.setPrefs)
  const [busy, setBusy] = useState<string | null>(null)
  const apply = async (t: ThemeCard) => {
    setBusy(t.id)
    try {
      let background = 'preset:plain'
      if (t.bg) {
        const bg = await api.themeBgInstall(t)
        const list = useStore.getState().backgrounds
        if (!list.some((b) => b.id === bg.id)) useStore.getState().setBackgrounds([...list, bg])
        background = `custom:${bg.id}`
      }
      // Праздничный фон перекрыл бы фон темы — как и при выборе своего фона
      if (prefs.holidayBg) setPrefs({ holidayBg: false })
      const { accent, bg, surface, text } = t.colors
      set({ theme: { id: t.id, name: t.name, bg, surface, text }, accent, dim: t.dim, blur: t.blur, background })
      toast('success', `Тема «${t.name}» применена — подправить можно в Настройках → Оформление`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return { apply, busy }
}

/** Темы лаунчера в «Косметике» (ROADMAP 20) */
export function ThemesShop({
  themes,
  owned,
  busy,
  paying,
  onBuy,
}: {
  themes: ThemeCard[]
  owned: string[]
  busy: boolean
  paying: string | null
  onBuy: (t: ThemeCard) => void
}) {
  const current = useStore((s) => s.appearance.theme?.id)
  const { apply, busy: applying } = useApplyTheme()
  if (themes.length === 0) return null
  return (
    <section className="themes-shop">
      <div className="themes-shop-head">
        <h3>Темы лаунчера</h3>
        <span className="muted small">Цвета, фон и акцент сразу — покупаются навсегда</span>
      </div>
      <div className="themes-grid">
        {themes.map((t) => {
          const mine = owned.includes(t.id)
          const on = current === t.id
          return (
            <article key={t.id} className={`theme-card ${on ? 'on' : ''}`}>
              <ThemeSwatch colors={t.colors} />
              <div className="theme-card-body">
                <strong>{t.name}</strong>
                <span className="muted small">
                  автор: {t.author}
                  {t.bg ? ' · со своим фоном' : ''}
                </span>
              </div>
              {mine ? (
                <button className={`btn sm ${on ? 'ghost' : 'primary'}`} disabled={on || applying !== null} onClick={() => void apply(t)}>
                  {applying === t.id ? (
                    <span className="spinner xs" />
                  ) : on ? (
                    <>
                      <IconCheck size={14} /> Применена
                    </>
                  ) : (
                    'Применить'
                  )}
                </button>
              ) : (
                <button className="btn primary sm" disabled={busy || paying !== null} onClick={() => onBuy(t)}>
                  {paying === t.id ? 'Ждём оплату…' : `Купить за ${t.price} HC`}
                </button>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}
