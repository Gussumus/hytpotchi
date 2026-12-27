import { useCallback, useEffect, useRef, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api, events } from '../lib/ipc'
import type { Friend, Notice } from '../lib/types'
import { ago, NOTICE_META, notifyEnabled } from '../lib/notices'
import { IconBell } from './Icons'

/** Без синхронизации друзей (выключены) — сами спрашиваем сервер так часто */
const POLL_MS = 3 * 60_000
/** Своих событий лаунчера (приглашения) в колокольчике — не больше */
const MAX_LOCAL = 20

const localKey = (id: string) => `hyt.bell.${id}`
const notifiedKey = (id: string) => `hyt.bell.notified.${id}`

function loadLocal(id: string): { items: Notice[]; readAt: number } {
  try {
    const v = JSON.parse(localStorage.getItem(localKey(id)) ?? 'null') as { items: Notice[]; readAt: number } | null
    return v && Array.isArray(v.items) ? v : { items: [], readAt: 0 }
  } catch {
    return { items: [], readAt: 0 }
  }
}
function saveLocal(id: string, v: { items: Notice[]; readAt: number }) {
  try {
    localStorage.setItem(localKey(id), JSON.stringify(v))
  } catch {
    /* хранилище недоступно — забудем после перезапуска */
  }
}

/**
 * Колокольчик в верхней панели (ROADMAP 32): история событий с сервера (inbox.ts) и приглашения в мир,
 * непрочитанные — число на значке. Пока лаунчер свёрнут или в трее, новые события приходят
 * уведомлениями Windows (что именно — галочки в «Настройках»).
 */
