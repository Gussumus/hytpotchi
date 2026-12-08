import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconPackage, IconImage, IconWallet } from './Icons'
import { BloggersPanel } from './SmmAdmin'

/**
 * Получатели процента с продаж (дизайнеры тем, 3D-модельеры): одна панель на два режима.
 * 'pay' — «Выплаты»: кому сколько должны, «Выплатить…», история. 'manage' — в своём разделе: процент (владелец).
 */
interface Payee {
  nick: string
  percent: number
  /** копейки */
  earned: number
  paid: number
  sales: number
  payouts: { sum: number; note: string; by: string; at: number }[]
}

const rub = (kop: number) => `${(kop / 100).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₽`
const NICK_RE = /^[A-Za-z0-9_]{3,16}$/

export const PAYEES = {
  designers: {
    title: 'Дизайнеры тем',
    icon: <IconImage size={16} />,
    list: 'themes/designers',
    key: 'designers',
    percent: 'themes/percent',
    payout: 'themes/payout',
    what: 'продажи темы',
  },
  makers: {
    title: '3D-модельеры',
    icon: <IconPackage size={16} />,
    list: 'makers',
    key: 'makers',
    percent: 'makers/percent',
    payout: 'makers/payout',
    what: 'продажи их предмета',
  },
} as const

