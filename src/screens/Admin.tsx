import { useCallback, useEffect, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { CosmeticsAdmin } from '../components/CosmeticsAdmin'
import { Thread, type SupportThread } from '../components/Support'

type Tab = 'support' | 'stats' | 'sales' | 'players' | 'crashes' | 'admins' | 'announce'

const TABS: { id: Tab; label: string }[] = [
  { id: 'support', label: 'Поддержка' },
  { id: 'stats', label: 'Статистика' },
  { id: 'sales', label: 'Скидки' },
  { id: 'players', label: 'Игроки' },
  { id: 'crashes', label: 'Вылеты' },
  { id: 'admins', label: 'Админы' },
  { id: 'announce', label: 'Объявление' },
]

/** Вкладка «Админ»: видна владельцам (ADMIN_NICKS) и админам, которых они добавили */
export function Admin() {
  const account = useStore(activeAccount)
  const admin = useStore((s) => s.admin)
  const [tab, setTab] = useState<Tab>('support')

  if (!account || !admin) {
    return (
      <div className="screen narrow">
        <div className="page-head">
          <h1>Админ</h1>
        </div>
        <p className="muted">Нет доступа. Войдите аккаунтом Hytpotchi, который владелец сделал админом.</p>
      </div>
    )
  }

  return (
    <div className="screen narrow admin-screen">
      <div className="page-head">
        <div>
          <h1>Админ</h1>
          <p className="muted">
            {account.username} · {admin.owner ? 'владелец' : 'админ'}
          </p>
        </div>
      </div>
      <div className="chips" role="tablist" aria-label="Разделы админки">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`chip ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === 'support' && admin.unread > 0 && <span className="nav-badge">{admin.unread}</span>}
          </button>
        ))}
      </div>
      {tab === 'support' && <SupportPanel accountId={account.id} />}
      {tab === 'stats' && <StatsPanel accountId={account.id} />}
      {tab === 'sales' && <SalesPanel accountId={account.id} />}
      {tab === 'players' && <PlayersPanel accountId={account.id} />}
      {tab === 'crashes' && <CrashesPanel accountId={account.id} />}
      {tab === 'admins' && <AdminsPanel accountId={account.id} owner={admin.owner} />}
      {tab === 'announce' && <AnnouncePanel accountId={account.id} />}
    </div>
  )
}

// ---------- Общее ----------

function useAdmin<T>(accountId: string, action: string, body: Record<string, unknown> = {}) {
  const toast = useStore((s) => s.toast)
  const [data, setData] = useState<T | null>(null)
  const [busy, setBusy] = useState(false)
  const key = JSON.stringify(body)
  const load = useCallback(async () => {
    setBusy(true)
    try {
      setData(await api.adminCall<T>(accountId, action, JSON.parse(key)))
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [accountId, action, key, toast])
  useEffect(() => void load(), [load])
  return { data, setData, busy, load }
}

const rub = (n: number) => `${n.toLocaleString('ru-RU')} ₽`
const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function useCatalog() {
  const [catalog, setCatalog] = useState<CosmeticDef[]>([])
  useEffect(() => {
    api.cosmeticsCatalog().then((c) => setCatalog(c.items)).catch(() => {})
  }, [])
  return catalog
}

// ---------- Поддержка ----------

type ThreadRow = Omit<SupportThread, 'messages'> & { last: string }

function SupportPanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const checkAdmin = useStore((s) => s.checkAdmin)
  const { data, load } = useAdmin<{ threads: ThreadRow[] }>(accountId, 'support')
  const [openId, setOpenId] = useState<string | null>(null)
  const [thread, setThread] = useState<SupportThread | null>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [crash, setCrash] = useState<{ id: string; cause: string; log: string } | null>(null)

  // Новые сообщения подтягиваем сами
  useEffect(() => {
    const t = setInterval(() => void load(), 30_000)
    return () => clearInterval(t)
  }, [load])

  async function openThread(userId: string) {
    setOpenId(userId)
    setCrash(null)
    try {
      setThread((await api.adminCall<{ thread: SupportThread }>(accountId, 'support/thread', { userId })).thread)
      void load()
      void checkAdmin()
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  async function send() {
    if (!openId || !reply.trim()) return
    setBusy(true)
    try {
      setThread((await api.adminCall<{ thread: SupportThread }>(accountId, 'support/reply', { userId: openId, text: reply.trim() })).thread)
      setReply('')
      void load()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function showCrash(id: string) {
    try {
      const r = await api.adminCall<{ crash: { id: string; cause: string; log: string } }>(accountId, 'crashes', { id })
      setCrash(r.crash)
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <section className="settings-block">
      <div className="row">
        <h3>Сообщения игроков</h3>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => void load()}>
          Обновить
        </button>
      </div>
      <p className="muted small">Игроки пишут кнопкой «Написать админу» в лаунчере. Начать переписку может только игрок — админ отвечает.</p>
      {data?.threads.length === 0 && <p className="muted">Сообщений пока нет.</p>}
      {data && data.threads.length > 0 && (
        <div className="admin-inbox">
          <div className="admin-inbox-list">
            {data.threads.map((t) => (
              <button key={t.userId} className={`${openId === t.userId ? 'on' : ''} ${t.unreadAdmin ? 'unread' : ''}`} onClick={() => void openThread(t.userId)}>
                <strong>{t.nick}</strong>
                <span className="muted small">{t.last}</span>
                <span className="muted small">{date(t.updated)}</span>
              </button>
            ))}
          </div>
          <div className="admin-inbox-thread">
            {thread && openId ? (
              <>
                <Thread messages={thread.messages} mineFrom="admin" onCrash={(id) => void showCrash(id)} />
                {crash && (
                  <div>
                    <div className="row">
                      <strong>{crash.cause}</strong>
                      <span className="spacer" />
                      <button className="btn ghost sm" onClick={() => setCrash(null)}>
                        Скрыть
                      </button>
                    </div>
                    <pre className="admin-log">{crash.log || '(лог пуст)'}</pre>
                  </div>
                )}
                <textarea className="admin-textarea" rows={3} maxLength={2000} placeholder={`Ответ для ${thread.nick}`} value={reply} onChange={(e) => setReply(e.target.value)} />
                <div className="row">
                  <span className="spacer" />
                  <button className="btn primary sm" disabled={busy || !reply.trim()} onClick={() => void send()}>
                    Ответить
                  </button>
                </div>
              </>
            ) : (
              <p className="muted">Выберите переписку слева.</p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

// ---------- Статистика ----------

interface Period {
  sales: { count: number; sum: number; top: { name: string; n: number }[] }
  crashes: { count: number; top: { name: string; n: number }[] }
  joins: Record<'direct' | 'punch' | 'relay' | 'cloudflare' | 'failed', number>
  registrations: number
}
interface Stats {
  players: { total: number | null; week: number | null; day: number | null; online: number }
  day: Period
  week: Period
  month: Period
  chart: { day: string; sales: number; crashes: number; registrations: number }[]
}

const JOIN_NAMES: Record<keyof Period['joins'], string> = {
  direct: 'Напрямую (порт)',
  punch: 'Напрямую (без настроек)',
  relay: 'Релей в России',
  cloudflare: 'Cloudflare',
  failed: 'Не удалось',
}

function StatsPanel({ accountId }: { accountId: string }) {
  const { data, busy, load } = useAdmin<Stats>(accountId, 'stats')
  const catalog = useCatalog()
  const [period, setPeriod] = useState<'day' | 'week' | 'month'>('week')
  if (!data) return <p className="muted">{busy ? 'Загружаем…' : 'Нет данных'}</p>
  const p = data[period]
  const itemName = (id: string) => catalog.find((c) => c.id === id)?.name ?? id
  const joinsTotal = Object.values(p.joins).reduce((a, b) => a + b, 0)
  const maxSales = Math.max(1, ...data.chart.map((d) => d.sales))
  const n = (v: number | null) => (v === null ? '—' : v.toLocaleString('ru-RU'))

  return (
    <>
      <div className="row admin-toolbar">
        <div className="chips">
          {(['day', 'week', 'month'] as const).map((k) => (
            <button key={k} className={`chip ${period === k ? 'on' : ''}`} onClick={() => setPeriod(k)}>
              {k === 'day' ? 'Сегодня' : k === 'week' ? '7 дней' : '30 дней'}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button className="btn ghost sm" disabled={busy} onClick={() => void load()}>
          Обновить
        </button>
      </div>

      <section className="settings-block">
        <h3>Игроки</h3>
        <div className="admin-tiles">
          <Tile label="Аккаунтов" value={n(data.players.total)} />
          <Tile label="В сети сейчас" value={n(data.players.online)} />
          <Tile label="Заходили за сутки" value={n(data.players.day)} />
          <Tile label="Новых за 7 дней" value={n(data.players.week)} />
          <Tile label={`Регистраций (${period === 'day' ? 'сегодня' : period === 'week' ? '7 дней' : '30 дней'})`} value={n(p.registrations)} />
        </div>
      </section>

      <section className="settings-block">
        <h3>Продажи</h3>
        <div className="admin-tiles">
          <Tile label="Покупок" value={n(p.sales.count)} />
          <Tile label="Выручка" value={rub(p.sales.sum)} />
          <Tile label="Средний чек" value={p.sales.count ? rub(Math.round(p.sales.sum / p.sales.count)) : '—'} />
        </div>
        <div className="admin-chart" aria-label="Выручка по дням за 30 дней">
          {data.chart.map((d) => (
            <span key={d.day} title={`${d.day}: ${rub(d.sales)}`} style={{ height: `${Math.max(2, (d.sales / maxSales) * 100)}%` }} />
          ))}
        </div>
        <p className="muted small">Выручка по дням за 30 дней (наведите на столбик). Суммы — до комиссии LAVA.</p>
        {p.sales.top.length > 0 && <TopList title="Чаще покупают" rows={p.sales.top.map((t) => ({ name: itemName(t.name), n: t.n }))} />}
      </section>

      <section className="settings-block">
        <h3>Вылеты</h3>
        <div className="admin-tiles">
          <Tile label="Отчётов" value={n(p.crashes.count)} />
        </div>
        {p.crashes.top.length > 0 && <TopList title="Частые причины" rows={p.crashes.top} />}
      </section>

      <section className="settings-block">
        <h3>Игра с друзьями</h3>
        <p className="muted small">Каким путём гости заходили в миры друзей. Чем больше «напрямую» и «релей», тем лучше пинг.</p>
        <div className="admin-bars">
          {(Object.keys(JOIN_NAMES) as (keyof Period['joins'])[]).map((k) => (
            <div key={k} className="admin-bar">
              <span>{JOIN_NAMES[k]}</span>
              <span className="admin-bar-track">
                <span className={`admin-bar-fill ${k === 'failed' ? 'bad' : ''}`} style={{ width: `${joinsTotal ? (p.joins[k] / joinsTotal) * 100 : 0}%` }} />
              </span>
              <strong>{p.joins[k]}</strong>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="admin-tile">
      <strong>{value}</strong>
      <span className="muted small">{label}</span>
    </div>
  )
}

function TopList({ title, rows }: { title: string; rows: { name: string; n: number }[] }) {
  return (
    <div className="admin-top">
      <div className="muted small">{title}</div>
      {rows.map((r) => (
        <div key={r.name} className="row">
          <span>{r.name}</span>
          <span className="spacer" />
          <strong>{r.n}</strong>
        </div>
      ))}
    </div>
  )
}

// ---------- Скидки ----------

interface HolidayRow {
  id: string
  name: string
  discount: number
  items: string[]
  from: [number, number]
  to: [number, number]
  disabled: boolean
  active: boolean
}
interface CustomRow {
  id: string
  name: string
  discount: number
  items: string[]
  from: number
  to: number
  by: string
  active: boolean
}
interface SalesView {
  holidays: HolidayRow[]
  custom: CustomRow[]
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const md = ([m, d]: [number, number]) => `${d} ${MONTHS[m - 1]}`

/** datetime-local ⇄ мс (по времени компьютера) */
const toLocal = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  return d.toISOString().slice(0, 16)
}

function SalesPanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const { data, setData, busy } = useAdmin<SalesView>(accountId, 'sales')
  const catalog = useCatalog()
  const [editing, setEditing] = useState<Partial<CustomRow> | null>(null)
  const [saving, setSaving] = useState(false)
  const paid = catalog.filter((c) => (c.basePrice ?? c.price) > 0)
  const itemName = (id: string) => catalog.find((c) => c.id === id)?.name ?? id

  async function act(action: string, body: Record<string, unknown>, done?: string) {
    setSaving(true)
    try {
      setData(await api.adminCall<SalesView>(accountId, action, body))
      if (done) toast('success', done)
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setSaving(false)
    }
  }

  function startNew() {
    const now = Date.now()
    setEditing({ name: '', discount: 20, items: [], from: now, to: now + 7 * 86_400_000 })
  }

  if (!data) return <p className="muted">{busy ? 'Загружаем…' : 'Нет данных'}</p>

  return (
    <>
      <section className="settings-block">
        <div className="row">
          <h3>Свои акции</h3>
          <span className="spacer" />
          <button className="btn primary sm" onClick={startNew} disabled={!!editing}>
            Новая акция
          </button>
        </div>
        <p className="muted small">Скидка сразу появляется в лаунчере и на сайте. Предметы акции можно купить и набором — одним платежом.</p>
        {data.custom.length === 0 && !editing && <p className="muted">Своих акций нет.</p>}
        {data.custom.map((s) => (
          <div key={s.id} className="admin-sale">
            <div>
              <strong>{s.name}</strong> · −{s.discount}% {s.active && <span className="tag strong">идёт</span>}
              <div className="muted small">
                {date(s.from)} — {date(s.to)} · {s.items.map(itemName).join(', ')} · создал {s.by}
              </div>
            </div>
            <span className="spacer" />
            <button className="btn ghost sm" disabled={saving || !!editing} onClick={() => setEditing(s)}>
              Изменить
            </button>
            <button className="btn ghost sm" disabled={saving} onClick={() => void act('sales/delete', { id: s.id }, 'Акция удалена')}>
              Удалить
            </button>
          </div>
        ))}

        {editing && (
          <form
            className="admin-form"
            onSubmit={async (e) => {
              e.preventDefault()
              const ok = await act('sales/save', { sale: editing }, 'Акция сохранена')
              if (ok) setEditing(null)
            }}
          >
            <label>
              <span>Название</span>
              <input value={editing.name ?? ''} maxLength={40} placeholder="Например, «День рождения Hytpotchi»" onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </label>
            <label>
              <span>Скидка, %</span>
              <input
                type="number"
                min={1}
                max={90}
                value={editing.discount ?? 20}
                onChange={(e) => setEditing({ ...editing, discount: Number(e.target.value) })}
              />
            </label>
            <label>
              <span>Начало</span>
              <input type="datetime-local" value={toLocal(editing.from ?? Date.now())} onChange={(e) => setEditing({ ...editing, from: new Date(e.target.value).getTime() })} />
            </label>
            <label>
              <span>Конец</span>
              <input type="datetime-local" value={toLocal(editing.to ?? Date.now())} onChange={(e) => setEditing({ ...editing, to: new Date(e.target.value).getTime() })} />
            </label>
            <div className="admin-form-wide">
              <span className="muted small">Предметы ({editing.items?.length ?? 0})</span>
              <div className="shop-grid">
                {paid.map((c) => {
                  const on = editing.items?.includes(c.id) ?? false
                  return (
                    <button
                      type="button"
                      key={c.id}
                      className={`shop-card ${on ? 'on' : ''}`}
                      aria-pressed={on}
                      onClick={() =>
                        setEditing({ ...editing, items: on ? editing.items!.filter((x) => x !== c.id) : [...(editing.items ?? []), c.id] })
                      }
                    >
                      <span className="shop-card-name">{c.name}</span>
                      <span className="shop-card-price">{c.basePrice ?? c.price} ₽</span>
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="row admin-form-wide">
              <button className="btn primary sm" type="submit" disabled={saving}>
                Сохранить
              </button>
              <button className="btn ghost sm" type="button" onClick={() => setEditing(null)}>
                Отмена
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="settings-block">
        <h3>Праздники</h3>
        <p className="muted small">Включаются сами каждый год. Можно отключить, если в этом году акция не нужна.</p>
        {data.holidays.map((h) => (
          <div key={h.id} className="admin-sale">
            <div>
              <strong>{h.name}</strong> · −{h.discount}% {h.active && !h.disabled && <span className="tag strong">идёт</span>}
              <div className="muted small">
                {md(h.from)} — {md(h.to)} · {h.items.map(itemName).join(', ')}
              </div>
            </div>
            <span className="spacer" />
            <label className="switch" title={h.disabled ? 'Отключён' : 'Включён'}>
              <input
                type="checkbox"
                checked={!h.disabled}
                disabled={saving}
                onChange={(e) => void act('sales/holiday', { id: h.id, enabled: e.target.checked })}
              />
              <span />
            </label>
          </div>
        ))}
      </section>
    </>
  )
}

// ---------- Игроки ----------

interface PlayerView {
  registered: boolean
  nick?: string
  created?: number
  lastSeen?: number | null
  online?: boolean
  friends?: number
  owned: string[]
  payments: { id: string; item: string; sum: number; status: string; created: string }[]
}

const STATUS: Record<string, string> = { pending: 'ждёт оплаты', succeeded: 'оплачен', canceled: 'отменён' }

function PlayersPanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const catalog = useCatalog()
  const [query, setQuery] = useState('')
  const [player, setPlayer] = useState<PlayerView | null>(null)
  const [busy, setBusy] = useState(false)
  const itemName = (id: string) =>
    id.startsWith('bundle_') ? `Набор (${id.slice(7)})` : (catalog.find((c) => c.id === id)?.name ?? id)

  async function find(nick = query.trim()) {
    if (!nick) return
    setBusy(true)
    try {
      setPlayer(await api.adminCall<PlayerView>(accountId, 'player', { nick }))
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function recheck(id: string) {
    try {
      const r = await api.adminCall<{ status: string }>(accountId, 'payment/recheck', { id })
      toast('info', `Счёт: ${STATUS[r.status] ?? r.status}`)
      await find(player?.nick)
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <>
      <section className="settings-block">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            void find()
          }}
        >
          <input placeholder="Ник игрока" value={query} maxLength={16} onChange={(e) => setQuery(e.target.value)} aria-label="Ник игрока" />
          <button className="btn primary sm" disabled={busy || !query.trim()}>
            Найти
          </button>
        </form>
        {player && !player.registered && <p className="muted">Такого аккаунта Hytpotchi нет.</p>}
        {player?.registered && (
          <>
            <div className="admin-tiles">
              <Tile label="Ник" value={player.nick ?? ''} />
              <Tile label="Статус" value={player.online ? 'в сети' : player.lastSeen ? `был ${date(player.lastSeen)}` : 'не заходил'} />
              <Tile label="Аккаунт создан" value={player.created ? date(player.created) : '—'} />
              <Tile label="Друзей" value={String(player.friends ?? 0)} />
            </div>
            <h3>Счета</h3>
            {player.payments.length === 0 && <p className="muted small">Покупок не было.</p>}
            {player.payments.map((p) => (
              <div key={p.id} className="admin-sale">
                <div>
                  <strong>{itemName(p.item)}</strong> · {rub(p.sum)} · {STATUS[p.status] ?? p.status}
                  <div className="muted small">
                    {date(Date.parse(p.created))} · номер {p.id}
                  </div>
                </div>
                <span className="spacer" />
                {p.status === 'pending' && (
                  <button className="btn ghost sm" onClick={() => void recheck(p.id)}>
                    Проверить в LAVA
                  </button>
                )}
              </div>
            ))}
          </>
        )}
      </section>
      <section className="settings-block">
        <h3>Выдать или забрать косметику</h3>
        <CosmeticsAdmin accountId={accountId} catalog={catalog} />
      </section>
    </>
  )
}

// ---------- Вылеты ----------

interface CrashRow {
  id: string
  at: number
  nick: string | null
  launcher: string
  instance: string
  game: string
  loader: string
  os: string
  cause: string
  exitCode: number | null
  comment: string
}

function CrashesPanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const { data, busy, load } = useAdmin<{ crashes: CrashRow[] }>(accountId, 'crashes', { limit: 100 })
  const [open, setOpen] = useState<{ id: string; log: string } | null>(null)

  async function show(id: string) {
    if (open?.id === id) return setOpen(null)
    try {
      const r = await api.adminCall<{ crash: CrashRow & { log: string } }>(accountId, 'crashes', { id })
      setOpen({ id, log: r.crash.log || '(лог пуст)' })
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <section className="settings-block">
      <div className="row">
        <h3>Отчёты о вылетах</h3>
        <span className="spacer" />
        <button className="btn ghost sm" disabled={busy} onClick={() => void load()}>
          Обновить
        </button>
      </div>
      <p className="muted small">Игроки отправляют их кнопкой после вылета игры. Хранятся последние 300.</p>
      {data?.crashes.length === 0 && <p className="muted">Отчётов пока нет.</p>}
      {data?.crashes.map((c) => (
        <div key={c.id} className="admin-crash">
          <button className="admin-crash-head" onClick={() => void show(c.id)}>
            <strong>{c.cause}</strong>
            <span className="muted small">
              {date(c.at)} · {c.nick ?? 'без аккаунта'} · {c.game} {c.loader} · «{c.instance}» · лаунчер {c.launcher}
              {c.exitCode !== null && ` · код ${c.exitCode}`}
            </span>
            {c.comment && <span className="small">«{c.comment}»</span>}
          </button>
          {open?.id === c.id && (
            <>
              <div className="row">
                <span className="spacer" />
                <button
                  className="btn ghost sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(open.log)
                    toast('success', 'Лог скопирован')
                  }}
                >
                  Скопировать лог
                </button>
              </div>
              <pre className="admin-log">{open.log}</pre>
            </>
          )}
        </div>
      ))}
    </section>
  )
}

// ---------- Админы ----------

function AdminsPanel({ accountId, owner }: { accountId: string; owner: boolean }) {
  const toast = useStore((s) => s.toast)
  const { data, setData } = useAdmin<{ owners: string[]; admins: string[] }>(accountId, 'admins')
  const [nick, setNick] = useState('')

  async function change(body: Record<string, unknown>, done: string) {
    try {
      setData(await api.adminCall(accountId, 'admins', body))
      toast('success', done)
      setNick('')
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <section className="settings-block">
      <h3>Админы</h3>
      <p className="muted small">
        Админы видят эту вкладку: статистику, вылеты, скидки, игроков и объявление. Добавлять и убирать админов могут только владельцы — их
        ники заданы на сервере (секрет ADMIN_NICKS).
      </p>
      {data?.owners.map((n) => (
        <div key={n} className="admin-sale">
          <strong>{n}</strong>
          <span className="muted small">владелец</span>
        </div>
      ))}
      {data?.admins.map((n) => (
        <div key={n} className="admin-sale">
          <strong>{n}</strong>
          <span className="muted small">админ</span>
          <span className="spacer" />
          {owner && (
            <button className="btn ghost sm" onClick={() => void change({ remove: n }, `${n} больше не админ`)}>
              Убрать
            </button>
          )}
        </div>
      ))}
      {owner && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            if (nick.trim()) void change({ add: nick.trim() }, `${nick.trim()} теперь админ`)
          }}
        >
          <input placeholder="Ник игрока" value={nick} maxLength={16} onChange={(e) => setNick(e.target.value)} aria-label="Ник нового админа" />
          <button className="btn primary sm" disabled={!nick.trim()}>
            Сделать админом
          </button>
        </form>
      )}
    </section>
  )
}

// ---------- Объявление ----------

function AnnouncePanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [text, setText] = useState('')
  const [current, setCurrent] = useState<{ text: string; at: number } | null>(null)

  useEffect(() => {
    api
      .announcement()
      .then((r) => {
        setCurrent(r.announcement)
        setText(r.announcement?.text ?? '')
      })
      .catch(() => {})
  }, [])

  async function save(value: string) {
    try {
      const r = await api.adminCall<{ announcement: { text: string; at: number } | null }>(accountId, 'announce', { text: value })
      setCurrent(r.announcement)
      setText(r.announcement?.text ?? '')
      toast('success', r.announcement ? 'Объявление опубликовано' : 'Объявление убрано')
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <section className="settings-block">
      <h3>Объявление для всех игроков</h3>
      <p className="muted small">Появится на главной у всех лаунчеров в течение пары минут. Например: «Сегодня в 20:00 обновление сервера».</p>
      <textarea className="admin-textarea" maxLength={300} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <span className="muted small">{text.length}/300</span>
        <span className="spacer" />
        {current && (
          <button className="btn ghost sm" onClick={() => void save('')}>
            Убрать
          </button>
        )}
        <button className="btn primary sm" disabled={!text.trim() || text.trim() === current?.text} onClick={() => void save(text)}>
          Опубликовать
        </button>
      </div>
    </section>
  )
}
