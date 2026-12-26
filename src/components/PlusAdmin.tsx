import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconStar } from './Icons'

/** Админка → «Plus» (ROADMAP 26): подписчики, доход, цена и скидка, эксклюзивы месяцев, голосование, плащ */

interface PlusSub {
  nick: string
  until: number
  paidUntil: number
  active: boolean
  trialOnly: boolean
  months: number
  periods: number
}
interface PlusMonth {
  month: string
  item: string | null
  winner: string | null
  vote: { options: string[]; counts: Record<string, number> } | null
}
interface PlusAdminData {
  subs: PlusSub[]
  stats: { active: number; renewed: number; lapsed: number; total: number }
  config: { price: number; discount: number; cape: string | null; animatedCape?: string | null }
  months: PlusMonth[]
  /** копейки */
  income: { month: number; year: number; count: number }
}

const rub = (kop: number) => `${(kop / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽`
const dateRu = (t: number) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })
const monthRu = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  const t = new Date(y, mo - 1, 1).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(' г.', '')
  return t[0].toUpperCase() + t.slice(1)
}

export function PlusAdmin({ accountId, canEdit }: { accountId: string; canEdit: boolean }) {
  const toast = useStore((s) => s.toast)
  const [data, setData] = useState<PlusAdminData | null>(null)
  const [catalog, setCatalog] = useState<CosmeticDef[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [price, setPrice] = useState('')
  const [discount, setDiscount] = useState('')
  const [grantNick, setGrantNick] = useState('')
  const [grantDays, setGrantDays] = useState('30')
  const [filter, setFilter] = useState('')

  const [change, setChange] = useState<{ sub: PlusSub; days: string; revoke: boolean } | null>(null)
  const load = useCallback(() => {
    setBusy(true)
    setChange(null)
    setError(null)
    api
      .adminCall<PlusAdminData>(accountId, 'plus')
      .then((d) => {
        setData(d)
        setPrice(String(d.config.price))
        setDiscount(String(d.config.discount))
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(false))
  }, [accountId])
  useEffect(load, [load])
  useEffect(() => {
    api
      .cosmeticsCatalog()
      .then((c) => setCatalog(c.items.filter((i) => !i.retired)))
      .catch(() => {})
  }, [])

  async function op(action: string, body: Record<string, unknown>, ok: string) {
    setBusy(true)
    try {
      const r = await api.adminCall<PlusAdminData | { nick: string }>(accountId, action, body)
      if ('subs' in r) setData((prev) => (prev ? { ...prev, ...r } : prev))
      else load()
      toast('success', ok)
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  function uploadCape(file: File, action: 'plus/cape' | 'plus/animated-cape' = 'plus/cape') {
    const reader = new FileReader()
    reader.onload = () => {
      const data = String(reader.result).split(',')[1] ?? ''
      void op(action, { data }, action === 'plus/cape' ? 'Плащ Plus загружен' : 'Анимированный плащ загружен')
    }
    reader.readAsDataURL(file)
  }

  if (error) return <Failed error={error} onRetry={load} />
  if (!data) return <Loading />

  const nameOf = (id: string | null) => (id ? (catalog.find((c) => c.id === id)?.name ?? id) : '—')
  const subs = data.subs.filter((s) => s.nick.toLowerCase().includes(filter.trim().toLowerCase()))

  return (
    <div className="admin-panel plus-admin">
      <PanelHead icon={<IconStar size={18} />} title="Hytpotchi Plus" hint="Подписка на 30 дней без автосписаний. Платежи — в «Деньгах» как plus_30d.">
        <RefreshButton busy={busy} onClick={load} />
      </PanelHead>

      <div className="admin-tiles">
        <div className="admin-tile">
          <span className="muted small">активных</span>
          <strong>{data.stats.active}</strong>
        </div>
        <div className="admin-tile">
          <span className="muted small">продлили</span>
          <strong>{data.stats.renewed}</strong>
        </div>
        <div className="admin-tile">
          <span className="muted small">ушли</span>
          <strong>{data.stats.lapsed}</strong>
        </div>
        <div className="admin-tile">
          <span className="muted small">за месяц · {data.income.count} оплат</span>
          <strong>{rub(data.income.month)}</strong>
        </div>
        <div className="admin-tile">
          <span className="muted small">за год</span>
          <strong>{rub(data.income.year)}</strong>
        </div>
      </div>

      {canEdit && (
        <section className="settings-block">
          <h3>Выдать Plus</h3>
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault()
              void op('plus/grant', { nick: grantNick.trim(), days: Number(grantDays) }, `Выдано: ${grantNick} — ${grantDays} дн.`).then((ok) => ok && setGrantNick(''))
            }}
          >
            <label className="field">
              <span>Ник</span>
              <input value={grantNick} maxLength={16} spellCheck={false} onChange={(e) => setGrantNick(e.target.value.replace(/\s/g, ''))} />
            </label>
            <label className="field">
              <span>Дней</span>
              <input type="number" min={1} max={365} value={grantDays} onChange={(e) => setGrantDays(e.target.value)} />
            </label>
            <button className="btn primary sm" type="submit" disabled={busy || !/^[A-Za-z0-9_]{3,16}$/.test(grantNick)}>
              Выдать
            </button>
          </form>
        </section>
      )}

      <section className="settings-block">
        <div className="row">
          <h3>Подписчики · {data.stats.total}</h3>
          <span className="spacer" />
          <input className="admin-search" value={filter} placeholder="Найти ник" onChange={(e) => setFilter(e.target.value)} />
        </div>
        {change && <form className="plus-change" onSubmit={async e => {
          e.preventDefault()
          const { sub, days, revoke } = change
          if (await op('plus/adjust', { nick: sub.nick, expected: sub.until, days: revoke ? 0 : Number(days) },
            revoke ? 'Plus отозван у ' + sub.nick : 'Срок изменён для ' + sub.nick)) setChange(null)
        }}>
          <strong>{change.revoke ? 'Отозвать Plus у ' : 'Изменить срок Plus для '}{change.sub.nick}?</strong>
          <span>Сейчас до {dateRu(change.sub.until)} · {change.sub.trialOnly ? 'Пробный период' : 'Подписка'}</span>
          {change.revoke ? <span>Доступ закончится сразу. Возврата денег не будет. Полученные предметы останутся.</span> :
            <div className="row wrap">
              <label>Оставить дней с сегодняшнего дня <input required type="number" min={1} max={365} value={change.days} onChange={e=>setChange({...change,days:e.target.value})}/></label>
              {[1,7,30,90].map(n=><button key={n} type="button" className="btn ghost sm" onClick={()=>setChange({...change,days:String(n)})}>{n} дн.</button>)}
              {Number(change.days)>0 && Number(change.days)<=365 && <strong>До {dateRu(Date.now()+Number(change.days)*86400000)}</strong>}
            </div>}
          <div className="row">
            <button type="submit" className={change.revoke?'btn sm danger':'btn sm primary'} disabled={busy}>{change.revoke?'Подтвердить отзыв':'Сохранить срок'}</button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={()=>setChange(null)}>Отмена</button>
          </div>
        </form>}
        {subs.length === 0 ? (
          <Empty icon={<IconStar size={22} />} title={filter ? "Ник не найден" : "Подписчиков пока нет"} />
        ) : (
          <ul className="purchases">
            {subs.map((s) => (
              <li key={s.nick}>
                <div className="purchase-main">
                  <strong className={s.active ? 'plus-nick' : ''}>{s.nick}</strong>
                  <span className="muted small">
                    {s.active ? `до ${dateRu(s.until)}` : `закончилась ${dateRu(s.until)}`} · оплачено периодов: {s.periods} · месяцев: {s.months}
                  </span>
                </div>
                <span className={`purchase-status ${s.active ? (s.trialOnly ? 'wait' : 'ok') : 'off'}`}>{s.active ? (s.trialOnly ? 'Пробник' : 'Активна') : 'Нет'}</span>
                {canEdit && s.active && <div className="row">
                  {[false,true].map(revoke=><button key={String(revoke)} disabled={busy} className="btn ghost sm" onClick={()=>{
                    setChange({sub:s,days:String(Math.ceil((s.until-Date.now())/86400000)),revoke})
                    requestAnimationFrame(()=>document.querySelector('.plus-change')?.scrollIntoView({block:'nearest'}))
                  }}>{revoke?'Отозвать':'Изменить срок'}</button>)}
                </div>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canEdit && (
        <section className="settings-block">
          <h3>Цена и скидка</h3>
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault()
              void op('plus/config', { price: Number(price), discount: Number(discount) }, 'Сохранено')
            }}
          >
            <label className="field">
              <span>Цена за 30 дней, ₽</span>
              <input type="number" min={49} max={5000} value={price} onChange={(e) => setPrice(e.target.value)} />
            </label>
            <label className="field">
              <span>Скидка на косметику, %</span>
              <input type="number" min={0} max={50} value={discount} onChange={(e) => setDiscount(e.target.value)} />
            </label>
            <button className="btn primary sm" type="submit" disabled={busy}>
              Сохранить
            </button>
          </form>
        </section>
      )}

      <section className="settings-block">
        <h3>Эксклюзив месяца</h3>
        <p className="muted small">Предмет получают все, кто оплатил Plus в этом месяце. Не выбран — побеждает голосование подписчиков.</p>
        <div className="plus-months">
          {data.months.map((m) => (
            <div key={m.month} className="plus-month">
              <strong>{monthRu(m.month)}</strong>
              {canEdit ? (
                <select value={m.item ?? ''} disabled={busy} onChange={(e) => void op('plus/config', { month: m.month, item: e.target.value || null }, 'Предмет месяца сохранён')}>
                  <option value="">{m.winner ? `Победитель голосования: ${nameOf(m.winner)}` : 'Не выбран'}</option>
                  {catalog.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span>{m.item ? nameOf(m.item) : m.winner ? `Голосование: ${nameOf(m.winner)}` : 'Не выбран'}</span>
              )}
              <VoteEditor month={m} catalog={catalog} canEdit={canEdit && !m.item} busy={busy} nameOf={nameOf} onSave={(options) => op('plus/config', { month: m.month, options }, 'Голосование сохранено')} />
            </div>
          ))}
        </div>
      </section>

      {canEdit && (
        <section className="settings-block">
          <h3>Плащ Plus</h3>
          <p className="muted small">PNG 64×32, 128×64, 256×128 или 512×256, до 256 КБ. Подписчики носят его, если не выбрали свой.</p>
          <div className="row wrap">
            <span className={`purchase-status ${data.config.cape ? 'ok' : 'off'}`}>{data.config.cape ? 'Загружен' : 'Нет плаща'}</span>
            <label className="btn ghost sm">
              Загрузить PNG
              <input
                type="file"
                accept="image/png"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) uploadCape(f)
                  e.target.value = ''
                }}
              />
            </label>
            {data.config.cape && (
              <button className="btn ghost sm" disabled={busy} onClick={() => void op('plus/cape', { data: null }, 'Плащ убран')}>
                Убрать
              </button>
            )}
          </div>
        </section>
      )}

      {canEdit && (
        <section className="settings-block">
          <h3>Анимированный плащ Plus</h3>
          <p className="muted small">
            PNG, где кадры — обычные плащи (64×32, 128×64, 256×128 или 512×256) друг под другом сверху вниз: от 2 до 64 кадров, высота до 8192, до 512 КБ.
            Мод показывает 8 кадров в секунду вместо плаща Plus. Без мода и на сайте виден обычный плащ Plus.
          </p>
          <div className="row wrap">
            <span className={`purchase-status ${data.config.animatedCape ? 'ok' : 'off'}`}>{data.config.animatedCape ? 'Загружен' : 'Нет'}</span>
            <label className="btn ghost sm">
              Загрузить PNG
              <input
                type="file"
                accept="image/png"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) uploadCape(f, 'plus/animated-cape')
                  e.target.value = ''
                }}
              />
            </label>
            {data.config.animatedCape && (
              <button className="btn ghost sm" disabled={busy} onClick={() => void op('plus/animated-cape', { data: null }, 'Анимированный плащ убран')}>
                Убрать
              </button>
            )}
          </div>
        </section>
      )}


    </div>
  )
}

