import { useEffect, useMemo, useState } from 'react'
import { useStore, activeAccount } from '../store'
import { api } from '../lib/ipc'
import { ALL_ACHIEVEMENTS as ALL, checkNewYear, launcherAchievements, type AchievementInfo } from '../lib/achievements'

export type { AchievementInfo }

/** «Аккаунты» → «Достижения» активного аккаунта Hytpotchi (у лицензии — привязанного) */
export function Achievements() {
  const account = useStore(activeAccount)
  const instances = useStore((s) => s.instances)
  const [got, setGot] = useState<AchievementInfo[] | null>(null)
  const [error, setError] = useState(false)
  const hyt = account && (account.kind === 'hytpotchi' || !!account.hytpotchi) ? account : null
  const mine = useMemo(() => {
    checkNewYear()
    return launcherAchievements(instances).join(',')
  }, [instances])

  useEffect(() => {
    if (!hyt) return
    let alive = true
    api
      .achievementsSync(hyt.id, mine ? mine.split(',') : [])
      .then((r) => alive && (setGot(r.achievements), setError(false)))
      .catch(() => alive && setError(true))
    return () => {
      alive = false
    }
  }, [hyt?.id, mine]) // eslint-disable-line react-hooks/exhaustive-deps -- аккаунт меняется по id

  if (!hyt) return null
  const earned = new Map((got ?? []).map((a) => [a.id, a]))
  return (
    <section className="settings-block achievements">
      <div className="settings-title">
        <h2>Достижения</h2>
        {got && (
          <span className="muted small">
            {got.length} из {ALL.length}
          </span>
        )}
      </div>
      {error && !got ? (
        <p className="muted small">Сервер Hytpotchi недоступен — значки появятся, когда он ответит.</p>
      ) : (
        <div className="ach-grid">
          {ALL.map((a) => {
            const e = earned.get(a.id)
            return (
              <div
                key={a.id}
                className={`ach ${e ? 'on' : ''} ${got ? '' : 'loading'}`}
                title={e ? `${a.desc} · получено ${new Date(e.at).toLocaleDateString('ru-RU')}` : a.desc}
              >
                <span className="ach-icon" aria-hidden="true">
                  {a.icon}
                </span>
                <b>{a.name}</b>
                <small>{a.desc}</small>
              </div>
            )
          })}
        </div>
      )}
      <p className="muted small">Значки видны всем, кто откроет ваш профиль на сайте Hytpotchi.</p>
    </section>
  )
}
