import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { useStore } from '../store'
import { ORDER_PRICES, ORDER_STEPS, ORDER_TERMS, ORDER_TYPES, orderDate, orderStep, orderTypeLabel, TERMS_VERSION, type CustomOrder } from '../lib/orders'
import { ShopArt } from './ShopArt'
import { Box,History,RefreshCw } from 'lucide-react'
import '../styles-orders.css'

/** «Свой предмет»: плашка с условиями, заявка и ход текущего заказа */
export function CustomOrders({accountId,purchases}:{accountId:string;purchases:()=>void}){
  const toast = useStore((s) => s.toast)
  const [orders, setOrders] = useState<CustomOrder[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [type, setType] = useState<string>(ORDER_TYPES[0].id)
  const [desc, setDesc] = useState('')
  const [links, setLinks] = useState('')
  const [exclusive, setExclusive] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await api.referral<{ orders: CustomOrder[] }>(accountId, 'orders/mine')
      setOrders(r.orders)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [accountId])
  useEffect(() => void load(), [load])

  const act = async (action: 'orders/create' | 'orders/accept' | 'orders/cancel', body: Record<string, unknown>, done: string) => {
    setBusy(true)
    try {
      await api.referral(accountId, action, body)
      window.dispatchEvent(new Event('wallet-change'))
      toast('success', done)
    } catch (e) {
      toast('error', (e as Error).message)
    }
    await load()
    setBusy(false)
  }

  const open = orders?.find((o) => o.status !== 'done' && o.status !== 'cancelled')
  const past = orders?.filter((o) => o !== open) ?? []

  return (
    <div className="hc-orders">
      <section>
        <div className="hc-order-title"><Box size={18}/><strong>{open?'Текущая заявка':'Новая заявка'}</strong>
          <button className="btn ghost sm" disabled={busy} onClick={()=>void load()}><RefreshCw size={14}/> Обновить</button>
        </div>
      {error ? (
        <p className="muted">{error}</p>
      ) : !orders ? (
        <p className="muted">Загружаем…</p>
      ) : open ? (
        <OpenOrder
          order={open}
          busy={busy}
          onAccept={() => void act('orders/accept', { id: open.id, price: open.price, coins:true }, 'Заказ оплачен')}
          onCancel={() => void act('orders/cancel', { id: open.id }, 'Заказ отменён')}
          onRefresh={() => void load()}
        />
      ) : (
        <form
          className="order-form"
          onSubmit={(e) => {
            e.preventDefault()
            void act(
              'orders/create',
              { terms: TERMS_VERSION, type, desc: desc.trim(), links: links.split(/\s+/).filter(Boolean), exclusive },
              'Заявка отправлена',
            )
          }}
        >

          <div className="hc-types" aria-label="Что заказываете" role="group">
            {ORDER_TYPES.map(t=><button type="button" key={t.id} aria-pressed={type===t.id} onClick={()=>setType(t.id)}>
              <ShopArt kind={t.id}/>{t.id==='float'?'Над головой':t.label}
            </button>)}
          </div>
          <label className="field">
            <span>Описание <small>{desc.length} / 1500</small></span>
            <textarea rows={4} maxLength={1500} value={desc} placeholder="Как должно выглядеть, какие цвета, что важно" onChange={(e) => setDesc(e.target.value)} />
          </label>
          <label className="field">
            <span>Ссылки на картинки (до 5, каждая с новой строки)</span>
            <textarea rows={2} value={links} spellCheck={false} placeholder="https://…" onChange={(e) => setLinks(e.target.value)} />
          </label>
          <label className="order-check">
            <input type="checkbox" checked={exclusive} onChange={(e) => setExclusive(e.target.checked)} />
            Эксклюзив: только у меня
          </label>
          <span className="muted small">Отправляя заявку, вы принимаете условия заказа.</span>
          <button className="btn primary" type="submit" disabled={busy || desc.trim().length < 10}>
            {busy ? 'Отправляем…' : 'Отправить заявку'}
          </button>
        </form>
      )}
      </section>
      <aside>
        <div className="hc-order-title"><History size={18}/><strong>История заявок · {past.length}</strong>
          <button className="btn ghost sm" onClick={purchases}>Мои покупки</button>
        </div>
        <div className="order-past">
          {orders&&!past.length&&<small>Здесь появятся выполненные и отменённые заказы.</small>}
          {past.map((o) => (
            <div key={o.id} className="muted small">
              <strong>{o.desc}</strong><br/>{orderDate(o.created)} · {orderTypeLabel(o.type)} · {o.status === 'done' ? 'выдан' : 'отменён'}
              {o.refund ? (o.refunded ? ` · вернули ${o.refund} HC` : ` · вернём ${o.refund} HC`) : ''}
            </div>
          ))}
        </div>
        <h3>Стоимость <small>HytCoin</small></h3>
        <table className="order-prices">
          <thead><tr><th>Предмет</th><th>Обычный</th><th>Эксклюзив</th></tr></thead>
          <tbody>{ORDER_PRICES.map(p=><tr key={p.id} className={p.id===type?'hc-chosen':''}><td>{p.label}</td><td className={!exclusive?'hc-cost':''}>{p.price}</td><td className={exclusive?'hc-cost':''}>{p.exclusive}</td></tr>)}</tbody>
        </table>
        <div className="order-terms" role="note"><strong>Условия заказа</strong>
          <ul>{ORDER_TERMS.map(t=><li key={t}>{t}</li>)}</ul>
        </div>
      </aside>
    </div>
  )
}

