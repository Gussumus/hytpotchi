import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { useStore } from '../store'
import { ORDER_PRICES, ORDER_STATUS, ORDER_STEPS, orderStep, orderDate, orderTypeLabel, type CustomOrder } from '../lib/orders'
import { ConfirmButton, Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconPackage } from './Icons'
import '../styles-orders.css'

interface Draft {
  id: string
  name: string
  status?: string
  author?: string
}

/** «Админ» → «Заказы»: личные заказы косметики. Деньги принимает администратор и отмечает здесь */
export function OrdersAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [orders, setOrders] = useState<CustomOrder[] | null>(null)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [query, search] = useState('')
  const [stage, filter] = useState('all')
  const visible=new Set((orders??[]).filter(o=>
    (stage==='all'||stage===o.status|| (stage==='late'&&o.status!=='done'&&o.status!=='cancelled'&&o.deadline!=null&&Date.now()>o.deadline))
    && [o.nick,o.id,o.desc].join(' ').toLowerCase().includes(query.trim().toLowerCase())))

  const load = useCallback(async () => {
    setBusy(true)
    try {
      const [o, m] = await Promise.all([
        api.adminCall<{ orders: CustomOrder[] }>(accountId, 'orders'),
        api.adminCall<{ items: Draft[] }>(accountId, 'models'),
      ])
      setOrders(o.orders)
      setDrafts(m.items.filter((x) => x.status))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [accountId])
  useEffect(() => void load(), [load])

  const act = async (action: string, body: Record<string, unknown>) => {
    setBusy(true)
    try {
      await api.adminCall(accountId, action, body)
    } catch (e) {
      toast('error', (e as Error).message)
    }
    await load()
  }

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconPackage size={18} />}
        title="Личные заказы"
        hint="Оплату принимаете вы, здесь только отмечаете. Черновик делает модельер в «3D-моделях»; при выдаче он уходит только заказчику, модельеру начисляется 20%."
      >
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!orders ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : !orders.length ? (
        <Empty icon={<IconPackage size={20} />} title="Заказов пока нет" />
      ) : (
        <div className="order-list">
          <div className="console-order-filters">
            <input type="search" aria-label="Поиск заказов" placeholder="Ник, номер, описание" value={query} onChange={e=>search(e.target.value)}/>
            <select aria-label="Статус заказа" value={stage} onChange={e=>filter(e.target.value)}>
              <option value="all">Все статусы</option>
              <option value="late">Срок истёк</option>
              {Object.entries(ORDER_STATUS).map(([id,title])=><option key={id} value={id}>{title}</option>)}
            </select>
            <span className="muted small">{visible.size} из {orders.length}</span>
            <button type="button" className="btn ghost sm" disabled={!query&&stage==='all'} onClick={()=>{search('');filter('all')}}>Сбросить</button>
          </div>
          {!visible.size&&<p className="muted">Заказов с такими параметрами нет</p>}
          {orders.map((o) => (
            <div key={o.id} hidden={!visible.has(o)}>
              <OrderCard order={o} drafts={drafts} busy={busy} act={act} />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function OrderCard({
  order: o,
  drafts,
  busy,
  act,
}: {
  order: CustomOrder
  drafts: Draft[]
  busy: boolean
  act: (action: string, body: Record<string, unknown>) => Promise<void>
}) {
  const [price, setPrice] = useState(o.price ? String(o.price) : '')
  const [note, setNote] = useState(o.note ?? '')
  const [item, setItem] = useState('')
  const update = (action: string, extra: Record<string, unknown> = {}) => void act('orders/update', { id: o.id, action, ...extra })
  const open = o.status !== 'done' && o.status !== 'cancelled'
  const owes = o.price - o.paid
  const working = o.status === 'work' || o.status === 'review'
  const step = o.status==='cancelled' ? -1 : orderStep[o.status]
  const late = open && o.deadline !== undefined && Date.now() > o.deadline

  return (
    <article className="order-card">
      {o.status!=='cancelled' && <div className="order-progress" aria-label={ORDER_STATUS[o.status]}>
        {ORDER_STEPS.map((text,i)=><span key={text} className={i<=step?'reached':''}>{text}</span>)}
      </div>}
      <p>
        <strong>{o.nick}</strong> · {orderTypeLabel(o.type)}
        {o.exclusive ? ' · эксклюзив' : ''} · <strong>{ORDER_STATUS[o.status]}</strong>
      </p>
      <p className="muted small">
        {orderDate(o.created)}
        {o.price ? ` · цена ${o.price} ₽, получено ${o.paid} ₽` : ''}
        {o.deadline && open ? ` · срок ${orderDate(o.deadline)}${late ? ' (просрочен)' : ''}` : ''}
        {o.edits ? ` · правок ${o.edits}` : ''}
        {o.item ? ` · ${o.item}` : ''}
      </p>
      <p className="order-desc">{o.desc}</p>
      {/* Ссылки от игрока — текстом, чтобы не открыть чужой сайт случайным нажатием */}
      {o.links.map((l) => (
        <p key={l} className="small order-link">
          {l}
        </p>
      ))}

      {open && (
        <div className="row">
          <input className="order-note-input" value={note} maxLength={500} placeholder="Сообщение игроку в заказе" onChange={(e) => setNote(e.target.value)} />
          <button className="btn ghost sm" disabled={busy || note === (o.note ?? '')} onClick={() => update('note', { note })}>
            Сохранить
          </button>
        </div>
      )}

      {(o.status === 'new' || o.status === 'priced' || o.status === 'agreed') && (
        <div className="row order-actions">
          {ORDER_PRICES.map((p) => {
            const v = o.exclusive ? p.exclusive : p.price
            return (
              <button key={p.id} className="chip" title={p.label} onClick={() => setPrice(String(v))}>
                {v} ₽
              </button>
            )
          })}
          <input className="order-price" inputMode="numeric" value={price} placeholder="Цена, ₽" onChange={(e) => setPrice(e.target.value.replace(/\D/g, ''))} />
          <button className="btn primary sm" disabled={busy || !Number(price) || Number(price) === o.price} onClick={() => update('price', { price: Number(price) })}>
            Назвать цену
          </button>
        </div>
      )}

      <div className="row order-actions">
        {(o.status === 'agreed' || (working && owes > 0)) && (
          <ConfirmButton question={`Пришли ${o.status === 'agreed' ? o.price : owes} ₽?`} disabled={busy} onConfirm={() => update('paid')}>
            Оплата получена
          </ConfirmButton>
        )}
        {o.status === 'work' && (
          <button className="btn ghost sm" disabled={busy} onClick={() => update('review')}>
            Черновик готов
          </button>
        )}
        {o.status === 'review' && (
          <>
            <button className="btn ghost sm" disabled={busy} onClick={() => update('revise')}>
              Правка игрока{o.edits >= 1 ? ' (+200 ₽)' : ''}
            </button>
            <button className="btn ghost sm" disabled={busy} onClick={() => update('revise', { ours: true })}>
              Переделать (наша проверка)
            </button>
          </>
        )}
        {working && owes <= 0 && (
          <>
            <select value={item} onChange={(e) => setItem(e.target.value)} aria-label="Черновик для выдачи">
              <option value="">Черновик модели…</option>
              {drafts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.author || 'без автора'})
                </option>
              ))}
            </select>
            <ConfirmButton question={`Выдать ${o.nick}?`} disabled={busy || !item} onConfirm={() => void act('orders/deliver', { id: o.id, item })}>
              Выдать
            </ConfirmButton>
          </>
        )}
        {open && (
          <ConfirmButton question={o.paid ? `Отменить и вернуть ${o.paid} ₽?` : 'Отменить заказ?'} disabled={busy} onConfirm={() => update('cancel')}>
            Отменить заказ
          </ConfirmButton>
        )}
        {o.status === 'cancelled' && !!o.refund && !o.refunded && (
          <ConfirmButton question={`Вернули ${o.refund} ₽?`} disabled={busy} onConfirm={() => update('refunded')}>
            Деньги вернул ({o.refund} ₽)
          </ConfirmButton>
        )}
      </div>
    </article>
  )
}
