import { useCallback, useEffect, useRef, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'

export interface SupportMessage {
  from: 'player' | 'admin'
  by: string
  text: string
  at: number
  crashId: string | null
}
export interface SupportThread {
  userId: string
  nick: string
  messages: SupportMessage[]
  updated: number
  unreadAdmin: number
  unreadPlayer: number
  /** «Поддержка» передала админу */
  status?: 'escalated'
  escalatedBy?: string
  /** Решено или закрыто: переписка в архиве поддержки, игрок видит только надпись */
  closed?: { status: 'resolved' | 'closed'; at: number; by: string }
}

/** Игроку запрещено писать в поддержку (until null — навсегда) */
export interface SupportBlockInfo {
  until: number | null
  reason: string
}

type Status = { adminsOnline: number; thread: SupportThread | null; blocked?: SupportBlockInfo | null }

/** Прошлое обращение игрока (ROADMAP 37) — только чтение */
interface PastTicket {
  id: string
  status: 'resolved' | 'closed'
  at: number
  messages: SupportMessage[]
}

const time = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Сообщения переписки (общие для игрока и админки) */
export function Thread({ messages, mineFrom, onCrash }: { messages: SupportMessage[]; mineFrom: 'player' | 'admin'; onCrash?: (id: string) => void }) {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [messages.length])
  return (
    <div className="support-thread">
      {messages.map((m, i) => (
        <div key={i} className={`support-msg ${m.from === mineFrom ? 'mine' : ''}`}>
          {m.text}
          {m.crashId &&
            (onCrash ? (
              <button className="btn ghost sm" onClick={() => onCrash(m.crashId!)}>
                Отчёт о вылете
              </button>
            ) : (
              <span className="muted small">📎 приложен отчёт о вылете</span>
            ))}
          <span className="muted small">
            {m.from === 'admin' ? `${m.by} (админ)` : m.by} · {time(m.at)}
          </span>
        </div>
      ))}
      <div ref={end} />
    </div>
  )
}

/**
 * «Написать админу» — кнопка справа снизу. Показывает, сколько админов в сети,
 * переписку и форму. К сообщению можно приложить последний вылет игры: лаунчер отправит
 * отчёт о вылете и прикрепит его номер. Админы отвечают из вкладки «Админ».
 */