function VoteEditor({
  month,
  catalog,
  canEdit,
  busy,
  nameOf,
  onSave,
}: {
  month: PlusMonth
  catalog: CosmeticDef[]
  canEdit: boolean
  busy: boolean
  nameOf: (id: string | null) => string
  onSave: (options: string[]) => Promise<boolean>
}) {
  const [opts, setOpts] = useState<string[]>(month.vote?.options ?? [])
  useEffect(() => setOpts(month.vote?.options ?? []), [month.vote])
  if (!canEdit) {
    return month.vote ? (
      <span className="muted small">Голосование: {month.vote.options.map((o) => `${nameOf(o)} — ${month.vote?.counts[o] ?? 0}`).join(', ')}</span>
    ) : null
  }
  const toggle = (id: string) => setOpts((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 3 ? p : [...p, id]))
  return (
    <details className="plus-vote">
      <summary className="muted small">
        Голосование: {month.vote ? month.vote.options.map((o) => `${nameOf(o)} — ${month.vote?.counts[o] ?? 0}`).join(', ') : 'нет'}
      </summary>
      <div className="seg-row">
        {catalog.map((c) => (
          <button key={c.id} type="button" className={`chip ${opts.includes(c.id) ? 'on' : ''}`} onClick={() => toggle(c.id)}>
            {c.name}
          </button>
        ))}
      </div>
      <div className="row">
        <button className="btn primary sm" disabled={busy || opts.length === 1} onClick={() => void onSave(opts)}>
          {opts.length ? `Сохранить варианты (${opts.length})` : 'Убрать голосование'}
        </button>
        <span className="muted small">2–3 предмета</span>
      </div>
    </details>
  )
}
