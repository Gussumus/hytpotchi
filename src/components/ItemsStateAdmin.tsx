import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { ConfirmButton, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconArchive, IconCheck, IconPackage, IconTrash } from './Icons'

type State = 'sale' | 'retired' | 'removed'
interface States {
  retired: string[]
  removed: string[]
  /** Названия и цены снятых и убранных (убранных в каталоге нет) */
  items?: { id: string; name: string; price: number }[]
}

const LABEL: Record<State, { text: string; cls: string }> = {
  sale: { text: 'в продаже', cls: 'succeeded' },
  retired: { text: 'снят с продажи', cls: 'pending' },
  removed: { text: 'убран полностью', cls: 'canceled' },
}

/**
 * Все предметы косметики и что с ними: в продаже, снят с продажи (у купивших остаётся) или убран
 * полностью (нет ни у кого — например, модельер делает его заново; покупки помнятся, можно вернуть).
 * Только владелец и админы. Сервер: models/states, models/state (admin-routes.ts).
 */
export function ItemsStateAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [catalog, setCatalog] = useState<CosmeticDef[]>([])
  const [states, setStates] = useState<States | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState<State | 'all'>('all')

  async function load() {
    setBusy(true)
    try {
      const [c, s] = await Promise.all([api.cosmeticsCatalog(), api.adminCall<States>(accountId, 'models/states')])
      setCatalog(c.items)
      setStates(s)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  const stateOf = (id: string): State => (states?.removed.includes(id) ? 'removed' : states?.retired.includes(id) ? 'retired' : 'sale')

  // Все предметы: из каталога + убранные (их в каталоге уже нет)
  const rows = useMemo(() => {
    const list = catalog.map((c) => ({ id: c.id, name: c.name, price: c.basePrice ?? c.price }))
    for (const id of states?.removed ?? []) {
      const it = states?.items?.find((x) => x.id === id)
      if (!list.some((r) => r.id === id)) list.push({ id, name: it?.name ?? id, price: it?.price ?? -1 })
    }
    return list.filter((r) => filter === 'all' || stateOf(r.id) === filter).sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stateOf зависит от states
  }, [catalog, states, filter])

  async function set(id: string, name: string, state: State) {
    setBusy(true)
    try {
      setStates(await api.adminCall<States>(accountId, 'models/state', { id, state }))
      toast(
        'success',
        state === 'removed'
          ? `«${name}» убран — пропадёт из магазина, лаунчера, сайта и игры в течение минуты`
          : state === 'retired'
            ? `«${name}» снят с продажи — у купивших остаётся`
            : `«${name}» снова в продаже`,
      )
      void api.cosmeticsCatalog().then((c) => setCatalog(c.items)).catch(() => {})
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const count = (s: State) => (s === 'removed' ? states?.removed.length : s === 'retired' ? states?.retired.length : catalog.length - (states?.retired.length ?? 0)) ?? 0

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconPackage size={18} />}
        title="Все предметы косметики"
        hint="«Убрать полностью» — предмета не будет нигде, даже у купивших (например, модельер делает его заново). Покупки помнятся: «Вернуть» — и он снова у них. «Снять с продажи» — не купить, но у кого есть, носят."
      >
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>

      <div className="chips">
        {(['all', 'sale', 'retired', 'removed'] as const).map((f) => (
          <button key={f} className={`chip ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>
            {f === 'all' ? 'Все' : LABEL[f].text[0].toUpperCase() + LABEL[f].text.slice(1)}
            {f !== 'all' && states && ` · ${count(f)}`}
          </button>
        ))}
      </div>

      {!states ? (
        error && !busy ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : (
        <div className="admin-list">
          {rows.map((r) => {
            const st = stateOf(r.id)
            return (
              <div key={r.id} className="admin-item">
                <div className="admin-item-main">
                  <div className="admin-item-title">
                    <strong>{r.name}</strong>
                    {r.price >= 0 && <span className="tag">{r.price > 0 ? `${r.price} ₽` : 'бесплатно'}</span>}
                    <span className={`admin-status ${LABEL[st].cls}`}>{LABEL[st].text}</span>
                  </div>
                  <div className="muted small">
                    <span className="admin-mono">{r.id}</span>
                  </div>
                </div>
                <div className="admin-item-actions">
                  {st !== 'sale' && (
                    <button className="btn primary sm" disabled={busy} onClick={() => void set(r.id, r.name, 'sale')}>
                      <IconCheck size={14} /> Вернуть в продажу
                    </button>
                  )}
                  {st === 'sale' && r.price > 0 && (
                    <button className="btn ghost sm" disabled={busy} onClick={() => void set(r.id, r.name, 'retired')}>
                      <IconArchive size={14} /> Снять с продажи
                    </button>
                  )}
                  {st !== 'removed' && (
                    <ConfirmButton question={`Убрать «${r.name}» у всех? Вернуть можно в любой момент`} yes="Убрать" disabled={busy} onConfirm={() => void set(r.id, r.name, 'removed')}>
                      <IconTrash size={14} /> Убрать полностью
                    </ConfirmButton>
                  )}
                </div>
              </div>
            )
          })}
          {rows.length === 0 && <div className="muted small">Здесь пусто</div>}
        </div>
      )}
    </section>
  )
}
