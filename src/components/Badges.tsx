import { useEffect, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'
import { forgetBadges, type Badge, type MyBadges, type PlayerBadges } from '../lib/badges'

/** Значок рядом с ником: эмодзи в цветной плашке, название — в подсказке */
export function BadgeMark({ badge, withName = false }: { badge: Badge | null | undefined; withName?: boolean }) {
  if (!badge) return null
  return (
    <span className={`badge-mark b-${badge.id}`} title={`${badge.name} — ${badge.desc}`} aria-label={`Значок: ${badge.name}`}>
      <span aria-hidden="true">{badge.icon}</span>
      {withName && <b>{badge.name}</b>}
    </span>
  )
}

/** «Аккаунты» → «Значки»: какие есть, какие ещё можно получить, выбор главного (его видят у ника) */
export function MyBadgesBlock() {
  const account = useStore(activeAccount)
  const toast = useStore((s) => s.toast)
  const hyt = account && (account.kind === 'hytpotchi' || !!account.hytpotchi) ? account : null
  const [data, setData] = useState<MyBadges | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!hyt) return
    let alive = true
    setData(null)
    api
      .referral<MyBadges>(hyt.id, 'badges/me')
      .then((r) => alive && (setData(r), setError(false)))
      .catch(() => alive && setError(true))
    return () => {
      alive = false
    }
  }, [hyt?.id]) // eslint-disable-line react-hooks/exhaustive-deps -- аккаунт меняется по id

  if (!hyt) return null

  async function pick(id: string | null) {
    if (!hyt || busy) return
    setBusy(true)
    try {
      setData(await api.referral<MyBadges>(hyt.id, 'badges/main', { id }))
      forgetBadges(hyt.username)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const have = new Set((data?.badges ?? []).map((b) => b.id))
  return (
    <section className="settings-block badges-block">
      <div className="settings-title">
        <h2>Значки</h2>
        <span className="muted small">Главный значок видят у вашего ника друзья и поддержка</span>
      </div>
      {error && !data ? (
        <p className="muted small">Сервер Hytpotchi недоступен — значки появятся, когда он ответит.</p>
      ) : (
        <div className="badge-grid">
          {(data?.all ?? []).map((b) => {
            const on = have.has(b.id)
            const main = data?.main?.id === b.id
            return (
              <div key={b.id} className={`badge-card b-${b.id} ${on ? 'on' : ''} ${main ? 'main' : ''}`}>
                <span className="badge-card-icon" aria-hidden="true">
                  {b.icon}
                </span>
                <span className="badge-card-text">
                  <b>{b.name}</b>
                  <small>{b.desc}</small>
                </span>
                {on &&
                  (main ? (
                    <span className="tag strong">Главный</span>
                  ) : (
                    <button className="btn ghost sm" disabled={busy} onClick={() => void pick(b.id)}>
                      Сделать главным
                    </button>
                  ))}
              </div>
            )
          })}
          {!data && !error && <p className="muted small">Загружаем…</p>}
        </div>
      )}
      {data && data.badges.length === 0 && <p className="muted small">Пока значков нет — они появятся сами, когда условие выполнится.</p>}
      {data && data.badges.length > 0 && (
        <div className="row badges-hide">
          {data.hidden ? (
            <>
              <span className="muted small">Значок у ника не показывается.</span>
              <button className="btn ghost sm" disabled={busy} onClick={() => void pick(null)}>
                Показывать снова
              </button>
            </>
          ) : (
            <button className="btn ghost sm" disabled={busy} onClick={() => void pick('none')}>
              Не показывать значок у ника
            </button>
          )}
        </div>
      )}
    </section>
  )
}

/** Карточка игрока в админке: значки и — у владельца — выдать или снять вручную */
export function PlayerBadgesAdmin({
  accountId,
  nick,
  initial,
  owner,
}: {
  accountId: string
  nick: string
  initial: PlayerBadges | undefined
  owner: boolean
}) {
  const toast = useStore((s) => s.toast)
  const [data, setData] = useState(initial)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => setData(initial), [initial])
  if (!data) return null

  async function set(id: string, mode: 'grant' | 'revoke' | 'auto') {
    setBusy(id)
    try {
      const r = await api.adminCall<{ badges: PlayerBadges }>(accountId, 'player/badges', { nick, id, mode })
      setData(r.badges)
      forgetBadges(nick)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const ALL: Badge[] = [
    { id: 'plus', icon: '⭐', name: 'Plus', desc: '' },
    { id: 'sponsor', icon: '💎', name: 'Спонсор', desc: '' },
    { id: 'founder', icon: '🏛️', name: 'Основатель', desc: '' },
    { id: 'veteran2', icon: '🏅', name: 'Ветеран II', desc: '' },
    { id: 'veteran', icon: '🎖️', name: 'Ветеран', desc: '' },
  ]
  const have = new Set(data.badges.map((b) => b.id))
  return (
    <div className="player-badges">
      <span className="muted small">Значки</span>
      <div className="player-badges-row">
        {data.badges.length === 0 && <span className="muted small">нет</span>}
        {data.badges.map((b) => (
          <BadgeMark key={b.id} badge={b} withName />
        ))}
      </div>
      {owner && (
        <div className="player-badges-edit">
          {ALL.map((b) => {
            const manual = data.grant.includes(b.id) ? 'выдан вручную' : data.revoke.includes(b.id) ? 'снят вручную' : null
            return (
              <div key={b.id} className="player-badge-line">
                <span>
                  {b.icon} {b.name}
                  {manual && <span className="muted small"> · {manual}</span>}
                </span>
                <span className="row">
                  {manual ? (
                    <button className="btn ghost sm" disabled={busy === b.id} onClick={() => void set(b.id, 'auto')} title="Как положено по условиям">
                      Как положено
                    </button>
                  ) : have.has(b.id) ? (
                    <button className="btn ghost sm" disabled={busy === b.id} onClick={() => void set(b.id, 'revoke')}>
                      Снять
                    </button>
                  ) : (
                    <button className="btn ghost sm" disabled={busy === b.id} onClick={() => void set(b.id, 'grant')}>
                      Выдать
                    </button>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
