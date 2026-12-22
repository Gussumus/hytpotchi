import { useEffect, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'
import type { PollView } from '../lib/types'
import { plural } from '../lib/format'

/** Опрос на «Главной» (ROADMAP 49). Старый сервер или нет опроса: ничего не показываем */
export function PollCard() {
  const toast = useStore((s) => s.toast)
  const account = useStore(activeAccount)
  const accountId = account && (account.kind === 'hytpotchi' || account.hytpotchi) ? account.id : null
  const [poll, setPoll] = useState<PollView | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setPoll(null)
    if (!accountId) return
    let alive = true
    api.referral<{ poll: PollView | null }>(accountId, 'polls/current').then(
      (r) => alive && setPoll(r.poll ?? null),
      () => {},
    )
    return () => {
      alive = false
    }
  }, [accountId])

  if (!poll || !accountId) return null
  const total = poll.votes?.reduce((a, b) => a + b, 0) ?? 0

  async function vote(option: number) {
    setBusy(true)
    try {
      setPoll((await api.referral<{ poll: PollView }>(accountId!, 'polls/vote', { id: poll!.id, option })).poll)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="poll-card" aria-label="Опрос">
      <h2>{poll.question}</h2>
      <div className="poll-options">
        {poll.options.map((text, i) => {
          const share = poll.votes && total ? Math.round((poll.votes[i] / total) * 100) : null
          return (
            <button
              key={i}
              className={`poll-option ${poll.mine === i ? 'mine' : ''}`}
              aria-pressed={poll.mine === i}
              disabled={busy}
              style={{ ['--share' as string]: `${share ?? 0}%` }}
              onClick={() => void vote(i)}
            >
              <span>{text}</span>
              {share !== null && <b>{share}%</b>}
            </button>
          )
        })}
      </div>
      <p className="muted small">
        {poll.votes ? `${total} ${plural(total, 'голос', 'голоса', 'голосов')}. Можно выбрать другой вариант.` : 'Итоги появятся после вашего ответа.'}
        {poll.end !== null && ` До ${new Date(poll.end).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}.`}
      </p>
    </section>
  )
}
