import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconDownload, IconGift, IconReceipt, IconRefresh } from './Icons'
import { RefundBox, STATUS, STATUS_CLS } from './RefundBox'

/** Строка журнала «Денег» (server/skins/src/money.ts) */
interface Row {
  id: string
  at: string
  nick: string
  to?: string
  item: string
  items: string[]
  sum: number
  status: 'succeeded' | 'refunding' | 'refunded'
  invoice?: string
  refund?: { reason: string; by: string; at: string; done?: string; how?: 'lava' | 'manual'; doneBy?: string }
}
interface Period {
  paid: number
  count: number
  refunded: number
  refunds: number
  net: number
}
interface Money {
  rows: Row[]
  more: number
  total: number
  totals: { day: Period; month: Period; year: Period; filtered: { paid: number; count: number; refunded: number; pending: number } }
}

const rub = (n: number) => `${n.toLocaleString('ru-RU')} ₽`
const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const mskToday = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10)

/** Название предмета из каталога (набор — списком) */
function itemName(r: Row, names: Map<string, string>) {
  const n = (id: string) => names.get(id) ?? id
  return r.item.startsWith('bundle_') ? `Набор: ${r.items.map(n).join(', ')}` : n(r.item)
}

function PeriodCard({ title, p }: { title: string; p: Period }) {
  return (
    <div className="money-card">
      <div className="muted small">{title}</div>
      <div className="money-net">{rub(p.net)}</div>
      <div className="muted small">
        оплат {p.count} на {rub(p.paid)}
        {p.refunds > 0 && ` · возвратов ${p.refunds} на ${rub(p.refunded)}`}
      </div>
    </div>
  )
}

/** Сохранить CSV: в лаунчере — диалог «Сохранить как», в демо — обычное скачивание браузера.
 *  null — пользователь закрыл диалог */
async function saveCsv(name: string, csv: string): Promise<string | null> {
  if ('__TAURI_INTERNALS__' in window) return api.saveTextFile(name, csv)
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return name
}

