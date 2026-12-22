import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import type { HolidayInfo } from '../lib/holiday'
import { Failed, Loading, PanelHead } from './AdminUi'
import { IconCheck, IconCalendar } from './Icons'

interface HolidayConfig {
  mode: 'auto' | 'on' | 'off'
  gift: string | null
}

const MODES: { id: HolidayConfig['mode']; label: string; hint: string }[] = [
  { id: 'auto', label: 'По датам', hint: 'Новый год: с 15 декабря по 10 января' },
  { id: 'on', label: 'Включить сейчас', hint: 'Новогоднее оформление прямо сейчас' },
  { id: 'off', label: 'Выключить', hint: 'Обычный вид даже в праздники' },
]

const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

/**
 * «Админ» → «Скидки» → праздничное оформление лаунчера и сайта: режим и подарок.
 * Подарок выдаётся с 31 декабря по 10 января каждому аккаунту один раз при входе в лаунчер.
 */
export function HolidayAdmin({ accountId, catalog }: { accountId: string; catalog: CosmeticDef[] }) {
  const toast = useStore((s) => s.toast)
  const loadHoliday = useStore((s) => s.loadHoliday)
  const [data, setData] = useState<{ config: HolidayConfig; active: HolidayInfo | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function load() {
    try {
      setData(await api.adminCall(accountId, 'holiday'))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  async function save(patch: Partial<HolidayConfig>, done: string) {
    setSaving(true)
    try {
      setData(await api.adminCall(accountId, 'holiday/set', patch))
      toast('success', done)
      void loadHoliday()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconCalendar size={18} />}
        title="Праздничное оформление"
        hint="Снег, зимний фон и плашка с отсчётом в лаунчере и на сайте. Игрок может выключить оформление у себя в «Настройках». Меняется сразу, без новой версии лаунчера."
      />
      {!data ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : (
        <>
          <div className="segmented" role="radiogroup" aria-label="Режим оформления">
            {MODES.map((m) => (
              <button
                key={m.id}
                role="radio"
                aria-checked={data.config.mode === m.id}
                className={data.config.mode === m.id ? 'on' : ''}
                disabled={saving}
                title={m.hint}
                onClick={() => data.config.mode !== m.id && void save({ mode: m.id }, m.hint)}
              >
                {m.label}
              </button>
            ))}
          </div>
          <p className="muted small">
            {data.active ? (
              <>
                <IconCheck size={13} /> Сейчас идёт: <strong>{data.active.name}</strong>, до {date(data.active.until)}
                {data.active.sale && ` · скидка −${data.active.sale.discount}%`}
              </>
            ) : (
              'Сейчас оформление выключено — у всех обычный вид.'
            )}
          </p>
          <label className="field">
            <span>Подарок всем, кто зайдёт в лаунчер с 31 декабря по 10 января (один раз на аккаунт)</span>
            <select value={data.config.gift ?? ''} disabled={saving} onChange={(e) => void save({ gift: e.target.value || null }, e.target.value ? 'Подарок выбран' : 'Без подарка')}>
              <option value="">Без подарка</option>
              {catalog.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {(c.basePrice ?? c.price) > 0 ? ` (${c.basePrice ?? c.price} ₽)` : ' (бесплатный)'}
                </option>
              ))}
            </select>
          </label>
          {data.active?.gift && <p className="muted small">Подарок выдаётся прямо сейчас: «{data.active.gift.name}».</p>}
        </>
      )}
    </section>
  )
}
