import { useEffect, useMemo, useState } from 'react'
import { useStore, activeAccount } from '../store'
import { api } from '../lib/ipc'

export interface AchievementInfo {
  id: string
  icon: string
  name: string
  desc: string
  at: number
}

/** Все значки — чтобы показать и ещё не полученные (как в achievements.ts на сервере) */
const ALL: Omit<AchievementInfo, 'at'>[] = [
  { id: 'welcome', icon: '👋', name: 'Добро пожаловать', desc: 'Создал аккаунт Hytpotchi' },
  { id: 'first_friend', icon: '🤝', name: 'Первый друг', desc: 'Добавил друга в Hytpotchi' },
  { id: 'five_friends', icon: '👥', name: 'Своя компания', desc: '5 друзей в Hytpotchi' },
  { id: 'first_purchase', icon: '🛍️', name: 'Первая покупка', desc: 'Купил косметику' },
  { id: 'collector', icon: '💎', name: 'Коллекционер', desc: '5 предметов косметики в коллекции' },
  { id: 'veteran', icon: '🎖️', name: 'Старожил', desc: 'С Hytpotchi больше 30 дней' },
  { id: 'play_10h', icon: '⏱️', name: '10 часов в игре', desc: 'Наиграл 10 часов через Hytpotchi' },
  { id: 'play_50h', icon: '🔥', name: '50 часов в игре', desc: 'Наиграл 50 часов через Hytpotchi' },
  { id: 'play_100h', icon: '🏆', name: '100 часов в игре', desc: 'Наиграл 100 часов через Hytpotchi' },
  { id: 'modder', icon: '🧩', name: 'Моддер', desc: 'Играл в сборку с модами' },
  { id: 'builder', icon: '🧱', name: 'Сборщик', desc: 'Создал 3 сборки' },
]

/** Что заработано в этом лаунчере: часы в игре, сборки с модами, число сборок */
export function launcherAchievements(instances: { playtimeSecs: number; loader: string | null }[]): string[] {
  const hours = instances.reduce((s, i) => s + (i.playtimeSecs || 0), 0) / 3600
  const ids: string[] = []
  if (hours >= 10) ids.push('play_10h')
  if (hours >= 50) ids.push('play_50h')
  if (hours >= 100) ids.push('play_100h')
  if (instances.some((i) => i.loader && i.playtimeSecs > 0)) ids.push('modder')
  if (instances.length >= 3) ids.push('builder')
  return ids
}

/** «Аккаунты» → «Достижения» активного аккаунта Hytpotchi (у лицензии — привязанного) */
export function Achievements() {
  const account = useStore(activeAccount)
  const instances = useStore((s) => s.instances)
  const [got, setGot] = useState<AchievementInfo[] | null>(null)
  const [error, setError] = useState(false)
  const hyt = account && (account.kind === 'hytpotchi' || !!account.hytpotchi) ? account : null
  const mine = useMemo(() => launcherAchievements(instances).join(','), [instances])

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
