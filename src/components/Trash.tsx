import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { TrashedInstance } from '../lib/types'
import { formatDate, formatSize, loaderName } from '../lib/format'

/** «Настройки» → «Данные»: удалённые сборки лежат здесь неделю (ROADMAP 50) */
export function Trash() {
  const toast = useStore((s) => s.toast)
  const refresh = useStore((s) => s.refreshInstances)
  const [items, setItems] = useState<TrashedInstance[]>([])
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const reload = useCallback(() => api.trashList().then(setItems, () => {}), [])
  useEffect(() => void reload(), [reload])

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true)
    try {
      await work()
      toast('success', done)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      await Promise.all([reload(), refresh()])
      setBusy(false)
      setConfirm(null)
    }
  }
  const sure = (key: string, label: string, work: () => Promise<unknown>, done: string) =>
    confirm === key ? (
      <>
        <button className="btn danger sm" disabled={busy} onClick={() => void run(work, done)}>Да, удалить навсегда</button>
        <button className="btn ghost sm" disabled={busy} onClick={() => setConfirm(null)}>Отмена</button>
      </>
    ) : (
      <button className="link-btn" disabled={busy} onClick={() => setConfirm(key)}>{label}</button>
    )

  return (
    <div className="disk-usage">
      <div className="setting-row">
        <div>
          <h3>Корзина</h3>
          <p className="muted small">
            {items.length
              ? 'Удалённые сборки вместе с мирами лежат здесь неделю, потом стираются.'
              : 'Пусто. Удалённая сборка вместе с мирами пролежит здесь неделю, и её можно будет вернуть.'}
          </p>
        </div>
        {items.length > 1 && (
          <span className="row">
            {sure('all', 'Очистить корзину', async () => { for (const i of items) await api.trashRemove(i.key) }, 'Корзина пуста')}
          </span>
        )}
      </div>
      {items.length > 0 && (
        <ul>
          {items.map((i) => (
            <li key={i.key}>
              <div className="disk-row">
                <strong>{i.name}</strong>
                <span>{formatSize(i.size)}</span>
              </div>
              <div className="disk-row muted small">
                <span>{loaderName(i.loader)} {i.gameVersion} · сотрётся {formatDate(new Date(i.expires).toISOString())}</span>
                <span className="row">
                  <button className="btn ghost sm" disabled={busy} onClick={() => void run(() => api.trashRestore(i.key), `Сборка «${i.name}» снова в списке`)}>Вернуть</button>
                  {sure(i.key, 'Удалить навсегда', () => api.trashRemove(i.key), 'Сборка удалена навсегда')}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