export function Bell() {
  const account = useStore(activeAccount)
  const friends = useStore((s) => s.friends)
  const setScreen = useStore((s) => s.setScreen)
  const isHytpotchi = account?.kind === 'hytpotchi' || account?.kind === 'offline' || !!account?.hytpotchi
  const accountId = account && isHytpotchi ? account.id : null

  const [server, setServer] = useState<Notice[]>([])
  const [readAt, setReadAt] = useState(0)
  const [local, setLocal] = useState<{ items: Notice[]; readAt: number }>({ items: [], readAt: 0 })
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const lastRef = useRef(0)
  /** До какого времени уже показали уведомления Windows — после перезапуска старое не повторяем */
  const notifiedRef = useRef(0)

  /** Уведомление Windows — только когда окно не в фокусе и вид включён в «Настройках» */
  const desktop = useCallback((n: Notice) => {
    const { prefs } = useStore.getState()
    if (!prefs.notifyDesktop || !notifyEnabled(prefs.notify, n.kind)) return
    if (document.hasFocus()) return
    api.desktopNotify(`${NOTICE_META[n.kind].icon} ${NOTICE_META[n.kind].title}`, n.text).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    if (!accountId) return
    try {
      const r = await api.noticesList(accountId)
      setServer(r.items)
      setReadAt(r.readAt)
      lastRef.current = Math.max(lastRef.current, r.items[0]?.at ?? 0)
      const fresh = r.items.filter((n) => n.at > notifiedRef.current && n.at > r.readAt)
      if (fresh.length) {
        notifiedRef.current = Math.max(...fresh.map((n) => n.at))
        localStorage.setItem(notifiedKey(accountId), String(notifiedRef.current))
        // Пачкой (лаунчер был выключен) — не больше трёх, самые новые
        fresh.slice(0, 3).forEach(desktop)
      }
    } catch {
      // Сервер недоступен — спросим позже
    }
  }, [accountId, desktop])

  // Смена аккаунта: свой колокольчик у каждого
  useEffect(() => {
    setServer([])
    setReadAt(0)
    setOpen(false)
    lastRef.current = 0
    if (!accountId) return
    setLocal(loadLocal(accountId))
    const saved = Number(localStorage.getItem(notifiedKey(accountId)))
    // Первый запуск с колокольчиком — старые события уведомлениями Windows не присылаем
    notifiedRef.current = saved > 0 ? saved : Date.now()
    if (!(saved > 0)) localStorage.setItem(notifiedKey(accountId), String(notifiedRef.current))
    void load()
  }, [accountId, load])

  // Синхронизация друзей (раз в 45 с) сообщает время последнего уведомления — грузим, только если новое
  const last = friends?.snapshot?.inbox?.last ?? 0
  useEffect(() => {
    if (last > lastRef.current) void load()
  }, [last, load])

  // Друзья выключены — синхронизации нет, спрашиваем сами
  const syncing = !!friends?.snapshot
  useEffect(() => {
    if (!accountId || syncing) return
    const t = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(t)
  }, [accountId, syncing, load])

  // Только рост счётчика. Не передаём содержание личных сообщений в игровую плашку.
  useEffect(()=>{
    if(typeof BroadcastChannel==='undefined')return
    const channel=new BroadcastChannel('hyt-chat-read')
    channel.onmessage=({data})=>{
      const {friends,setFriends}=useStore.getState()
      const snapshot=friends?.snapshot
      if(typeof data!=='string'||!friends||!snapshot?.chat?.unread[data])return
      const unread={...snapshot.chat.unread}
      delete unread[data]
      setFriends({...friends,snapshot:{...snapshot,chat:{...snapshot.chat,unread}}})
    }
    return ()=>channel.close()
  },[])
  const chatRef = useRef<Record<string, number> | null>(null)
  useEffect(() => {
    const now = friends?.snapshot?.chat?.unread
    if (!now) return
    const before = chatRef.current
    chatRef.current = {...now}
    if (!before) return
    for (const f of friends.snapshot!.friends) {
      if ((now[f.id] ?? 0) <= (before[f.id] ?? 0)) continue
      const {prefs}=useStore.getState()
      if(!notifyEnabled(prefs.notify,'chat')) continue
      const fallback=()=>desktop({ id: `chat-${f.id}`, kind: 'chat', text: `${f.nick}: новое сообщение`, at: Date.now(), from: f.nick })
      void api.overlayChat(f.id,f.nick,now[f.id]).then(shown=>{if(!shown)fallback()}).catch(fallback)
    }
  }, [friends, desktop])
  useEffect(() => {
    chatRef.current = null
  }, [accountId])

  // Приглашение в мир — в колокольчик и уведомлением Windows
  useEffect(() => {
    if (!accountId) return
    return events.friendInvite((inv) => {
      const what = inv.instance ? ` (${inv.instance.name}, ${inv.instance.mc})` : ''
      const n: Notice = {
        id: `inv-${inv.id}`,
        kind: 'invite',
        text: `${inv.fromNick} зовёт вас в свой мир${what}${inv.note ? `: «${inv.note}»` : ''}`,
        at: Date.now(),
        from: inv.fromNick,
      }
      setLocal((prev) => {
        if (prev.items.some((x) => x.id === n.id)) return prev
        const next = { ...prev, items: [n, ...prev.items].slice(0, MAX_LOCAL) }
        saveLocal(accountId, next)
        return next
      })
      desktop(n)
    })
  }, [accountId, desktop])

  // Друг зашёл в игру — только уведомлением Windows (в колокольчике это было бы слишком часто)
  const playingRef = useRef<Map<string, string> | null>(null)
  const list = friends?.snapshot?.friends
  useEffect(() => {
    if (!list) return
    const now = new Map(list.filter((f: Friend) => f.online && f.activity).map((f) => [f.id, f.activity!.instance]))
    const before = playingRef.current
    playingRef.current = now
    // Первый снимок после запуска — это не «зашёл», а «уже играл»
    if (!before) return
    for (const f of list) {
      if (f.online && f.activity && !before.has(f.id)) {
        desktop({ id: `play-${f.id}`, kind: 'playing', text: `${f.nick} играет: ${f.activity.instance} (${f.activity.mc})`, at: Date.now(), from: f.nick })
      }
    }
  }, [list, desktop])

  // Клик мимо панели — закрыть
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  if (!accountId) return null

  const items = [...server, ...local.items].sort((a, b) => b.at - a.at)
  const isUnread = (n: Notice) => (n.id.startsWith('inv-') ? n.at > local.readAt : n.at > readAt)
  const unread = items.filter(isUnread).length

  function toggle() {
    if (open) return setOpen(false)
    setOpen(true)
    // Открыли — всё прочитано (подсветка непрочитанных остаётся, пока панель открыта)
    if (!accountId || unread === 0) return
    const top = server[0]?.at ?? 0
    if (top > readAt) {
      api
        .noticesRead(accountId, top)
        .then((r) => setTimeout(() => setReadAt(r.readAt), 1500))
        .catch(() => {})
    }
    if ((local.items[0]?.at ?? 0) > local.readAt) {
      const next = { ...local, readAt: Date.now() }
      saveLocal(accountId, next)
      setTimeout(() => setLocal(next), 1500)
    }
  }

  function go(n: Notice) {
    setOpen(false)
    // Кнопка уведомления ведёт сама; неизвестный вид (сервер новее лаунчера) — просто закрыть
    if (n.action?.go === 'plus') return setScreen('plus')
    const to = NOTICE_META[n.kind]?.go
    if (!to) return
    if (to === 'support') window.dispatchEvent(new Event('hyt-open-support'))
    else setScreen(to)
  }

  return (
    <div className="bell" ref={boxRef}>
      <button
        className={`win-btn bell-btn ${open ? 'on' : ''}`}
        onClick={toggle}
        aria-label={unread ? `Уведомления: ${unread} новых` : 'Уведомления'}
        aria-expanded={open}
      >
        <IconBell size={15} />
        {unread > 0 && <span className="bell-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Уведомления">
          <div className="bell-head">
            <strong>Уведомления</strong>
            <button
              className="btn ghost sm"
              onClick={() => {
                setOpen(false)
                setScreen('settings')
              }}
            >
              Настроить
            </button>
          </div>
          {items.length === 0 ? (
            <p className="muted small bell-empty">Пока пусто. Здесь появятся подарки, ответы поддержки, заявки в друзья и объявления.</p>
          ) : (
            <ul className="bell-list">
              {items.map((n) => (
                <li key={n.id}>
                  <button className={`bell-item ${isUnread(n) ? 'unread' : ''}`} onClick={() => go(n)}>
                    <span className="bell-icon" aria-hidden>
                      {NOTICE_META[n.kind]?.icon ?? '🔔'}
                    </span>
                    <span className="bell-text">
                      <span>{n.text}</span>
                      <span className="muted small">{ago(n.at)}</span>
                    </span>
                    {n.action && <span className="btn primary sm bell-action">{n.action.label}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
