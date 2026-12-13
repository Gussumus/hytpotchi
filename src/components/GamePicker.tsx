import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import type { VersionInfo } from '../lib/types'
import { IconSearch } from './Icons'

export type LoaderChoice = 'vanilla' | 'fabric' | 'forge' | 'neoforge' | 'quilt'
type Filter = 'release' | 'snapshot' | 'old'

const LOADERS: { id: LoaderChoice; name: string; hint: string }[] = [
  { id: 'vanilla', name: 'Vanilla', hint: 'Чистая игра' },
  { id: 'fabric', name: 'Fabric', hint: 'Лёгкий, быстрый' },
  { id: 'forge', name: 'Forge', hint: 'Классика, 1.1+' },
  { id: 'neoforge', name: 'NeoForge', hint: 'Новый Forge, 1.20.1+' },
  { id: 'quilt', name: 'Quilt', hint: 'Как Fabric' },
]

/** Загрузчик карточками */
export function LoaderPicker({ value, onChange }: { value: LoaderChoice; onChange: (v: LoaderChoice) => void }) {
  return (
    <div className="field">
      <span>Загрузчик</span>
      <div className="loader-pick">
        {LOADERS.map((l) => (
          <button key={l.id} className={`loader-card ${value === l.id ? 'on' : ''}`} onClick={() => onChange(l.id)}>
            <strong>{l.name}</strong>
            <span>{l.hint}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** Версия Minecraft: список с поиском. Пока ничего не выбрано — сама предложит последний релиз. */
export function VersionSelect({ value, onChange }: { value: string | null; onChange: (v: string) => void }) {
  const versions = useStore((s) => s.versions)
  const loadVersions = useStore((s) => s.loadVersions)
  const [filter, setFilter] = useState<Filter>('release')
  const [query, setQuery] = useState('')

  useEffect(() => {
    void loadVersions()
  }, [loadVersions])
  useEffect(() => {
    if (!value && versions) onChange(versions.latestRelease)
  }, [value, versions, onChange])

  const list = useMemo(() => {
    const all = versions?.versions ?? []
    const byType = (v: VersionInfo) =>
      filter === 'release' ? v.type === 'release' : filter === 'snapshot' ? v.type === 'snapshot' : v.type.startsWith('old')
    const q = query.trim().toLowerCase()
    return all.filter((v) => byType(v) && (!q || v.id.toLowerCase().includes(q)))
  }, [versions, filter, query])

  return (
    <div className="create-right">
      <div className="field">
        <span>Версия Minecraft</span>
        <div className="segmented">
          {(
            [
              ['release', 'Релизы'],
              ['snapshot', 'Снапшоты'],
              ['old', 'Старые'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} className={filter === id ? 'on' : ''} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="search-input">
        <IconSearch size={15} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти версию" />
      </div>
      <div className="version-list">
        {!versions && (
          <div className="version-loading">
            <span className="spinner" /> Загружаем список версий…
          </div>
        )}
        {list.map((v) => (
          <button key={v.id} className={`version-item ${value === v.id ? 'on' : ''}`} onClick={() => onChange(v.id)}>
            <span>{v.id}</span>
            {v.id === versions?.latestRelease && <em>новая</em>}
            <small>{new Date(v.releaseTime).toLocaleDateString('ru-RU', { month: 'short', year: 'numeric' })}</small>
          </button>
        ))}
        {versions && list.length === 0 && <p className="muted pad">Ничего не нашлось</p>}
      </div>
    </div>
  )
}
