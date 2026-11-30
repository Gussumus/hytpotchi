import { useLayoutEffect, useState } from 'react'
import { useStore } from '../store'
import { IconCheck, IconX } from './Icons'

type Corner = { top: number; left: number }

/** Левый верхний угол рабочей области: ниже заголовка окна и плашки обновления, правее сайдбара. */
function mainCorner(): Corner | null {
  const main = document.querySelector('.main')
  if (!main) return null
  const r = main.getBoundingClientRect()
  return { top: Math.round(r.top + 14), left: Math.round(r.left + 18) }
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  const dismiss = useStore((s) => s.dismissToast)
  const [corner, setCorner] = useState<Corner | null>(null)

  useLayoutEffect(() => {
    if (toasts.length === 0) return
    const update = () => setCorner(mainCorner())
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [toasts])

  return (
    <div className="toasts" aria-live="polite" style={corner ?? undefined}>
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <span className="toast-icon">{t.kind === 'error' ? <IconX size={14} /> : <IconCheck size={14} />}</span>
          <span className="toast-text">{t.text}</span>
          {t.action && (
            <button
              className="toast-action"
              onClick={() => {
                t.action!.run()
                dismiss(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="toast-close" onClick={() => dismiss(t.id)} aria-label="Скрыть">
            <IconX size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}
