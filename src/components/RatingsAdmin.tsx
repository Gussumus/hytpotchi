import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { Avatar, Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconMegaphone, IconThumbsUp, IconThumbsDown } from './Icons'

interface VersionRating {
  version: string
  up: number
  down: number
  comments: { nick: string; vote: 'up' | 'down'; text: string; at: number }[]
}

const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** «Статистика» → «Оценки обновлений» (ROADMAP 30): 👍/👎 и комментарии из окна «Что нового» */
export function RatingsAdmin({ accountId }: { accountId: string }) {
  const [versions, setVersions] = useState<VersionRating[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      const r = await api.adminCall<{ versions: VersionRating[] }>(accountId, 'ratings')
      setVersions(r.versions)
      setOpen((o) => o ?? r.versions[0]?.version ?? null)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [accountId])
  useEffect(() => void load(), [load])

  return (
    <section className="settings-block">
      <PanelHead icon={<IconMegaphone size={18} />} title="Оценки обновлений" hint="Игроки ставят «Нравится» или «Не нравится» в окне «Что нового» и могут написать, что понравилось или что починить.">
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!versions ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : !versions.length ? (
        <Empty icon={<IconMegaphone size={20} />} title="Оценок пока нет" text="Появятся после выхода следующей версии." />
      ) : (
        <div className="rating-list">
          {versions.map((v) => {
            const total = v.up + v.down
            const pct = total ? Math.round((v.up / total) * 100) : 0
            const shown = open === v.version
            return (
              <div key={v.version} className="rating-version">
                <button className="rating-head" onClick={() => setOpen(shown ? null : v.version)} aria-expanded={shown}>
                  <strong>{v.version}</strong>
                  <span className="rating-bar" aria-hidden="true">
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  <span className="rating-nums">
                    {pct}% нравится · за {v.up}, против {v.down}
                  </span>
                  <span className="muted small">{v.comments.length ? `${v.comments.length} комм.` : ''}</span>
                </button>
                {shown && (
                  <ul className="rating-comments">
                    {v.comments.length === 0 && <li className="muted small">Комментариев нет</li>}
                    {v.comments.map((c) => (
                      <li key={`${c.nick}-${c.at}`}>
                        <Avatar nick={c.nick} />
                        <div>
                          <div className="small">
                            <strong>{c.nick}</strong> {c.vote === 'up' ? <IconThumbsUp size={13} /> : <IconThumbsDown size={13} />} <span className="muted">{date(c.at)}</span>
                          </div>
                          <div>{c.text}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