export function PayeesPanel({ accountId, kind, mode, canPay = false }: { accountId: string; kind: keyof typeof PAYEES; mode: 'manage' | 'pay'; canPay?: boolean }) {
  const cfg = PAYEES[kind]
  const toast = useStore((s) => s.toast)
  const [list, setList] = useState<Payee[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [nick, setNick] = useState('')
  const [percent, setPercent] = useState('20')
  const [pay, setPay] = useState<{ nick: string; sum: string; note: string } | null>(null)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      const r = await api.adminCall<Record<string, Payee[]>>(accountId, cfg.list)
      setList(r[cfg.key] ?? [])
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [accountId, cfg])
  useEffect(() => void load(), [load])

  const run = async (op: string, body: Record<string, unknown>, done: string) => {
    setBusy(true)
    try {
      await api.adminCall(accountId, op, body)
      toast('success', done)
      await load()
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  const payMode = mode === 'pay'
  // В «Выплатах» — только те, кому что-то начислено
  const shown = (list ?? []).filter((d) => (payMode ? d.earned > 0 || d.payouts.length > 0 : true))
  const owedAll = shown.reduce((n, d) => n + Math.max(0, d.earned - d.paid), 0)

  return (
    <section className="settings-block">
      <PanelHead
        icon={cfg.icon}
        title={cfg.title}
        hint={payMode ? `Процент с каждой ${cfg.what}. Деньги переводите сами, здесь отмечаете выплату.` : `Процент с каждой ${cfg.what}. Начисления и выплаты — в разделе «Выплаты».`}
      >
        {payMode && owedAll > 0 && <span className="tag strong">к выплате {rub(owedAll)}</span>}
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!payMode && (
        <form
          className="row theme-percent"
          onSubmit={(e) => {
            e.preventDefault()
            void run(cfg.percent, { nick: nick.trim(), percent: Number(percent) }, `${nick.trim()}: ${percent}% с продаж`).then((ok) => ok && setNick(''))
          }}
        >
          <input value={nick} placeholder="Ник" maxLength={16} spellCheck={false} onChange={(e) => setNick(e.target.value.replace(/\s/g, ''))} />
          <input type="number" min={0} max={90} step={0.5} value={percent} onChange={(e) => setPercent(e.target.value)} aria-label="Процент" />
          <span>%</span>
          <button className="btn sm" disabled={busy || !NICK_RE.test(nick.trim())}>
            Задать процент
          </button>
        </form>
      )}
      {error ? (
        <Failed error={error} onRetry={() => void load()} />
      ) : list === null ? (
        <Loading />
      ) : shown.length === 0 ? (
        payMode ? (
          <Empty icon={<IconWallet size={20} />} title="Пока ничего не начислено" />
        ) : (
          <p className="muted small">Пока никому не задан процент — с продаж ничего не начисляется.</p>
        )
      ) : (
        <div className="admin-list">
          {shown.map((d) => {
            const owed = d.earned - d.paid
            return (
              <div key={d.nick} className="admin-item">
                <div className="admin-item-main">
                  <div className="admin-item-title">
                    <strong>{d.nick}</strong> <span className="muted small">{d.percent}% с продаж</span>
                  </div>
                  <div className="muted small">
                    продаж: {d.sales}
                    {payMode && (
                      <>
                        {' '}
                        · начислено {rub(d.earned)} · выплачено {rub(d.paid)} · <strong>к выплате {rub(owed)}</strong>
                      </>
                    )}
                  </div>
                  {payMode &&
                    d.payouts.slice(0, 3).map((p) => (
                      <div key={p.at} className="muted small">
                        {new Date(p.at).toLocaleDateString('ru-RU')} — {rub(p.sum)} ({p.by}){p.note ? `: ${p.note}` : ''}
                      </div>
                    ))}
                  {payMode && pay?.nick === d.nick && (
                    <form
                      className="row mod-actions"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void run(cfg.payout, { nick: d.nick, sum: Number(pay.sum), note: pay.note }, `Выплата ${d.nick} отмечена`).then((ok) => ok && setPay(null))
                      }}
                    >
                      <input type="number" min={0.01} step={0.01} value={pay.sum} onChange={(e) => setPay({ ...pay, sum: e.target.value })} aria-label="Сумма, ₽" />
                      <input value={pay.note} maxLength={200} placeholder="Как выплачено" onChange={(e) => setPay({ ...pay, note: e.target.value })} />
                      <button type="button" className="btn ghost sm" onClick={() => setPay(null)}>
                        Отмена
                      </button>
                      <button className="btn sm" disabled={busy || !(Number(pay.sum) > 0) || Number(pay.sum) * 100 > owed + 0.5}>
                        Отметить
                      </button>
                    </form>
                  )}
                </div>
                {payMode && canPay && owed > 0 && pay?.nick !== d.nick && (
                  <button className="btn ghost sm" onClick={() => setPay({ nick: d.nick, sum: String(owed / 100), note: '' })}>
                    Выплатить…
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

/** Раздел «Выплаты»: все, кому начисляется процент с продаж — блогеры, дизайнеры тем, 3D-модельеры */
export function PayoutsTab({ accountId, owner, canPay }: { accountId: string; owner: boolean; canPay: boolean }) {
  return (
    <>
      <BloggersPanel accountId={accountId} owner={owner} mode="pay" canPay={canPay} />
      <PayeesPanel accountId={accountId} kind="designers" mode="pay" canPay={canPay} />
      <PayeesPanel accountId={accountId} kind="makers" mode="pay" canPay={canPay} />
    </>
  )
}

/** Модельеру в «3D-моделях»: сколько ему начислено и выплачено */
export function MyMakerEarnings({ accountId }: { accountId: string }) {
  const [me, setMe] = useState<Payee | null>(null)
  useEffect(() => {
    api
      .adminCall<{ maker: Payee | null }>(accountId, 'makers/me')
      .then((r) => setMe(r.maker))
      .catch(() => {})
  }, [accountId])
  if (!me || !(me.percent > 0 || me.earned > 0)) return null
  return (
    <div className="admin-tiles">
      <div className="admin-tile">
        <span className="muted small">Ваш процент</span>
        <strong>{me.percent}%</strong>
      </div>
      <div className="admin-tile">
        <span className="muted small">Продаж</span>
        <strong>{me.sales}</strong>
      </div>
      <div className="admin-tile">
        <span className="muted small">Начислено</span>
        <strong>{rub(me.earned)}</strong>
      </div>
      <div className="admin-tile">
        <span className="muted small">К выплате</span>
        <strong>{rub(me.earned - me.paid)}</strong>
      </div>
    </div>
  )
}