/** «Админ» → «Деньги» (ROADMAP 35): все оплаты, итоги, возвраты, CSV для «Мой налог», выплаты блогерам */
export function MoneyAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [names, setNames] = useState(new Map<string, string>())
  useEffect(() => {
    api.cosmeticsCatalog().then((c) => setNames(new Map(c.items.map((x) => [x.id, x.name])))).catch(() => {})
  }, [])
  const [data, setData] = useState<Money | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState(mskToday().slice(0, 8) + '01')
  const [to, setTo] = useState(mskToday())
  const [status, setStatus] = useState<'all' | 'paid' | 'refunds'>('all')
  const [gift, setGift] = useState<'all' | 'gift' | 'self'>('all')
  const [q, setQ] = useState('')
  const [importing, setImporting] = useState(false)
  const request = useRef(0)

  const filter = () => ({ from: from || undefined, to: to || undefined, status, gift, q: q.trim() || undefined })

  async function load() {
    const ticket=++request.current
    setBusy(true)
    try {
      const next=await api.adminCall<Money>(accountId, 'money', filter())
      if(ticket!==request.current)return
      setData(next)
      setError(null)
    } catch (e) {
      if(ticket===request.current)setError((e as Error).message)
    } finally {
      if(ticket===request.current)setBusy(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- перезагрузка при смене фильтров, кроме поиска
  }, [accountId, from, to, status, gift])

  async function csv(kind: 'sales' | 'refunds') {
    try {
      const r = await api.adminCall<{ csv: string; count: number }>(accountId, 'money/csv', { ...filter(), kind })
      const saved = await saveCsv(`hytpotchi-${kind === 'sales' ? 'продажи' : 'возвраты'}-${from || 'всё'}-${to || mskToday()}.csv`, r.csv)
      if (saved) toast('success', `Сохранено: ${saved} (${r.count} строк)`)
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  /** Старые счета (до этого раздела) — из хранилища магазина, пачками */
  async function importOld() {
    setImporting(true)
    let added = 0
    try {
      let cursor: string | null | undefined
      do {
        const r = await api.adminCall<{ added: number; cursor: string | null }>(accountId, 'money/import', cursor ? { cursor } : {})
        added += r.added
        cursor = r.cursor
      } while (cursor)
      toast('success', `Готово: в журнале ${added} оплаченных счетов`)
      await load()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setImporting(false)
    }
  }

  const t = data?.totals

  return (
    <>
      <section className="settings-block">
        <PanelHead icon={<IconReceipt size={18} />} title="Деньги" hint="Все оплаченные счета. Итоги — по Москве: оплаты по дню оплаты, возвраты по дню возврата.">
          <RefreshButton busy={busy} onClick={() => void load()} />
        </PanelHead>
        {t && (
          <div className="money-cards">
            <PeriodCard title="Сегодня" p={t.day} />
            <PeriodCard title="Этот месяц" p={t.month} />
            <PeriodCard title="Этот год" p={t.year} />
          </div>
        )}
        <div className="console-jumps">
          {[1,7,30,0].map(days=>{
            const today=mskToday()
            const start=days?new Date(Date.parse(today)-(days-1)*86400000).toISOString().slice(0,10):today.slice(0,8)+'01'
            return <button key={days} aria-pressed={from===start&&to===today} onClick={()=>{setFrom(start);setTo(today)}}>
              {days===0?'Этот месяц':days===1?'Сегодня':days+' дней'}
            </button>
          })}
        </div>
        <div className="money-filters">
          <label className="field">
            <span>С</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            <span>По</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label className="field">
            <span>Ник, предмет или номер счёта</span>
            <input value={q} placeholder="Например, Steve" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void load()} onBlur={() => void load()} />
          </label>
        </div>
        <div className="chips">
          {(
            [
              ['all', 'Все'],
              ['paid', 'Оплачены'],
              ['refunds', 'Возвраты'],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={`chip ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>
              {label}
            </button>
          ))}
          <span className="money-sep" />
          {(
            [
              ['all', 'Себе и подарки'],
              ['self', 'Себе'],
              ['gift', 'Подарки'],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={`chip ${gift === k ? 'on' : ''}`} onClick={() => setGift(k)}>
              {label}
            </button>
          ))}
        </div>
        {t && (
          <div className="row money-summary">
            <span className="small">
              Выбрано: <strong>{t.filtered.count}</strong> на <strong>{rub(t.filtered.paid)}</strong>
              {t.filtered.refunded > 0 && <> · возвращено {rub(t.filtered.refunded)}</>}
              {t.filtered.pending > 0 && <> · идёт возвратов: {t.filtered.pending}</>}
            </span>
            <span className="spacer" />
            <button className="btn ghost sm" onClick={() => void csv('sales')} title="Для чеков в «Мой налог»: дата оплаты, товар, сумма">
              <IconDownload size={14} /> Продажи, CSV
            </button>
            <button className="btn ghost sm" onClick={() => void csv('refunds')} title="Возвращённые счета — чтобы аннулировать чеки">
              <IconDownload size={14} /> Возвраты, CSV
            </button>
          </div>
        )}
        {!data ? (
          error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
        ) : data.rows.length === 0 ? (
          <Empty icon={<IconReceipt size={20} />} title="Оплат нет" text={data.total === 0 ? 'Журнал пустой. Если оплаты были раньше — подтяните их кнопкой ниже.' : 'Попробуйте другие даты или фильтры.'} />
        ) : (
          <div className="admin-list">
            {data.rows.map((r) => (
              <div key={r.id} className="admin-item admin-pay">
                <div className="admin-item-main">
                  <div className="admin-item-title">
                    <strong>{rub(r.sum)}</strong> <span>{itemName(r, names)}</span>
                    {r.to && (
                      <span className="tag">
                        <IconGift size={12} /> для {r.to}
                      </span>
                    )}
                  </div>
                  <div className="muted small">
                    {r.nick} · {when(r.at)} · <span className="admin-mono">{r.id.slice(0, 8)}</span>
                  </div>
                </div>
                <span className={`admin-status ${STATUS_CLS[r.status] ?? r.status}`}>{STATUS[r.status] ?? r.status}</span>
                <RefundBox accountId={accountId} payment={{ ...r, created: r.at }} onDone={() => void load()} />
              </div>
            ))}
            {data.more > 0 && <p className="muted small">И ещё {data.more} — сузьте даты, чтобы увидеть их.</p>}
          </div>
        )}
        <div className="row money-import">
          <span className="muted small">Оплаты до появления этого раздела в журнал не попали — их можно подтянуть один раз.</span>
          <span className="spacer" />
          <button className="btn ghost sm" disabled={importing} onClick={() => void importOld()}>
            <IconRefresh size={14} /> {importing ? 'Подтягиваю…' : 'Подтянуть старые платежи'}
          </button>
        </div>
      </section>
    </>
  )
}
