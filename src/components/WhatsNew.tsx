import { IconThumbsUp, IconThumbsDown } from './Icons'
import { useEffect, useRef, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'
import { Modal } from './Modal'
import { allWhatsNew, APP_VERSION, markWhatsNewSeen, pendingWhatsNew } from '../lib/whatsnew'

type Notes = ReturnType<typeof pendingWhatsNew>
type Vote = 'up' | 'down'
interface Mine {
  vote: Vote | null
  text: string
}

/**
 * Окно «Что нового»: само — один раз после обновления лаунчера (только пропущенные версии);
 * из «Настроек» → «Что нового» — в любой момент, все версии.
 */
export function WhatsNew() {
  const loaded = useStore((s) => s.loaded)
  const manual = useStore((s) => s.whatsNew)
  const [notes, setNotes] = useState<Notes>(null)
  const decided = useRef(false)

  // Решаем один раз, когда загрузились сборки и аккаунты: есть они — это обновление
  useEffect(() => {
    if (!loaded || decided.current) return
    decided.current = true
    const { instances, accounts } = useStore.getState()
    setNotes(pendingWhatsNew(instances.length > 0 || accounts.length > 0))
  }, [loaded])

  const shown = notes ?? (manual ? allWhatsNew() : null)
  if (!shown) return null
  const close = () => {
    markWhatsNewSeen()
    setNotes(null)
    useStore.setState({ whatsNew: false })
  }
  const [first, ...older] = shown.sections
  const subtitle = manual && !notes
    ? 'Все изменения по версиям, новые сверху'
    : older.length
      ? `И в прошлых версиях, которые вы пропустили: ${older.map((s) => s.version).join(', ')}`
      : first?.title
  return (
    <Modal
      title={`Что нового в ${shown.version}`}
      subtitle={subtitle}
      onClose={close}
      width={560}
      footer={
        <button className="btn primary" onClick={close}>
          Понятно
        </button>
      }
    >
      {first?.version === APP_VERSION && <RateUpdate version={APP_VERSION} />}
      {shown.sections.length === 0 && <p className="muted">Для этой версии описания пока нет.</p>}
      {shown.sections.map((s) => (
        <section key={s.version} className="whatsnew-version">
          {shown.sections.length > 1 && (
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

/** «Нравится обновление? 👍 / 👎» (ROADMAP 30): голос сразу по нажатию, комментарий — по желанию */
function RateUpdate({ version }: { version: string }) {
  const account = useStore(activeAccount)
  const toast = useStore((s) => s.toast)
  const hyt = account && (account.kind === 'hytpotchi' || !!account.hytpotchi) ? account : null
  const [mine, setMine] = useState<Mine | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [thanks, setThanks] = useState(false)

  useEffect(() => {
    setMine(null)
    if (!hyt) return
    api
      .referral<Mine>(hyt.id, 'rate/me', { version })
      .then((m) => {
        setMine(m)
        setText(m.text)
      })
      .catch(() => {})
  }, [hyt?.id, version]) // eslint-disable-line react-hooks/exhaustive-deps -- аккаунт меняется по id

  if (!hyt || !mine) return null

  async function send(vote: Vote, comment: string) {
    if (!hyt) return
    setBusy(true)
    try {
      const m = await api.referral<Mine>(hyt.id, 'rate/vote', { version, vote, text: comment })
      setMine(m)
      setText(m.text)
      setThanks(true)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="whatsnew-rate">
      <div className="whatsnew-rate-head">
        <span>{thanks ? 'Спасибо! Ваш голос учтён' : 'Нравится обновление?'}</span>
        <div className="whatsnew-rate-votes">
          {(
            [
              ['up', <IconThumbsUp key="i" size={15} />, 'Нравится'],
              ['down', <IconThumbsDown key="i" size={15} />, 'Не нравится'],
            ] as const
          ).map(([v, icon, label]) => (
            <button
              key={v}
              className={`btn sm ${mine.vote === v ? 'primary' : 'ghost'}`}
              disabled={busy}
              aria-pressed={mine.vote === v}
              onClick={() => void send(v, text)}
            >
              {icon} {label}
            </button>
          ))}
        </div>
      </div>
      {mine.vote && (
        <div className="whatsnew-rate-comment">
          <textarea
            rows={2}
            maxLength={500}
            value={text}
            placeholder={mine.vote === 'up' ? 'Что понравилось больше всего? (необязательно)' : 'Что не так или что починить? (необязательно)'}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="btn sm" disabled={busy || text.trim() === mine.text} onClick={() => void send(mine.vote!, text)}>
            {mine.text ? 'Изменить' : 'Отправить'}
          </button>
        </div>
      )}
    </div>
  )
}
