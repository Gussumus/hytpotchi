import { useEffect, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api, type GameEventCard } from '../lib/ipc'
import { loaderName } from '../lib/format'
import { IconCheck, IconClock, IconGift, IconPlay } from './Icons'

/** Какие события игрок отметил «Пойду» — на этом компьютере (список публичный, без ников) */
const GOING_KEY = 'hyt.events.going'
const readGoing = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(GOING_KEY) ?? '[]') as string[]
  } catch {
    return []
  }
}
const writeGoing = (ids: string[]) => {
  try {
    localStorage.setItem(GOING_KEY, JSON.stringify(ids.slice(-50)))
  } catch {
    /* ignore */
  }
}

/** «через 2 д 3 ч», «через 45 мин», «идёт сейчас» */
function countdown(start: number, end: number, now: number) {
  if (now >= start) return now < end ? 'идёт сейчас' : 'закончилось'
  const m = Math.ceil((start - now) / 60_000)
  if (m < 60) return `через ${m} мин`
  const h = Math.floor(m / 60)
  if (h < 24) return `через ${h} ч ${m % 60} мин`
  return `через ${Math.floor(h / 24)} д ${h % 24} ч`
}

const when = (ms: number) => new Date(ms).toLocaleString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

/** Напоминание Windows за час до начала, пока лаунчер открыт (колокольчик пришлёт и сервер) */
const timers = new Map<string, number>()
function scheduleReminder(e: GameEventCard) {
  if (timers.has(e.id)) return
  const at = e.start - 3_600_000 - Date.now()
  if (at <= 0 || at > 86_400_000) return
  timers.set(
    e.id,
    window.setTimeout(() => void api.desktopNotify('Через час начинается событие', e.title).catch(() => {}), at),
  )
}

/** Картинки событий на время работы лаунчера */
const images = new Map<string, string | null>()

function EventImage({ id }: { id: string }) {
  const [src, setSrc] = useState(images.get(id) ?? null)
  useEffect(() => {
    if (images.has(id)) return
    let alive = true
    api
      .eventImage(id)
      .then((r) => `data:${r.type};base64,${r.data}`)
      .catch(() => null)
      .then((url) => {
        images.set(id, url)
        if (alive) setSrc(url)
      })
    return () => {
      alive = false
    }
  }, [id])
  return src ? <img className="event-image" src={src} alt="" /> : null
}

function EventCard({ e, going, onGoing, names, now }: { e: GameEventCard; going: boolean; onGoing: (on: boolean) => void; names: Map<string, string>; now: number }) {
  const joinWorld = useStore((s) => s.joinWorld)
  const live = now >= e.start && now < e.end
  const w = e.where
  return (
    <div className={`card event-card ${live ? 'live' : ''}`}>
      {e.image && <EventImage id={e.id} />}
      <div className="event-when">
        <IconClock size={14} /> <strong>{countdown(e.start, e.end, now)}</strong>
        <span className="muted small">{when(e.start)}</span>
      </div>
      <h3>{e.title}</h3>
      <p className="small event-desc">{e.description}</p>
      <div className="muted small">
        {w.kind === 'server'
          ? `Сервер «${w.name}» · Minecraft ${w.version}${w.loader !== 'vanilla' ? ` · ${loaderName(w.loader)}` : ''}`
          : w.kind === 'world'
            ? `Мир ${w.host} — заходите через «Друзья»`
            : 'В своих мирах'}{' '}
        · проводит {e.author}
      </div>
      {e.prizes.length > 0 && (
        <div className="event-prizes small">
          <IconGift size={13} /> Призы: {e.prizes.map((p) => names.get(p) ?? p).join(', ')}
        </div>
      )}
      <div className="row event-actions">
        <button className={`btn sm ${going ? 'primary' : 'ghost'}`} onClick={() => onGoing(!going)}>
          {going && <IconCheck size={14} />} {going ? 'Иду' : 'Пойду'}
        </button>
        <span className="muted small">идут: {e.going}</span>
        <span className="spacer" />
        {live && w.kind === 'server' && (
          <button
            className="btn primary sm"
            onClick={() => void joinWorld({ friendName: w.name, address: w.address, mc: w.version, loader: w.loader === 'vanilla' ? null : w.loader, kind: 'server' })}
          >
            <IconPlay size={14} /> Играть
          </button>
        )}
      </div>
    </div>
  )
}

/** «Главная» → «Скоро» (ROADMAP 37): события с отсчётом и «Пойду» */
export function UpcomingEvents() {
  const toast = useStore((s) => s.toast)
  const account = useStore((s) => activeAccount(s))
  const [events, setEvents] = useState<GameEventCard[]>([])
  const [going, setGoing] = useState(readGoing)
  const [names, setNames] = useState(new Map<string, string>())
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    api
      .eventsList()
      .then((r) => setEvents(r.events))
      .catch(() => {})
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])
  useEffect(() => {
    if (!events.some((e) => e.prizes.length)) return
    api
      .cosmeticsCatalog()
      .then((c) => setNames(new Map(c.items.map((x) => [x.id, x.name]))))
      .catch(() => {})
  }, [events])
  useEffect(() => {
    for (const e of events) if (going.includes(e.id)) scheduleReminder(e)
  }, [events, going])

  async function setGoingFor(e: GameEventCard, on: boolean) {
    if (!account || !(account.kind === 'hytpotchi' || !!account.hytpotchi)) {
      toast('info', 'Отметиться можно с аккаунтом Hytpotchi — добавьте его в «Аккаунтах»')
      return
    }
    try {
      const r = await api.referral<{ going: number; me: boolean }>(account.id, 'events/going', { id: e.id, going: on })
      const next = on ? [...going.filter((x) => x !== e.id), e.id] : going.filter((x) => x !== e.id)
      setGoing(next)
      writeGoing(next)
      setEvents((list) => list.map((x) => (x.id === e.id ? { ...x, going: r.going } : x)))
      if (on) toast('success', 'Напомним за час до начала')
    } catch (err) {
      toast('error', (err as Error).message)
    }
  }

  const shown = events.filter((e) => e.end > now).slice(0, 3)
  if (!shown.length) return null
  return (
    <>
      <div className="section-head">
        <h2>Скоро</h2>
      </div>
      <div className="event-grid">
        {shown.map((e) => (
          <EventCard key={e.id} e={e} going={going.includes(e.id)} onGoing={(on) => void setGoingFor(e, on)} names={names} now={now} />
        ))}
      </div>
    </>
  )
}