function OpenOrder({
  order,
  busy,
  onAccept,
  onCancel,
  onRefresh,
}: {
  order: CustomOrder
  busy: boolean
  onAccept: () => void
  onCancel: () => void
  onRefresh: () => void
}) {
  const [asking, setAsking] = useState(false)
  const step = order.status === 'cancelled' ? 0 : orderStep[order.status]
  return (
    <div className="order-open">
      <ol className="order-steps">
        {ORDER_STEPS.map((name, i) => (
          <li key={name} className={i < step ? 'passed' : i === step ? 'now' : ''} aria-current={i === step ? 'step' : undefined}>
            {name}
          </li>
        ))}
      </ol>
      <p>
        <strong>
          {orderTypeLabel(order.type)}
          {order.exclusive ? ' · эксклюзив' : ''}
          {order.price ? ` · ${order.price} HC` : ''}
        </strong>
      </p>
      <p className="muted small order-desc">{order.desc}</p>
      {order.status === 'new' && <p>Ждите цену и срок: мы посмотрим заявку.</p>}
      {order.status === 'priced' && <p>Цена: {order.price} HC, срок — 14 дней с оплаты.</p>}
      {order.status === 'agreed' && <p>Можно оплатить из кошелька.</p>}
      {order.status === 'work' && order.deadline && <p>Модельер работает. Срок — до {orderDate(order.deadline)}.</p>}
      {order.status === 'review' && <p>Черновик готов. Картинку пришлём в поддержку — там же напишите, если нужна правка.</p>}
      {(order.status === 'work' || order.status === 'review') && order.price > order.paid && (
        <p>Нужна доплата за правку: {order.price - order.paid} HC.</p>
      )}
      {order.note && <p className="order-note">{order.note}</p>}
      <div className="row">
        {(['priced','agreed','work','review'].includes(order.status)&&order.price>order.paid) && (
          <button className="btn primary" disabled={busy} onClick={onAccept}>
            Списать {order.price-order.paid} HC
          </button>
        )}
        {order.mayCancel &&
          (asking ? (
            <>
              <span className="small">Отменить заказ?</span>
              <button className="btn danger sm" disabled={busy} onClick={onCancel}>
                Да, отменить
              </button>
              <button className="btn ghost sm" onClick={() => setAsking(false)}>
                Нет
              </button>
            </>
          ) : (
            <button className="btn ghost sm" disabled={busy} onClick={() => setAsking(true)}>
              Отменить
            </button>
          ))}
        <span className="spacer" />
        <button className="btn ghost sm" disabled={busy} onClick={onRefresh}>
          Обновить
        </button>
      </div>
    </div>
  )
}
