import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { plural } from '../lib/format'
import { ConfirmButton, PanelHead } from './AdminUi'
import { IconChart, IconPlus, IconSend, IconTrash } from './Icons'

interface Poll {
  id: string
  question: string
  options: string[]
  votes: number[]
  by: string
  at: number
  end: number | null
  closed: boolean
}

const day = (ms: number) => new Date(ms).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })

/** «Объявление» → «Опрос» (ROADMAP 49): вопрос на «Главной» у всех, кто вошёл в аккаунт Hytpotchi */
export function PollsAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [polls, setPolls] = useState<Poll[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState(['', ''])
  const [days, setDays] = useState(7)

  // Старый сервер действия не знает: раздела просто нет
  useEffect(() => {
    api.adminCall<{ polls: Poll[] }>(accountId, 'polls').then((r) => setPolls(r.polls ?? null), () => setPolls(null))
  }, [accountId])

  const call = useCallback(
    async (action: string, body: Record<string, unknown>, done: string) => {
      setSaving(true)
      try {
        setPolls((await api.adminCall<{ polls: Poll[] }>(accountId, action, body)).polls)
        toast('success', done)
        return true
      } catch (e) {
        toast('error', (e as Error).message)
        return false
      } finally {
        setSaving(false)
      }
    },
    [accountId, toast],
  )

  if (!polls) return null
  const filled = options.map((o) => o.trim()).filter(Boolean)
  const ready = question.trim().length >= 5 && filled.length >= 2

  return (
    <section className="settings-block">
      <PanelHead icon={<IconChart size={18} />} title="Опрос" hint="Вопрос с вариантами на главной. Идёт один опрос: новый закроет прежний. Итоги игрок видит после ответа." />
      <form
        className="admin-form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!ready || !(await call('polls/save', { question, options: filled, end: days ? Date.now() + days * 86_400_000 : null }, 'Опрос запущен'))) return
          setQuestion('')
          setOptions(['', ''])
        }}
      >
        <label className="field admin-form-wide">
          <span>Вопрос</span>
          <input value={question} maxLength={160} placeholder="Что добавить в лаунчер следующим?" onChange={(e) => setQuestion(e.target.value)} />
        </label>
        {options.map((o, i) => (
          <label key={i} className="field">
            <span>Вариант {i + 1}</span>
            <input value={o} maxLength={60} onChange={(e) => setOptions(options.map((x, k) => (k === i ? e.target.value : x)))} />
          </label>
        ))}
        <label className="field">
          <span>Сколько идёт</span>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={3}>3 дня</option>
            <option value={7}>Неделю</option>
            <option value={30}>30 дней</option>
            <option value={0}>Пока не закончу сам</option>
          </select>
        </label>
        <div className="admin-form-foot admin-form-wide">
          {options.length < 6 && (
            <button className="btn ghost sm" type="button" onClick={() => setOptions([...options, ''])}>
              <IconPlus size={14} /> Ещё вариант
            </button>
          )}
          <span className="spacer" />
          <button className="btn primary sm" type="submit" disabled={saving || !ready}>
            <IconSend size={14} /> Запустить опрос
          </button>
        </div>
      </form>
      <div className="admin-list">
        {polls.map((p) => {
          const total = p.votes.reduce((a, b) => a + b, 0)
          return (
            <div key={p.id} className="admin-item">
              <div className="admin-item-main">
                <div className="admin-item-title">
                  <strong>{p.question}</strong>
                  <span className={`tag ${p.closed ? '' : 'strong'}`}>{p.closed ? 'закончен' : p.end ? `идёт до ${day(p.end)}` : 'идёт'}</span>
                </div>
                <div className="muted small">
                  {day(p.at)}, {total} {plural(total, 'голос', 'голоса', 'голосов')}
                </div>
                <ul className="poll-results">
                  {p.options.map((o, i) => (
                    <li key={i}>
                      <span>{o}</span>
                      <b>
                        {p.votes[i]}
                        {total > 0 && ` (${Math.round((p.votes[i] / total) * 100)}%)`}
                      </b>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="admin-item-actions">
                {!p.closed && (
                  <ConfirmButton question="Закончить опрос?" yes="Закончить" disabled={saving} onConfirm={() => void call('polls/close', { id: p.id }, 'Опрос закончен')}>
                    Закончить
                  </ConfirmButton>
                )}
                <ConfirmButton question="Удалить вместе с голосами?" yes="Удалить" disabled={saving} onConfirm={() => void call('polls/remove', { id: p.id }, 'Опрос удалён')}>
                  <IconTrash size={14} /> Удалить
                </ConfirmButton>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
