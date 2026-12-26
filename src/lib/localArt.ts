import { useSyncExternalStore } from 'react'
import lake from '../assets/hyt-lake.png'
import north from '../assets/hyt-north.png'
import valley from '../assets/hyt-valley.png'

export const scenes = [
  { id: 'lake', name: 'Лунное озеро', url: lake },
  { id: 'north', name: 'Северное сияние', url: north },
  { id: 'valley', name: 'Тихая долина', url: valley },
]

function subscribe(refresh: () => void) {
  window.addEventListener('hyt-art', refresh)
  window.addEventListener('storage', refresh)
  return () => {
    window.removeEventListener('hyt-art', refresh)
    window.removeEventListener('storage', refresh)
  }
}

export function useLocalArt(kind: 'avatar' | 'cover', id?: string) {
  const key = 'hyt.' + kind + '.' + id
  const value = useSyncExternalStore(subscribe, () => {
    try { return id ? localStorage.getItem(key) : null } catch { return null }
  })
  function save(next: string | null) {
    if (!id) return
    if (next) localStorage.setItem(key, next)
    else localStorage.removeItem(key)
    window.dispatchEvent(new Event('hyt-art'))
  }
  return [value, save] as const
}
