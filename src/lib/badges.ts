/**
 * Значки у ника (ROADMAP 39): Основатель, Ветеран, Спонсор, Plus. Считает сервер (server/skins/src/badges.ts);
 * здесь — запрос главных значков для списка ников (друзья, обращения) с общим кэшем на 30 минут
 * (значки меняются редко, а у сервера на бесплатном тарифе Cloudflare лимит запросов и чтений).
 */
import { useEffect, useState } from 'react'
import { api } from './ipc'

export interface Badge {
  id: string
  icon: string
  name: string
  desc: string
}

export interface MyBadges {
  badges: Badge[]
  main: Badge | null
  all: Badge[]
  /** Игрок решил не показывать значок у ника */
  hidden?: boolean
}

/** Карточка игрока в админке: ещё ручные правки владельца */
export interface PlayerBadges {
  badges: Badge[]
  main: Badge | null
  grant: string[]
  revoke: string[]
}

const TTL = 30 * 60_000
const cache = new Map<string, { badge: Badge | null; plus?: boolean; at: number }>()

/** Подписчик ли Plus (золотой ник, ROADMAP 26) — из того же запроса, что и значки */
export const isPlusNick = (nick: string) => !!cache.get(nick.toLowerCase())?.plus

/** Забыть значки — например, после того как игрок выбрал главный или владелец выдал значок */
export function forgetBadges(nick?: string) {
  if (nick) cache.delete(nick.toLowerCase())
  else cache.clear()
}

/** Главные значки ников: ник в нижнем регистре → значок (нет значка или ещё не загружен — нет ключа) */
export function useMainBadges(accountId: string | null | undefined, nicks: string[]): Record<string, Badge> {
  const key = [...new Set(nicks.map((n) => n.toLowerCase()))].sort().join(',')
  const [state, setState] = useState<Record<string, Badge>>(() => fromCache(key))

  useEffect(() => {
    setState(fromCache(key))
    if (!accountId || !key) return
    const now = Date.now()
    const missing = key.split(',').filter((n) => {
      const hit = cache.get(n)
      return !hit || now - hit.at > TTL
    })
    if (missing.length === 0) return
    let alive = true
    api
      .referral<{ players: Record<string, Badge | null>; plus?: string[] }>(accountId, 'badges/of', { nicks: missing })
      .then(({ players, plus }) => {
        const gold = new Set((plus ?? []).map((n) => n.toLowerCase()))
        for (const n of missing) cache.set(n, { badge: players[n] ?? null, plus: gold.has(n), at: Date.now() })
        if (alive) setState(fromCache(key))
      })
      .catch(() => {
        // Нет связи — просто без значков
      })
    return () => {
      alive = false
    }
  }, [accountId, key])

  return state
}

function fromCache(key: string): Record<string, Badge> {
  const out: Record<string, Badge> = {}
  for (const n of key ? key.split(',') : []) {
    const b = cache.get(n)?.badge
    if (b) out[n] = b
  }
  return out
}