export function Support() {
  const account = useStore(activeAccount)
  const toast = useStore((s) => s.toast)
  const crashes = useStore((s) => s.crashes)
  const instances = useStore((s) => s.instances)
  const markSent = useStore((s) => s.markCrashSent)
  const [open, setOpen] = useState(false)
  const [online, setOnline] = useState<number | null>(null)
  const [thread, setThread] = useState<SupportThread | null>(null)
  const [blocked, setBlocked] = useState<SupportBlockInfo | null>(null)
  const [unread, setUnread] = useState(0)
  const [text, setText] = useState('')
  const [attach, setAttach] = useState(true)
  const [busy, setBusy] = useState(false)
  /** «Прошлые обращения»: null — показываем текущую переписку */
  const [history, setHistory] = useState<PastTicket[] | 'loading' | null>(null)
  const [openTicket, setOpenTicket] = useState<string | null>(null)
  // Лицензия без аккаунта Hytpotchi тоже может написать (сервер проверит её по токену Minecraft)
  const accountId = account ? account.id : null

  // Последняя сборка, которая вылетела, — её отчёт можно приложить
  const crashedId = Object.keys(crashes).find((id) => crashes[id])
  const crashedName = instances.find((i) => i.id === crashedId)?.name

  const refresh = useCallback(async () => {
    if (!accountId) return
    try {
      const r = await api.supportCall<Status>(accountId, 'status')
      setOnline(r.adminsOnline)
      setThread(r.thread)
      setBlocked(r.blocked ?? null)
      setUnread(0)
    } catch {
      /* сервер недоступен — покажем позже */
    }
  }, [accountId])

  // Колокольчик: «Ответ поддержки» открывает это окно
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener('hyt-open-support', show)
    return () => window.removeEventListener('hyt-open-support', show)
  }, [])

  // Открыто — обновляем часто; закрыто — редко (чтобы заметить ответ админа)
  useEffect(() => {
    if (!accountId) return
    let alive = true
    const tick = async () => {
      if (open) return refresh()
      try {
        const r = await api.supportCall<Status>(accountId, 'status')
        if (!alive) return
        setOnline(r.adminsOnline)
        // Пока окно закрыто, ответ не отмечаем прочитанным у себя: считаем новые сообщения админа
        const seen = thread?.messages.length ?? 0
        const fresh = (r.thread?.messages ?? []).slice(seen).filter((m) => m.from === 'admin').length
        if (fresh > 0) setUnread(fresh)
      } catch {
        /* ignore */
      }
    }
    void tick()
    // Закрытое окно — раз в 10 минут: об ответе поддержки и так сообщит колокольчик (синхронизация друзей)
    const t = setInterval(tick, open ? 15_000 : 10 * 60_000)
    return () => {
      alive = false
      clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- thread читаем в момент опроса
  }, [accountId, open, refresh])

  async function toggleHistory() {
    if (history) {
      setHistory(null)
      return
    }
    if (!accountId) return
    setHistory('loading')
    setOpenTicket(null)
    try {
      const r = await api.supportCall<{ tickets: PastTicket[] }>(accountId, 'history')
      setHistory(r.tickets)
    } catch (e) {
      setHistory(null)
      toast('error', (e as Error).message)
    }
  }

  async function send() {
    if (!accountId || !text.trim()) return
    setBusy(true)
    try {
      let crashId: string | null = null
      if (attach && crashedId) {
        const c = crashes[crashedId]!
        crashId = c.sent ?? (await api.crashSend(crashedId, accountId, c.exitCode, text.trim()))
        markSent(crashedId, crashId)
      }
      const r = await api.supportCall<{ thread: SupportThread }>(accountId, 'send', { text: text.trim(), crashId })
      setThread(r.thread)
      setText('')
    } catch (e) {
      toast('error', (e as Error).message)
      // Заблокировали, пока окно было открыто — покажем почему
      void refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {open && (
        <div className="support" role="dialog" aria-label="Написать админу">
          <div className="row">
            <strong>{history ? 'Прошлые обращения' : 'Написать админу'}</strong>
            <span className="spacer" />
            {accountId && (
              <button className="btn ghost sm" onClick={() => void toggleHistory()}>
                {history ? '← Назад' : 'Прошлые обращения'}
              </button>
            )}
            <button className="icon-btn sm" aria-label="Закрыть" onClick={() => setOpen(false)}>
              ×
            </button>
          </div>
          {history ? (
            history === 'loading' ? (
              <p className="muted small">Загружаем…</p>
            ) : history.length === 0 ? (
              <p className="muted small">Прошлых обращений нет. Здесь появятся решённые и закрытые обращения.</p>
            ) : (
              <ul className="support-history">
                {history.map((t) => (
                  <li key={t.id}>
                    <button className="support-past" onClick={() => setOpenTicket(openTicket === t.id ? null : t.id)} aria-expanded={openTicket === t.id}>
                      <span className={`support-past-status ${t.status}`}>{t.status === 'resolved' ? 'Решено' : 'Закрыто'}</span>
                      <span className="support-past-text">{t.messages[0]?.text ?? ''}</span>
                      <span className="muted small">{time(t.at)}</span>
                    </button>
                    {openTicket === t.id && <Thread messages={t.messages} mineFrom="player" />}
                  </li>
                ))}
              </ul>
            )
          ) : !accountId ? (
            <p className="muted small">Чтобы написать админам, войдите в аккаунт Hytpotchi во вкладке «Аккаунты».</p>
          ) : (
            <>
              <span className="muted small">
                {online === null
                  ? 'Проверяем, кто в сети…'
                  : online > 0
                    ? `Админов в сети: ${online} — ответят быстро`
                    : 'Сейчас админов нет в сети — ответят, как только зайдут'}
              </span>
              {thread && thread.messages.length > 0 ? (
                <Thread messages={thread.messages} mineFrom="player" />
              ) : thread?.closed ? (
                <p className="support-closed">
                  {thread.closed.status === 'resolved' ? 'Ваше обращение решено.' : 'Ваше обращение закрыто.'} Если проблема осталась — напишите снова.
                </p>
              ) : (
                <p className="muted small">Опишите проблему: что делали и что пошло не так. Ответ придёт сюда.</p>
              )}
              {blocked ? (
                <p className="support-blocked">
                  Вам запрещено писать в поддержку {blocked.until === null ? 'навсегда' : `до ${time(blocked.until)}`}.
                  {blocked.reason && ` Причина: ${blocked.reason}`}
                </p>
              ) : (
              <>
              <textarea rows={3} maxLength={2000} placeholder="Сообщение" value={text} onChange={(e) => setText(e.target.value)} />
              {crashedId && (
                <label className="support-attach">
                  <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
                  Приложить последний вылет («{crashedName ?? 'сборка'}»)
                </label>
              )}
              <div className="row">
                <span className="spacer" />
                <button className="btn primary sm" disabled={busy || !text.trim()} onClick={() => void send()}>
                  {busy ? 'Отправляем…' : 'Отправить'}
                </button>
              </div>
              </>
              )}
            </>
          )}
        </div>
      )}
      <button className="support-fab" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`dot ${online ? 'on' : ''}`} aria-hidden />
        Написать админу
        {online ? <span className="muted small">· {online} в сети</span> : null}
        {unread > 0 && !open && <span className="nav-badge">{unread}</span>}
      </button>
    </>
  )
}
