import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { api } from './ipc'
import type { CatalogSource, ProjectType, SearchHit } from './types'

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/** Поиск в каталоге (Modrinth или CurseForge) с догрузкой: каталог и мастер Studio */
export function useCatalogSearch({
  query,
  type,
  gameVersion,
  loader,
  sort,
  category,
  source = 'modrinth',
}: {
  query: string
  type: ProjectType
  gameVersion?: string
  loader?: string
  sort: string
  category?: string
  source?: CatalogSource
}) {
  const toast = useStore((s) => s.toast)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const q = useDebounced(query, 300)
  // Ответ на прошлый запрос может прийти позже нового — такой не показываем
  const last = useRef(0)

  const search = useCallback(
    async (offset: number) => {
      const id = ++last.current
      setLoading(true)
      try {
        const res = await api.search({ query: q, projectType: type, gameVersion, loader, sort, offset, limit: 20, category, source })
        if (id !== last.current) return
        setHits((prev) => (offset === 0 ? res.hits : [...prev, ...res.hits]))
        setTotal(res.total_hits)
      } catch (e) {
        if (id === last.current) toast('error', (e as Error).message)
      } finally {
        if (id === last.current) setLoading(false)
      }
    },
    [q, type, sort, gameVersion, loader, category, source, toast],
  )
  useEffect(() => {
    void search(0)
  }, [search])

  return { hits, total, loading, more: () => search(hits.length) }
}
