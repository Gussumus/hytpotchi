import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { Modal } from './Modal'
import { markWhatsNewSeen, pendingWhatsNew } from '../lib/whatsnew'

type Notes = ReturnType<typeof pendingWhatsNew>

/** Окно «Что нового» — один раз после обновления лаунчера */
export function WhatsNew() {
  const loaded = useStore((s) => s.loaded)
  const [notes, setNotes] = useState<Notes>(null)
  const decided = useRef(false)

  // Решаем один раз, когда загрузились сборки и аккаунты: есть они — это обновление
  useEffect(() => {
    if (!loaded || decided.current) return
    decided.current = true
    const { instances, accounts } = useStore.getState()
    setNotes(pendingWhatsNew(instances.length > 0 || accounts.length > 0))
  }, [loaded])

  if (!notes) return null
  const close = () => {
    markWhatsNewSeen()
    setNotes(null)
  }
  const [first, ...older] = notes.sections
  return (
    <Modal
      title={`Что нового в ${notes.version}`}
      subtitle={older.length ? `И в прошлых версиях, которые вы пропустили: ${older.map((s) => s.version).join(', ')}` : first.title}
      onClose={close}
      width={520}
      footer={
        <button className="btn primary" onClick={close}>
          Понятно
        </button>
      }
    >
      {notes.sections.map((s) => (
        <section key={s.version} className="whatsnew-version">
          {notes.sections.length > 1 && (
            <h3>
              {s.version}
              {s.title && <span className="muted"> · {s.title}</span>}
            </h3>
          )}
          <ul className="whatsnew">
            {s.items.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>
      ))}
    </Modal>
  )
}
