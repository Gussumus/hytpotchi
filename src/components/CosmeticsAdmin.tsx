import { useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { Avatar, ConfirmButton, Empty, NickSearch } from './AdminUi'
import { IconCheck, IconPlus, IconShirt, IconTrash } from './Icons'

/** Админка косметики: найти игрока по нику и выдать / забрать платные предметы */
export function CosmeticsAdmin({ accountId, catalog }: { accountId: string; catalog: CosmeticDef[] }) {
  const toast = useStore((s) => s.toast)
  const [query, setQuery] = useState('')
  const [nick, setNick] = useState<string | null>(null)
  const [owned, setOwned] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const paid = catalog.filter((c) => c.price > 0)

  async function run(grant: string[] = [], revoke: string[] = [], who = nick) {
    if (!who) return
    setBusy(true)
    try {
      const r = await api.cosmeticsAdmin(accountId, who, grant, revoke)
      setNick(r.nick ?? who)
      setOwned(r.owned ?? [])
      if (grant.length || revoke.length) toast('success', `Сохранено: у ${r.nick ?? who} ${r.owned?.length ?? 0} платных вещей`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <NickSearch value={query} onChange={setQuery} onSubmit={() => void run([], [], query.trim())} busy={busy && !nick} />

      {!nick && <Empty icon={<IconShirt size={20} />} title="Найдите игрока" text="Покажем, какие платные предметы у него есть." />}

      {nick && (
        <>
          <div className="admin-profile">
            <Avatar nick={nick} />
            <div>
              <strong>{nick}</strong>
              <div className="muted small">
                {owned.length} из {paid.length} платных · нажмите на предмет, чтобы выдать или забрать
              </div>
            </div>
            <span className="spacer" />
            <button className="btn ghost sm" disabled={busy || owned.length === paid.length} onClick={() => run(paid.map((c) => c.id))}>
              <IconPlus size={14} /> Выдать всё
            </button>
            <ConfirmButton question={`Забрать всё у ${nick}?`} yes="Забрать" disabled={busy || owned.length === 0} onConfirm={() => void run([], owned)}>
              <IconTrash size={14} /> Забрать всё
            </ConfirmButton>
          </div>
          <div className="shop-grid admin-pick">
            {paid.map((c) => {
              const has = owned.includes(c.id)
              return (
                <button
                  key={c.id}
                  className={`shop-card ${has ? 'selected' : ''}`}
                  aria-pressed={has}
                  title={has ? 'Забрать' : 'Выдать'}
                  disabled={busy}
                  onClick={() => (has ? run([], [c.id]) : run([c.id]))}
                >
                  <span className="shop-card-name">{c.name}</span>
                  <span className={`shop-card-price ${has ? 'owned' : ''}`}>{has ? 'Выдано' : `${c.price} ₽`}</span>
                  {has && (
                    <span className="admin-pick-check">
                      <IconCheck size={13} />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </>
      )}
    </>
  )
}
