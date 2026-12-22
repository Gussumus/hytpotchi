import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { ConfirmButton, PanelHead } from './AdminUi'
import { IconCheck, IconClock, IconGift, IconPlus, IconTrash } from './Icons'

interface SellWindow {
  from: number | null
  to: number | null
}
interface ItemSet {
  id: string
  name: string
  discount: number
  items: string[]
}
interface View {
  /** Старый сервер этих полей не присылает — тогда разделов нет */
  windows?: Record<string, SellWindow>
  sets?: ItemSet[]
}

const toLocal = (ms: number | null) => (ms === null ? '' : new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16))
const fromLocal = (v: string) => (v ? new Date(v).getTime() : null)
const when = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

function windowText({ from, to }: SellWindow, now = Date.now()) {
  if (from !== null && now < from) return `Появится ${when(from)}`
  if (to !== null && now >= to) return `Продажа закончилась ${when(to)}`
  return to !== null ? `Продаётся до ${when(to)}` : 'Продаётся'
}

/** «Скидки»: предметы, которые продаются только в свои даты (ROADMAP 13), и постоянные наборы (ROADMAP 12) */
export function ShopScheduleAdmin({ accountId, catalog }: { accountId: string; catalog: CosmeticDef[] }) {
  const toast = useStore((s) => s.toast)
  const [view, setView] = useState<View | null>(null)
  const [saving, setSaving] = useState(false)
  const [dates, setDates] = useState<({ id: string } & SellWindow) | null>(null)
  const [set, setSet] = useState<(Omit<ItemSet, 'id'> & { id?: string }) | null>(null)

  const call = useCallback(
    async (action: string, body: Record<string, unknown> = {}, done?: string) => {
      setSaving(true)
      try {
        setView(await api.adminCall<View>(accountId, action, body))
        if (done) toast('success', done)
        return true
      } catch (e) {
        toast('error', (e as Error).message)
        return false
      } finally {
        setSaving(false)
      }
    },
    [accountId, toast],
  )
  useEffect(() => void call('sales'), [call])

  if (!view?.windows || !view.sets) return null
  const paid = catalog.filter((c) => (c.basePrice ?? c.price) > 0).sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  const name = (id: string) => catalog.find((c) => c.id === id)?.name ?? id
  const full = (ids: string[]) => ids.reduce((sum, id) => sum + (catalog.find((c) => c.id === id)?.basePrice ?? catalog.find((c) => c.id === id)?.price ?? 0), 0)
  const badDates = !!dates && (!dates.id || (dates.from === null && dates.to === null) || (dates.from !== null && dates.to !== null && dates.to <= dates.from))
  const badSet = !!set && (!set.name.trim() || set.items.length < 2 || set.items.length > 10 || !(set.discount >= 1 && set.discount <= 90))

  return (
    <>
      <section className="settings-block">
        <PanelHead
          icon={<IconClock size={18} />}
          title="Предметы на время"
          hint="Предмет можно купить только в указанные даты. У тех, кто купил, он остаётся навсегда. Время — по вашему компьютеру."
        >
          <button className="btn primary sm" disabled={!!dates} onClick={() => setDates({ id: '', from: null, to: Date.now() + 7 * 86_400_000 })}>
            <IconPlus size={15} /> Задать даты
          </button>
        </PanelHead>
        {dates && (
          <form
            className="admin-form"
            onSubmit={async (e) => {
              e.preventDefault()
              if (!badDates && (await call('sales/window', { ...dates }, 'Даты продажи сохранены'))) setDates(null)
            }}
          >
            <label className="field admin-form-wide">
              <span>Предмет</span>
              <select value={dates.id} onChange={(e) => setDates({ ...dates, id: e.target.value })}>
                <option value="">Выберите предмет</option>
                {paid.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}, {c.basePrice ?? c.price} ₽
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Начало (пусто — уже продаётся)</span>
              <input type="datetime-local" value={toLocal(dates.from)} onChange={(e) => setDates({ ...dates, from: fromLocal(e.target.value) })} />
            </label>
            <label className="field">
              <span>Конец (пусто — без конца)</span>
              <input type="datetime-local" value={toLocal(dates.to)} onChange={(e) => setDates({ ...dates, to: fromLocal(e.target.value) })} />
            </label>
            <div className="admin-form-foot admin-form-wide">
              <span className="spacer" />
              <button className="btn ghost sm" type="button" onClick={() => setDates(null)}>
                Отмена
              </button>
              <button className="btn primary sm" type="submit" disabled={saving || badDates}>
                <IconCheck size={15} /> Сохранить даты
              </button>
            </div>
          </form>
        )}
        <div className="admin-list">
          {Object.entries(view.windows).map(([id, w]) => (
            <div key={id} className="admin-item">
              <div className="admin-item-main">
                <div className="admin-item-title">
                  <strong>{name(id)}</strong>
                </div>
                <div className="muted small">{windowText(w)}</div>
              </div>
              <div className="admin-item-actions">
                <button className="btn ghost sm" disabled={saving || !!dates} onClick={() => setDates({ id, ...w })}>
                  Изменить
                </button>
                <ConfirmButton question="Продавать всегда?" yes="Да, всегда" disabled={saving} onConfirm={() => void call('sales/window', { id, from: null, to: null }, 'Предмет продаётся без ограничений')}>
                  Убрать даты
                </ConfirmButton>
              </div>
            </div>
          ))}
          {!Object.keys(view.windows).length && <p className="muted small">Сейчас все предметы продаются без ограничений.</p>}
        </div>
      </section>

      <section className="settings-block">
        <PanelHead
          icon={<IconGift size={18} />}
          title="Наборы"
          hint="Несколько предметов одним платежом со скидкой. Если часть уже куплена, игрок платит только за остальное. Скидка действует, когда осталось купить два предмета или больше."
        >
          <button className="btn primary sm" disabled={!!set} onClick={() => setSet({ name: '', discount: 20, items: [] })}>
            <IconPlus size={15} /> Новый набор
          </button>
        </PanelHead>
        {set && (
          <form
            className="admin-form"
            onSubmit={async (e) => {
              e.preventDefault()
              if (!badSet && (await call('sales/set', { set }, 'Набор сохранён'))) setSet(null)
            }}
          >
            <label className="field">
              <span>Название</span>
              <input value={set.name} maxLength={40} placeholder="Например, «Лис»" onChange={(e) => setSet({ ...set, name: e.target.value })} />
            </label>
            <label className="field">
              <span>Скидка, %</span>
              <input type="number" min={1} max={90} value={set.discount} onChange={(e) => setSet({ ...set, discount: Number(e.target.value) })} />
            </label>
            <div className="field admin-form-wide">
              <span>Предметы: выбрано {set.items.length}, нужно от 2 до 10</span>
              <div className="shop-grid admin-pick">
                {paid.map((c) => {
                  const on = set.items.includes(c.id)
                  return (
                    <button
                      type="button"
                      key={c.id}
                      className={`shop-card ${on ? 'selected' : ''}`}
                      aria-pressed={on}
                      onClick={() => setSet({ ...set, items: on ? set.items.filter((x) => x !== c.id) : [...set.items, c.id] })}
                    >
                      <span className="shop-card-name">{c.name}</span>
                      <span className="shop-card-price">{c.basePrice ?? c.price} ₽</span>
                      {on && (
                        <span className="admin-pick-check">
                          <IconCheck size={13} />
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="admin-form-foot admin-form-wide">
              {set.items.length >= 2 && (
                <span className="muted small">
                  Около {Math.round((full(set.items) * (100 - set.discount)) / 100)} ₽ вместо {full(set.items)} ₽
                </span>
              )}
              <span className="spacer" />
              <button className="btn ghost sm" type="button" onClick={() => setSet(null)}>
                Отмена
              </button>
              <button className="btn primary sm" type="submit" disabled={saving || badSet}>
                <IconCheck size={15} /> Сохранить набор
              </button>
            </div>
          </form>
        )}
        <div className="admin-list">
          {view.sets.map((s) => (
            <div key={s.id} className="admin-item">
              <div className="admin-item-main">
                <div className="admin-item-title">
                  <strong>{s.name}</strong>
                  <span className="tag">−{s.discount}%</span>
                </div>
                <div className="muted small">{s.items.map(name).join(', ')}</div>
              </div>
              <div className="admin-item-actions">
                <button className="btn ghost sm" disabled={saving || !!set} onClick={() => setSet(s)}>
                  Изменить
                </button>
                <ConfirmButton question="Удалить набор?" yes="Удалить" disabled={saving} onConfirm={() => void call('sales/unset', { id: s.id }, 'Набор удалён')}>
                  <IconTrash size={14} /> Удалить
                </ConfirmButton>
              </div>
            </div>
          ))}
          {!view.sets.length && <p className="muted small">Наборов пока нет.</p>}
        </div>
      </section>
    </>
  )
}
