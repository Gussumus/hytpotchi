/**
 * Достижения — значки игрока (без наград). Видны в лаунчере («Аккаунты») и в профиле на сайте.
 *
 *   GET  /api/achievements/<ник>          → {achievements: [{id, icon, name, desc, at}], total}
 *   POST /api/achievements/report {ids} [🔑] → то же   лаунчер сообщает свои (время в игре, моды, сборки)
 *
 * Часть считает сервер сам (аккаунт, друзья, покупки, стаж) — при каждом запросе, заработанное
 * запоминается с датой. Часть знает только лаунчер — он присылает id; принимаются только id с
 * src: 'launcher'. Подделать их можно, но это лишь значки, без косметики и скидок.
 * KV: ach:<ник> → {id: когда получено, мс}.
 */
import { hubAdmin, type AdminEnv } from './admin-routes.ts'
import { owned } from './shop.ts'

export interface Achievement {
  id: string
  icon: string
  name: string
  desc: string
  /** Кто решает, что получено */
  src: 'server' | 'launcher'
}

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'welcome', icon: '👋', name: 'Добро пожаловать', desc: 'Создал аккаунт Hytpotchi', src: 'server' },
  { id: 'first_friend', icon: '🤝', name: 'Первый друг', desc: 'Добавил друга в Hytpotchi', src: 'server' },
  { id: 'five_friends', icon: '👥', name: 'Своя компания', desc: '5 друзей в Hytpotchi', src: 'server' },
  { id: 'first_purchase', icon: '🛍️', name: 'Первая покупка', desc: 'Купил косметику', src: 'server' },
  { id: 'collector', icon: '💎', name: 'Коллекционер', desc: '5 предметов косметики в коллекции', src: 'server' },
  { id: 'veteran', icon: '🎖️', name: 'Старожил', desc: 'С Hytpotchi больше 30 дней', src: 'server' },
  { id: 'play_10h', icon: '⏱️', name: '10 часов в игре', desc: 'Наиграл 10 часов через Hytpotchi', src: 'launcher' },
  { id: 'play_50h', icon: '🔥', name: '50 часов в игре', desc: 'Наиграл 50 часов через Hytpotchi', src: 'launcher' },
  { id: 'play_100h', icon: '🏆', name: '100 часов в игре', desc: 'Наиграл 100 часов через Hytpotchi', src: 'launcher' },
  { id: 'modder', icon: '🧩', name: 'Моддер', desc: 'Играл в сборку с модами', src: 'launcher' },
  { id: 'builder', icon: '🧱', name: 'Сборщик', desc: 'Создал 3 сборки', src: 'launcher' },
]

const DAY = 86_400_000

type Earned = Record<string, number>

async function earnedOf(env: AdminEnv, nick: string): Promise<Earned> {
  return JSON.parse((await env.SKINS.get(`ach:${nick.toLowerCase()}`)) ?? '{}') as Earned
}

/** Что сервер видит сам: аккаунт, друзья, покупки, стаж */
async function serverEarned(env: AdminEnv, nick: string, now: number): Promise<string[] | null> {
  const info = env.FRIENDS ? await hubAdmin<{ registered: boolean; created?: number; friends?: number }>(env, 'player', { nick }) : null
  if (!info?.registered) return null
  const own = (await owned(env, nick)).length
  const out = ['welcome']
  if ((info.friends ?? 0) >= 1) out.push('first_friend')
  if ((info.friends ?? 0) >= 5) out.push('five_friends')
  if (own >= 1) out.push('first_purchase')
  if (own >= 5) out.push('collector')
  if (info.created && now - info.created >= 30 * DAY) out.push('veteran')
  return out
}

/** Достижения игрока: пересчитать серверные, добавить присланные лаунчером, сохранить новые. null — нет такого игрока */
export async function achievements(env: AdminEnv, nick: string, launcherIds: string[] = [], now = Date.now()) {
  const fromServer = await serverEarned(env, nick, now)
  if (!fromServer) return null
  const earned = await earnedOf(env, nick)
  const allowed = new Set(ACHIEVEMENTS.filter((a) => a.src === 'launcher').map((a) => a.id))
  let changed = false
  for (const id of [...fromServer, ...launcherIds.filter((id) => allowed.has(id))]) {
    if (!earned[id]) {
      earned[id] = now
      changed = true
    }
  }
  if (changed) await env.SKINS.put(`ach:${nick.toLowerCase()}`, JSON.stringify(earned))
  return {
    achievements: ACHIEVEMENTS.filter((a) => earned[a.id]).map(({ src: _src, ...a }) => ({ ...a, at: earned[a.id] })),
    /** Ещё не полученные — кабинет на сайте показывает их серыми, чтобы было к чему стремиться */
    locked: ACHIEVEMENTS.filter((a) => !earned[a.id]).map(({ src: _src, ...a }) => a),
    total: ACHIEVEMENTS.length,
  }
}
