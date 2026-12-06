import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { PlaySession } from '../lib/types'
import { formatPlaytime } from '../lib/format'

/** Понедельник первым */
const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

function hours(secs: number) {
  const h = secs / 3600
  return h >= 10 ? `${Math.round(h)} ч` : `${h.toFixed(1).replace('.', ',')} ч`
}

/** Топ по сумме секунд */
function top(entries: Map<string, number>, n: number) {
  return [...entries.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
}

/**
 * «Моя статистика игры» (ROADMAP 29): считается только на этом компьютере,
 * из времени сборок и журнала сессий; ничего никуда не отправляется.
 */
export function PlayStats() {
  const instances = useStore((s) => s.instances)
  const [log, setLog] = useState<PlaySession[] | null>(null)

  useEffect(() => {
    api.playLog().then(setLog, () => setLog([]))
  }, [instances])

  const stats = useMemo(() => {
    const total = instances.reduce((s, i) => s + (i.playtimeSecs || 0), 0)
    const byInstance = new Map<string, number>()
    const byVersion = new Map<string, number>()
    for (const i of instances) {
      if (!i.playtimeSecs) continue
      byInstance.set(i.name, i.playtimeSecs)
      byVersion.set(i.gameVersion, (byVersion.get(i.gameVersion) ?? 0) + i.playtimeSecs)
    }
    const days = [0, 0, 0, 0, 0, 0, 0]
    let friendsSecs = 0
    let friendsCount = 0
    let logged = 0
    for (const s of log ?? []) {
      const d = new Date(s.started)
      if (Number.isNaN(d.getTime())) continue
      days[(d.getDay() + 6) % 7] += s.secs
      logged += s.secs
      if (s.withFriends) {
        friendsSecs += s.secs
        friendsCount++
      }
    }
    return {
      total,
      instances: top(byInstance, 5),
      versions: top(byVersion, 5),
      days,
      friendsSecs,
      friendsCount,
      sessions: log?.length ?? 0,
      logged,
    }
  }, [instances, log])

  if (stats.total < 60) return null

  const favourite = stats.instances[0]
  const maxInst = stats.instances[0]?.[1] || 1
  const maxVer = stats.versions[0]?.[1] || 1
  const maxDay = Math.max(...stats.days, 1)
  const bestDay = stats.days.indexOf(Math.max(...stats.days))

  return (
    <section className="play-stats">
      <div className="play-stats-head">
        <h3>Моя статистика</h3>
        <span className="muted small">Считается только на этом компьютере</span>
      </div>

      <div className="play-stats-tiles">
        <div className="stat-tile">
          <span className="muted small">Всего в игре</span>
          <strong>{formatPlaytime(stats.total)}</strong>
        </div>
        {favourite && (
          <div className="stat-tile">
            <span className="muted small">Любимая сборка</span>
            <strong title={favourite[0]}>{favourite[0]}</strong>
          </div>
        )}
        {stats.sessions > 0 && (
          <div className="stat-tile">
            <span className="muted small">С друзьями</span>
            <strong>
              {stats.friendsCount > 0 ? `${Math.round((stats.friendsSecs / Math.max(stats.logged, 1)) * 100)}% времени` : 'пока нет'}
            </strong>
          </div>
        )}
      </div>

      <div className="play-stats-cols">
        <div>
          <h4 className="muted small">По сборкам</h4>
          {stats.instances.map(([name, secs]) => (
            <div key={name} className="stat-bar" title={formatPlaytime(secs)}>
              <span className="stat-bar-label">{name}</span>
              <span className="stat-bar-track">
                <span style={{ width: `${(secs / maxInst) * 100}%` }} />
              </span>
              <span className="stat-bar-value">{hours(secs)}</span>
            </div>
          ))}
        </div>
        <div>
          <h4 className="muted small">По версиям</h4>
          {stats.versions.map(([ver, secs]) => (
            <div key={ver} className="stat-bar" title={formatPlaytime(secs)}>
              <span className="stat-bar-label">{ver}</span>
              <span className="stat-bar-track">
                <span style={{ width: `${(secs / maxVer) * 100}%` }} />
              </span>
              <span className="stat-bar-value">{hours(secs)}</span>
            </div>
          ))}
        </div>
      </div>

      {stats.sessions > 0 ? (
        <div>
          <h4 className="muted small">По дням недели{stats.days[bestDay] > 0 && ` · чаще всего — ${DAYS[bestDay]}`}</h4>
          <div className="stat-days">
            {stats.days.map((secs, i) => (
              <div key={DAYS[i]} className={`stat-day ${i === bestDay && secs > 0 ? 'best' : ''}`} title={formatPlaytime(secs)}>
                <span className="stat-day-col">
                  <span style={{ height: `${(secs / maxDay) * 100}%` }} />
                </span>
                <span className="muted small">{DAYS[i]}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="muted small">Дни недели и игра с друзьями появятся после следующих игр.</p>
      )}
    </section>
  )
}
