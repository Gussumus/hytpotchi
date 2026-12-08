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
  // 2.9.0
  { id: 'ten_friends', icon: '🎉', name: 'Душа компании', desc: '10 друзей в Hytpotchi', src: 'server' },
  { id: 'collector_15', icon: '👑', name: 'Ценитель', desc: '15 предметов косметики в коллекции', src: 'server' },
  { id: 'half_year', icon: '🗓️', name: 'Полгода с нами', desc: 'С Hytpotchi больше 180 дней', src: 'server' },
  { id: 'year', icon: '🎂', name: 'Год с Hytpotchi', desc: 'С Hytpotchi больше года', src: 'server' },
  { id: 'generous', icon: '🎁', name: 'Щедрая душа', desc: 'Подарил косметику другу', src: 'server' },
  { id: 'gifted', icon: '💝', name: 'Сюрприз!', desc: 'Получил косметику в подарок', src: 'server' },
  { id: 'inviter', icon: '📨', name: 'Позвал друга', desc: 'Приглашённый по коду друг начал играть', src: 'server' },
  { id: 'inviter_3', icon: '📣', name: 'Вербовщик', desc: '3 приглашённых друга начали играть', src: 'server' },
  { id: 'licensed', icon: '✅', name: 'С лицензией', desc: 'Привязал лицензию Minecraft', src: 'server' },
  { id: 'critic', icon: '🗳️', name: 'Критик', desc: 'Оценил обновление лаунчера', src: 'server' },
  { id: 'viewer', icon: '📺', name: 'Зритель', desc: 'Пришёл по коду блогера', src: 'server' },
  { id: 'play_1h', icon: '🎮', name: 'Первый час', desc: 'Наиграл первый час через Hytpotchi', src: 'launcher' },
  { id: 'play_250h', icon: '⚔️', name: 'Без выходных', desc: 'Наиграл 250 часов через Hytpotchi', src: 'launcher' },
  { id: 'play_500h', icon: '🌟', name: 'Легенда', desc: 'Наиграл 500 часов через Hytpotchi', src: 'launcher' },
  { id: 'architect', icon: '🏗️', name: 'Архитектор', desc: 'Создал 10 сборок', src: 'launcher' },
  { id: 'old_school', icon: '📼', name: 'Олдскул', desc: 'Играл в Minecraft старше 1.13', src: 'launcher' },
  { id: 'loaders', icon: '🔀', name: 'Мультизагрузчик', desc: 'Играл и на Fabric, и на Forge', src: 'launcher' },
  { id: 'night_owl', icon: '🦉', name: 'Сова', desc: 'Запустил игру глубокой ночью', src: 'launcher' },
  { id: 'marathon', icon: '🏃', name: 'Марафон', desc: 'Играл 4 часа без перерыва', src: 'launcher' },
  { id: 'new_year', icon: '🎄', name: 'С Новым годом!', desc: 'Зашёл в лаунчер в новогоднюю ночь', src: 'launcher' },
]

const DAY = 86_400_000

type Earned = Record<string, number>

async function earnedOf(env: AdminEnv, nick: string): Promise<Earned> {
  return JSON.parse((await env.SKINS.get(`ach:${nick.toLowerCase()}`)) ?? '{}') as Earned
}

/** Что хаб знает об игроке для значков (hub.ts → player/achievements) */
interface HubFacts {
  registered: boolean
  created?: number
  friends?: number
  microsoft?: boolean
  invited?: number
  rated?: boolean
  promo?: boolean
}

/** Что сервер видит сам: аккаунт, друзья, покупки, подарки, приглашения, стаж */
async function serverEarned(env: AdminEnv, nick: string, now: number): Promise<string[] | null> {
  const info = env.FRIENDS ? await hubAdmin<HubFacts>(env, 'player/achievements', { nick }) : null
  if (!info?.registered) return null
  const lower = nick.toLowerCase()
  const [own, gave, got] = await Promise.all([owned(env, nick), env.SKINS.get(`gave:${lower}`), env.SKINS.get(`gotgift:${lower}`)])
  const friends = info.friends ?? 0
  const age = info.created ? now - info.created : 0
  const out = ['welcome']
  if (friends >= 1) out.push('first_friend')
  if (friends >= 5) out.push('five_friends')
  if (friends >= 10) out.push('ten_friends')
  if (own.length >= 1) out.push('first_purchase')
  if (own.length >= 5) out.push('collector')
  if (own.length >= 15) out.push('collector_15')
  if (age >= 30 * DAY) out.push('veteran')
  if (age >= 180 * DAY) out.push('half_year')
  if (age >= 365 * DAY) out.push('year')
  if (gave) out.push('generous')
  if (got) out.push('gifted')
  if ((info.invited ?? 0) >= 1) out.push('inviter')
  if ((info.invited ?? 0) >= 3) out.push('inviter_3')
  if (info.microsoft) out.push('licensed')
  if (info.rated) out.push('critic')
  if (info.promo) out.push('viewer')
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
  // Не записалось (кончился суточный лимит записей KV) — достижения всё равно показываем,
  // серверные пересчитаются, а лаунчер пришлёт свои снова при следующем отчёте
  if (changed) await env.SKINS.put(`ach:${nick.toLowerCase()}`, JSON.stringify(earned)).catch((e) => console.error('Достижения: запись', nick, e))
  return {
    achievements: ACHIEVEMENTS.filter((a) => earned[a.id]).map(({ src: _src, ...a }) => ({ ...a, at: earned[a.id] })),
    /** Ещё не полученные — кабинет на сайте показывает их серыми, чтобы было к чему стремиться */
    locked: ACHIEVEMENTS.filter((a) => !earned[a.id]).map(({ src: _src, ...a }) => a),
    total: ACHIEVEMENTS.length,
  }
}
