import { useState, type ReactNode } from 'react'
import { formatCount, timeAgo } from '../lib/format'
import type { SearchHit } from '../lib/types'
import { IconDownload, IconHeart } from './Icons'

export function ProjectIcon({ url, title }: { url: string | null; title: string }) {
  const [failed, setFailed] = useState(false)
  if (url && !failed) return <img className="project-icon" src={url} alt="" onError={() => setFailed(true)} loading="lazy" />
  return <div className="project-icon placeholder">{title.slice(0, 1)}</div>
}

/** Найденный на Modrinth проект: каталог и мастер Studio */
export function ProjectRow({ hit, tags, action }: { hit: SearchHit; tags?: ReactNode; action: ReactNode }) {
  return (
    <div className="project">
      <ProjectIcon url={hit.icon_url} title={hit.title} />
      <div className="project-text">
        <div className="project-title">
          <strong>{hit.title}</strong>
          <span className="muted">от {hit.author}</span>
        </div>
        <p>{hit.description}</p>
        <div className="project-meta">
          <span>
            <IconDownload size={13} /> {formatCount(hit.downloads)}
          </span>
          <span>
            <IconHeart size={13} /> {formatCount(hit.follows)}
          </span>
          <span>обновлён {timeAgo(hit.date_modified)}</span>
          {tags}
        </div>
      </div>
      {action}
    </div>
  )
}
