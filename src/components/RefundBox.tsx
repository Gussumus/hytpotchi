import { useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { ConfirmButton } from './AdminUi'
import { IconCheck } from './Icons'

const rub = (n: number) => `${n.toLocaleString('ru-RU')} ₽`
const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export interface AdminPayment {
  coins?:boolean
  id: string
  item: string
  sum: number
  status: string
  created: string
  /** Возврат денег (ROADMAP 5) */
  refund?: { reason: string; by: string; at: string; done?: string; how?: 'lava' | 'manual'; doneBy?: string }
}

export const STATUS: Record<string, string> = {
  pending: 'ждёт оплаты',
  succeeded: 'оплачен',
  canceled: 'отменён',
  refunding: 'идёт возврат',
  refunded: 'деньги возвращены',
}
/** Цвет метки статуса: у возвратов своих классов нет */
export const STATUS_CLS: Record<string, string> = { refunding: 'pending', refunded: 'canceled' }

/**
 * Возврат денег за счёт (ROADMAP 5). В API LAVA возврата нет: админ начинает возврат здесь,
 * возвращает деньги в кабинете LAVA, и когда LAVA покажет статус refund, сервер сам заберёт предмет.
 */
export function RefundBox({ accountId, payment: p, onDone }: { accountId: string; payment: AdminPayment; onDone: () => void }) {
  const toast = useStore((s) => s.toast)
  const [show, setShow] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  async function run(op: 'payment/refund' | 'payment/refund/done' | 'payment/refund/cancel') {
    setBusy(true)
    try {
      await api.adminCall(accountId, op, op === 'payment/refund' ? { id: p.id, reason: reason.trim() } : { id: p.id })
      toast(
        'success',
        op === 'payment/refund'
          ? p.coins?'Монеты вернутся автоматически':'Возврат начат — верните деньги в кабинете LAVA'
          : op === 'payment/refund/done'
            ? 'Возврат подтверждён, предмет забран'
            : 'Возврат отменён',
      )
      setShow(false)
      setReason('')
      onDone()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (p.status === 'refunded' && p.refund)
    return (
      <div className="muted small admin-refund">
        Причина: {p.refund.reason} · начал {p.refund.by}
        {p.refund.done && ` · ${p.refund.how === 'lava' ? 'LAVA подтвердила' : `подтвердил ${p.refund.doneBy ?? 'админ'}`} ${date(Date.parse(p.refund.done))}`}
      </div>
    )
  if(p.coins&&p.status==='refunding')return <small>Автоматический возврат {p.sum} HC · операций в LAVA не требуется</small>
  if (p.status === 'refunding' && p.refund)
    return (
      <div className="admin-ban-box admin-refund">
        <div className="small">
          Верните <strong>{rub(p.sum)}</strong> в кабинете LAVA (счёт <span className="admin-mono">{p.id}</span>). Когда LAVA подтвердит
          возврат, предмет заберётся сам. Пока подтверждения нет — он остаётся у игрока.
        </div>
        <div className="muted small">
          Причина: {p.refund.reason} · {p.refund.by} · {date(Date.parse(p.refund.at))}
        </div>
        <div className="row">
          <button className="btn ghost sm" disabled={busy} onClick={() => void run('payment/refund/cancel')}>
            Отменить возврат
          </button>
          <span className="spacer" />
          <ConfirmButton question="Деньги точно вернули в LAVA? Предмет заберётся сразу." yes="Да, вернул" disabled={busy} onConfirm={() => void run('payment/refund/done')}>
            <IconCheck size={14} /> Деньги вернул
          </ConfirmButton>
        </div>
      </div>
    )
  if (p.status !== 'succeeded') return null
  if (!show)
    return (
      <div className="admin-item-actions">
        <button className="btn ghost sm" onClick={() => setShow(true)}>
          Вернуть деньги…
        </button>
      </div>
    )
  return (
    <div className="admin-ban-box admin-refund">
      <label className="field">
        <span>Причина возврата — останется в счёте и в журнале</span>
        <input value={reason} maxLength={300} placeholder="Например: купил не тот предмет" onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="muted small">{p.coins?'Монеты вернутся на баланс автоматически.':p.item==='coins'?'Верните платёж в LAVA. После подтверждения монеты спишутся с баланса.':'Деньги вы вернёте в кабинете LAVA. Предмет у игрока заберётся, когда возврат подтвердится.'}</div>
      <div className="row">
        <button className="btn ghost sm" disabled={busy} onClick={() => setShow(false)}>
          Отмена
        </button>
        <span className="spacer" />
        <ConfirmButton question={`Начать возврат ${p.coins?p.sum+' HC':rub(p.sum)}?`} yes="Начать возврат" disabled={busy || reason.trim().length < 3} onConfirm={() => void run('payment/refund')}>
          Начать возврат
        </ConfirmButton>
      </div>
    </div>
  )
}
