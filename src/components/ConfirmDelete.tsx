import { useEffect, useState } from 'react'
import { IconTrash } from './Icons'

/**
 * Кнопка-корзина с подтверждением на месте: первый щелчок спрашивает «Удалить?»,
 * второй — удаляет. Вопрос сам прячется через несколько секунд или по Esc.
 */
export function ConfirmDelete({
  label,
  question = 'Удалить?',
  onConfirm,
  disabled,
  size = 15,
}: {
  /** Что удаляем — для подсказки и экранного диктора */
  label: string
  question?: string
  onConfirm: () => void
  disabled?: boolean
  size?: number
}) {
  const [ask, setAsk] = useState(false)

  useEffect(() => {
    if (!ask) return
    const timer = setTimeout(() => setAsk(false), 5000)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAsk(false)
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [ask])

  if (ask) {
    return (
      <span className="confirm-delete" role="group" aria-label={`${question} ${label}`}>
        <span className="danger-text small">{question}</span>
        <button
          type="button"
          className="btn danger sm"
          onClick={() => {
            setAsk(false)
            onConfirm()
          }}
        >
          Да
        </button>
        {/* Фокус на «Нет»: случайный Enter или пробел ничего не удаляет */}
        <button type="button" className="btn ghost sm" autoFocus onClick={() => setAsk(false)}>
          Нет
        </button>
      </span>
    )
  }
  return (
    <button
      type="button"
      className="icon-btn danger"
      disabled={disabled}
      onClick={() => setAsk(true)}
      aria-label={`Удалить ${label}`}
      title={`Удалить ${label}`}
    >
      <IconTrash size={size} />
    </button>
  )
}
