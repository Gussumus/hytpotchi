import { IconUserPlus } from './Icons'
import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { Failed, Loading, PanelHead } from './AdminUi'

interface RefConfig {
  friend: string | null
  three: string | null
}
interface RefStats {
  entered: number
  rewarded: number
  blocked: number
}

/**
 * «Админ» → «Скидки» → «Пригласи друга» (ROADMAP 22): какие предметы дарить.
 * Пока награда «за друга» не выбрана — у игроков раздела нет.
 */
export function ReferralAdmin({ accountId, catalog }: { accountId: string; catalog: CosmeticDef[] }) {
  const toast = useStore((s) => s.toast)
  const [data, setData] = useState<{ config: RefConfig; stats: RefStats } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function load() {
    try {
      setData(await api.adminCall(accountId, 'referral'))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  async function save(next: RefConfig, done: string) {
    setSaving(true)
    try {
      setData(await api.adminCall(accountId, 'referral/set', { ...next }))
      toast('success', done)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const options = catalog.map((c) => (
    <option key={c.id} value={c.id}>
      {c.name}
      {(c.basePrice ?? c.price) > 0 ? ` (${c.basePrice ?? c.price} ₽)` : ' (бесплатный)'}
    </option>
  ))

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconUserPlus size={18} />}
        title="Пригласи друга"
        hint="Игрок отправляет другу код из «Аккаунтов». Друг регистрируется, вводит код и первый раз запускает игру — оба получают предмет. С одного компьютера награда только раз, код — только новым аккаунтам (первые 7 дней)."
      />
      {!data ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : (
        <>
          <label className="field">
            <span>Награда обоим за каждого друга</span>
            <select
              value={data.config.friend ?? ''}
              disabled={saving}
              onChange={(e) =>
                void save(
                  { friend: e.target.value || null, three: e.target.value ? data.config.three : null },
                  e.target.value ? 'Награда за друга выбрана' : 'Приглашения выключены',
                )
              }
            >
              <option value="">Выключено — раздел у игроков скрыт</option>
              {options}
            </select>
          </label>
          <label className="field">
            <span>Редкая награда пригласившему за 3 друзей</span>
            <select
              value={data.config.three ?? ''}
              disabled={saving || !data.config.friend}
              onChange={(e) => void save({ ...data.config, three: e.target.value || null }, e.target.value ? 'Награда за 3 друзей выбрана' : 'Без награды за 3 друзей')}
            >
              <option value="">Без награды</option>
              {options}
            </select>
          </label>
          <p className="muted small">
            Ввели код: <strong>{data.stats.entered}</strong> · получили награду: <strong>{data.stats.rewarded}</strong> · без награды
            (компьютер уже был): <strong>{data.stats.blocked}</strong>
          </p>
        </>
      )}
    </section>
  )
}
