import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { useStore } from '../store'
import { ORDER_PRICES, ORDER_STEPS, ORDER_TERMS, ORDER_TYPES, orderDate, orderStep, orderTypeLabel, TERMS_VERSION, type CustomOrder } from '../lib/orders'
import { Modal } from './Modal'
import '../styles-orders.css'

/** «Свой предмет»: плашка с условиями, заявка и ход текущего заказа */
export function CustomOrderModal({ accountId, onClose }: { accountId: string; onClose: () => void }) {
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
    <Modal title="Свой предмет" subtitle="Личный заказ 3D-косметики" onClose={onClose}>
      {error ? (
        <p className="muted">{error}</p>
      ) : !orders ? (
        <p className="muted">Загружаем…</p>
      ) : open ? (
        <OpenOrder
          order={open}
          busy={busy}
          onAccept={() => void act('orders/accept', { id: open.id, price: open.price }, 'Цена подтверждена')}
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
          <div className="order-terms" role="note">
            <strong>Соглашение о заказе</strong>
            <ul>
              {ORDER_TERMS.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <p>Отправляя заявку, вы соглашаетесь с этими условиями.</p>
          </div>
          <table className="order-prices">
            <thead>
              <tr>
                <th>Что</th>
                <th>Обычный</th>
                <th>Эксклюзив</th>
              </tr>
            </thead>
            <tbody>
              {ORDER_PRICES.map((p) => (
                <tr key={p.id}>
                  <td>{p.label}</td>
                  <td>{p.price} ₽</td>
                  <td>{p.exclusive} ₽</td>
                </tr>
              ))}
            </tbody>
          </table>
          <label className="field">
            <span>Что заказываете</span>
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {ORDER_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Описание</span>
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
          <span className="muted small">Отправляя заявку, вы принимаете условия выше.</span>
          <button className="btn primary" type="submit" disabled={busy || desc.trim().length < 10}>
            {busy ? 'Отправляем…' : 'Отправить заявку'}
          </button>
        </form>
      )}
      {past.length > 0 && (
        <div className="order-past">
          <strong>Прошлые заказы</strong>
          {past.map((o) => (
            <div key={o.id} className="muted small">
              {orderDate(o.created)} · {orderTypeLabel(o.type)} · {o.status === 'done' ? 'выдан' : 'отменён'}
              {o.refund ? (o.refunded ? ` · вернули ${o.refund} ₽` : ` · вернём ${o.refund} ₽`) : ''}
            </div>
          ))}
        </div>
      )}
    </Modal>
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
          {order.price ? ` · ${order.price} ₽` : ''}
        </strong>
      </p>
      <p className="muted small order-desc">{order.desc}</p>
      {order.status === 'new' && <p>Ждите цену и срок: мы посмотрим заявку.</p>}
      {order.status === 'priced' && <p>Цена: {order.price} ₽, срок — 14 дней с оплаты.</p>}
      {order.status === 'agreed' && <p>Напишите в поддержку («Написать админу») — администратор скажет, как оплатить {order.price} ₽.</p>}
      {order.status === 'work' && order.deadline && <p>Модельер работает. Срок — до {orderDate(order.deadline)}.</p>}
      {order.status === 'review' && <p>Черновик готов. Картинку пришлём в поддержку — там же напишите, если нужна правка.</p>}
      {(order.status === 'work' || order.status === 'review') && order.price > order.paid && (
        <p>Нужна доплата за правку: {order.price - order.paid} ₽ — через администратора.</p>
      )}
      {order.note && <p className="order-note">{order.note}</p>}
      <div className="row">
        {order.status === 'priced' && (
          <button className="btn primary" disabled={busy} onClick={onAccept}>
            Согласен, {order.price} ₽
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
