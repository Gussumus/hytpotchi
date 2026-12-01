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
  return (
    <Modal
      title={`Что нового в ${notes.version}`}
      subtitle={notes.title}
      onClose={close}
      width={520}
      footer={
        <button className="btn primary" onClick={close}>
          Понятно
        </button>
      }
    >
      <ul className="whatsnew">
        {notes.items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </Modal>
  )
}
