import { useEffect, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api, openExternal, type PartnerServerCard } from '../lib/ipc'
import { loaderName } from '../lib/format'
import { IconExternal, IconFlag, IconPlay, IconPlus, IconServer } from './Icons'

/** Картинки серверов на время работы лаунчера */
const images = new Map<string, string | null>()

function ServerImage({ s }: { s: PartnerServerCard }) {
  const [src, setSrc] = useState(images.get(s.id) ?? null)
  useEffect(() => {
    if (!s.image || images.has(s.id)) return
    let alive = true
    api
      .partnerServerImage(s.id)
      .then((r) => `data:${r.type};base64,${r.data}`)
      .catch(() => null)
      .then((url) => {
        images.set(s.id, url)
        if (alive) setSrc(url)
      })
    return () => {
      alive = false
    }
  }, [s.id, s.image])
  return <div className="srv-art">{src ? <img src={src} alt="" /> : <IconServer size={28} />}</div>
}

/** «Пожаловаться» (ROADMAP 38): жалоба уходит админам серверов и владельцу */
function ReportServer({ s }: { s: PartnerServerCard }) {
  const account = useStore((st) => activeAccount(st))
  const toast = useStore((st) => st.toast)
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const hyt = account && (account.kind === 'hytpotchi' || !!account.hytpotchi)
  if (!open)
    return (
      <button className="btn ghost sm" title="Пожаловаться на сервер" aria-label="Пожаловаться на сервер" onClick={() => setOpen(true)}>
        <IconFlag size={13} />
      </button>
    )
  const send = async () => {
    if (!account || !hyt) return toast('error', 'Пожаловаться можно с аккаунта Hytpotchi — войдите в «Аккаунтах»')
    setBusy(true)
    try {
      await api.referral(account.id, 'servers/report', { id: s.id, reason })
      toast('success', 'Жалоба отправлена — админы проверят сервер')
      setOpen(false)
      setReason('')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="pshot-report srv-report">
      <input
        autoFocus
        maxLength={300}
        placeholder="Что не так с сервером?"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && reason.trim().length >= 3 && void send()}
      />
      <button className="btn danger sm" disabled={busy || reason.trim().length < 3} onClick={() => void send()}>
        Отправить
      </button>
      <button className="btn ghost sm" onClick={() => setOpen(false)}>
        Отмена
      </button>
    </div>
  )
}

function ServerCard({ s }: { s: PartnerServerCard }) {
  const joinWorld = useStore((st) => st.joinWorld)
  const running = useStore((st) => st.instances.some((i) => i.running))
  const loader = s.loader === 'vanilla' ? null : s.loader
  return (
    <div className="card srv-card">
      <ServerImage s={s} />
      <div className="srv-body">
        <div className="srv-title">
          <strong>{s.name}</strong>
          <span className={`srv-dot ${s.online ? 'on' : s.down ? 'down' : ''}`} />
          <span className="muted small">
            {s.online ? `${s.players ?? 0}${s.max ? ` / ${s.max}` : ''} онлайн` : s.down ? 'не отвечает' : 'проверяем…'}
          </span>
        </div>
        <div className="muted small">
          Minecraft {s.version} · {loader ? loaderName(loader) : 'без модов'}
        </div>
        <p className="srv-desc small">{s.description}</p>
        {s.news && <p className="srv-news small">📢 {s.news}</p>}
        <div className="row srv-actions">
          <button
            className="btn primary sm"
            disabled={running}
            title={running ? 'Сначала закройте запущенную игру' : `Создать сборку Minecraft ${s.version} и зайти на ${s.address}`}
            onClick={() => {
              void api.partnerServerPlay(s.id).catch(() => {})
              void joinWorld({ friendName: s.name, address: s.address, mc: s.version, loader, kind: 'server' })
            }}
          >
            <IconPlay size={14} /> Играть
          </button>
          {s.discord && (
            <button className="btn ghost sm" onClick={() => void openExternal(s.discord)}>
              <IconExternal size={14} /> Discord
            </button>
          )}
          <span className="muted small srv-addr">{s.address}</span>
          <ReportServer s={s} />
        </div>
      </div>
    </div>
  )
}

/** «Главная» → «Серверы» (ROADMAP 16): партнёрские серверы, вход в один клик */
export function PartnerServers() {
  const [data, setData] = useState<{ servers: PartnerServerCard[]; bot: string | null } | null>(null)
  useEffect(() => {
    api
      .partnerServers()
      .then(setData)
      .catch(() => setData(null))
  }, [])
  if (!data || (!data.servers.length && !data.bot)) return null
  const add = data.bot ? `https://t.me/${data.bot}?start=server` : null
  return (
    <>
      <div className="section-head">
        <h2>Серверы</h2>
        {data.servers.length > 0 && <span className="muted">{data.servers.length}</span>}
        <span className="spacer" />
        {add && (
          <button className="btn ghost sm" onClick={() => void openExternal(add)} title="Заявка через Telegram-бота Hytpotchi — места бесплатные">
            <IconPlus size={14} /> Добавить свой сервер
          </button>
        )}
      </div>
      {data.servers.length ? (
        <div className="srv-grid">
          {data.servers.map((s) => (
            <ServerCard key={s.id} s={s} />
          ))}
        </div>
      ) : (
        <p className="muted small">Здесь появятся серверы наших партнёров. Есть свой сервер? Добавьте его — это бесплатно.</p>
      )}
    </>
  )
}
