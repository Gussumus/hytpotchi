import { useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'

/**
 * После вылета игры: отправить разработчикам отчёт одним нажатием.
 * Уходит хвост лога (без пути к папке пользователя и токенов), причина от анализатора
 * и версии игры, загрузчика и лаунчера. Комментарий — по желанию.
 */
export function CrashReport({ instanceId, onRepair }: { instanceId: string; onRepair?: () => void }) {
  const crash = useStore((s) => s.crashes[instanceId])
  const account = useStore(activeAccount)
  const toast = useStore((s) => s.toast)
  const markSent = useStore((s) => s.markCrashSent)
  const [comment, setComment] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!crash) return null

  if (crash.sent) {
    return <div className="crash-report sent muted small">Отчёт отправлен (номер {crash.sent}). Спасибо — посмотрим и починим.</div>
  }

  async function send() {
    setBusy(true)
    try {
      const accountId = account ? account.id : null
      const id = await api.crashSend(instanceId, accountId, crash!.exitCode, comment.trim())
      markSent(instanceId, id)
      toast('success', 'Отчёт о вылете отправлен')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="crash-report">
      {open ? (
        <>
          <textarea
            rows={2}
            maxLength={1000}
            placeholder="Что делали перед вылетом? (необязательно)"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="row">
            <span className="muted small">Отправится лог игры без личных данных и версии сборки</span>
            <span className="spacer" />
            <button className="btn ghost sm" disabled={busy} onClick={() => setOpen(false)}>
              Отмена
            </button>
            <button className="btn primary sm" disabled={busy} onClick={() => void send()}>
              {busy ? 'Отправляем…' : 'Отправить'}
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          {onRepair && (
            <button className="btn primary sm" onClick={onRepair}>
              Починить сборку
            </button>
          )}
          <button className="btn ghost sm" onClick={() => setOpen(true)}>
            Отправить отчёт о вылете
          </button>
        </div>
      )}
    </div>
  )
}

/** Объявление от админов — на главной */
export function Announcement() {
  const a = useStore((s) => s.announcement)
  const [hidden, setHidden] = useState<number | null>(() => {
    try {
      return Number(localStorage.getItem('hyt.announce.hidden')) || null
    } catch {
      return null
    }
  })
  if (!a || hidden === a.at) return null
  return (
    <div className="announcement" role="status">
      <span>{a.text}</span>
      <button
        className="icon-btn sm"
        aria-label="Скрыть объявление"
        onClick={() => {
          setHidden(a.at)
          try {
            localStorage.setItem('hyt.announce.hidden', String(a.at))
          } catch {
            /* ignore */
          }
        }}
      >
        ×
      </button>
    </div>
  )
}
