import { Ellipsis, X } from 'lucide-react'
import { PublicAvatar } from './PublicAvatar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { ChatMessage, ChatView } from '../lib/types'
import { Modal } from './Modal'
import { IconFlag, IconSend } from './Icons'

const MAX_TEXT = 400
/** Пока переписываются, спрашиваем часто; три минуты тишины — реже: запросы к серверу не бесплатные */
const FAST_MS = 6_000
const SLOW_MS = 25_000
const QUIET_AFTER = 3 * 60_000

const time = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
const day = (at: number) => new Date(at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })

/** Переписка с другом (ROADMAP 8). Сервер: server/skins/src/chat.ts */
function ChatPane({title,children,footer,onClose}:Parameters<typeof Modal>[0]){
  const [tools,showTools]=useState(false)
  return <section className={'go-conversation'+(tools?' go-tools-open':'')}>
    <div className="go-peer">{title}
      <button title="Управление диалогом" aria-label="Управление диалогом" aria-expanded={tools} onClick={()=>showTools(!tools)}><Ellipsis/></button>
      <button title="Закрыть диалог (Esc)" onClick={onClose} aria-label="Закрыть диалог"><X/></button></div>
    {children}
    <div className="go-compose">{footer}</div>
  </section>
}

export function FriendChat({ friend, onClose,inline=false,readOnly=false,onRead,drafts }: { friend: { id: string; nick: string; online?:boolean }; onClose: () => void; inline?:boolean;readOnly?:boolean;onRead?:(id:string)=>void;drafts?:Map<string,string> }) {
  const Frame=inline?ChatPane:Modal
  const toast = useStore((s) => s.toast)
  const [messages, setMessages] = useState<ChatMessage[] | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState(()=>drafts?.get(friend.id)??'')
  const [busy, setBusy] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [reason, setReason] = useState('')
  const lastId = useRef<string | undefined>(undefined)
  const activeAt = useRef(Date.now())
  const listRef = useRef<HTMLDivElement>(null)

  const apply = useCallback(
    (r: ChatView) => {
      setBlocked(r.blocked)
      setError(null)
      onRead?.(friend.id)
      if (r.messages.length) {
        activeAt.current = Date.now()
        lastId.current = r.messages.at(-1)!.id
      }
      setMessages((prev) => {
        const known = new Set(prev?.map((m) => m.id))
        const fresh = r.messages.filter((m) => !known.has(m.id))
        return fresh.length || !prev ? [...(prev ?? []), ...fresh] : prev
      })
      // Прочитано: число у друга и в меню убираем сразу, не дожидаясь синхронизации
      const { friends, setFriends } = useStore.getState()
      const unread = friends?.snapshot?.chat?.unread
      if (friends?.snapshot && unread?.[friend.id]) {
        const rest = { ...unread }
        delete rest[friend.id]
        setFriends({ ...friends, snapshot: { ...friends.snapshot, chat: { unread: rest } } })
      }
    },
    [friend.id,onRead],
  )

  useEffect(() => {
    let alive = true
    let timer = 0
    const tick = async () => {
      // Окно свёрнуто: не спрашиваем и не отмечаем прочитанным
      if (!document.hidden) {
        try {
          const r = await api.friendsChat<ChatView>('list', { id: friend.id, after: lastId.current })
          if (alive) apply(r)
        } catch (e) {
          if (alive) setError((e as Error).message)
        }
      }
      if (alive) timer = window.setTimeout(tick, Date.now() - activeAt.current > QUIET_AFTER ? SLOW_MS : FAST_MS)
    }
    void tick()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [friend.id, apply])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages])

  async function send() {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    try {
      apply(await api.friendsChat<ChatView>('send', { id: friend.id, text: value, after: lastId.current }))
      if(drafts?.get(friend.id)?.trim()===value)drafts.delete(friend.id)
      setText('')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleBlock() {
    setBusy(true)
    try {
      const r = await api.friendsChat<ChatView>('block', { id: friend.id, on: !blocked })
      setBlocked(r.blocked)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function report() {
    setBusy(true)
    try {
      await api.friendsChat('report', { id: friend.id, reason })
      setReporting(false)
      setReason('')
      toast('success', 'Жалоба отправлена. Ответ придёт в «Написать админу»')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Frame
      title={<span className="row">
        <span className={inline?'go-avatar':undefined}><PublicAvatar key={friend.nick} nick={friend.nick} size={32}>{inline?friend.nick[0]:null}</PublicAvatar></span>
        <span>{friend.nick}{inline&&<small className={friend.online?'go-online':''}>{friend.online?'В сети':'Не в сети'}</small>}</span>
      </span>}
      subtitle="Последние 100 сообщений, хранятся 30 дней"
      onClose={onClose}
      width={520}
      footer={
        blocked ? (
          <>
            <span className="muted small">Вы не принимаете сообщения от {friend.nick}</span>
            <span className="spacer" />
            <button className="btn primary sm" disabled={busy} onClick={() => void toggleBlock()}>
              Снова принимать
            </button>
          </>
        ) : readOnly ? <small className="muted">Для ответа переключите Minecraft в оконный режим.</small> : (
          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <textarea
              autoFocus
              rows={2}
              maxLength={MAX_TEXT}
              value={text}
              disabled={busy}
              aria-label={`Сообщение для ${friend.nick}`}
              placeholder="Сообщение"
              onChange={(e) => {
                activeAt.current = Date.now()
                setText(e.target.value)
                drafts?.set(friend.id,e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <button className="btn primary" disabled={busy || !text.trim()} aria-label="Отправить" title="Отправить (Enter)">
              <IconSend size={16} />
            </button>
          </form>
        )
      }
    >
      <div className="chat-tools">
        {!blocked && (
          <button className="btn ghost sm" disabled={busy} onClick={() => void toggleBlock()}>
            Не принимать сообщения
          </button>
        )}
        <button className="btn ghost sm" aria-expanded={reporting} onClick={() => setReporting(!reporting)}>
          <IconFlag size={13} /> Пожаловаться
        </button>
      </div>
      {reporting && (
        <div className="chat-report">
          <label className="field">
            <span>Что случилось? Админы увидят последние 10 сообщений этой переписки.</span>
            <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button className="btn primary sm" disabled={busy || reason.trim().length < 3} onClick={() => void report()}>
            Отправить жалобу
          </button>
        </div>
      )}
      {error && <div className="error-box">{error}</div>}
      <div className="chat-list" ref={listRef} role="log" aria-label={`Переписка с ${friend.nick}`} tabIndex={0}>
        {!messages && !error && <span className="spinner" />}
        {messages?.length === 0 && <p className="muted small">Сообщений пока нет. Напишите первым.</p>}
        {messages?.map((m, i) => (
          <div key={m.id} className="chat-item">
            {(i === 0 || day(messages[i - 1].at) !== day(m.at)) && <div className="chat-day muted small">{day(m.at)}</div>}
            <div className={`chat-msg ${m.from === friend.id ? '' : 'own'}`}>
              <span>{m.text}</span>
              <time className="small">{time(m.at)}</time>
            </div>
          </div>
        ))}
      </div>
    </Frame>
  )
}
