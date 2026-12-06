/**
 * Достижения (значки) — список как в server/skins/src/achievements.ts, чтобы показать и ещё не полученные.
 * Часть считает лаунчер: по сборкам (часы, загрузчики, версии) и по событиям, которые сервер не видит
 * (запуск ночью, долгая игра, новогодняя ночь) — их помним в localStorage.
 */
import type { Loader } from './types'

export interface AchievementInfo {
  id: string
  icon: string
  name: string
  desc: string
  at: number
}

export const ALL_ACHIEVEMENTS: Omit<AchievementInfo, 'at'>[] = [
  { id: 'welcome', icon: '👋', name: 'Добро пожаловать', desc: 'Создал аккаунт Hytpotchi' },
  { id: 'first_friend', icon: '🤝', name: 'Первый друг', desc: 'Добавил друга в Hytpotchi' },
  { id: 'five_friends', icon: '👥', name: 'Своя компания', desc: '5 друзей в Hytpotchi' },
  { id: 'ten_friends', icon: '🎉', name: 'Душа компании', desc: '10 друзей в Hytpotchi' },
  { id: 'inviter', icon: '📨', name: 'Позвал друга', desc: 'Приглашённый по коду друг начал играть' },
  { id: 'inviter_3', icon: '📣', name: 'Вербовщик', desc: '3 приглашённых друга начали играть' },
  { id: 'first_purchase', icon: '🛍️', name: 'Первая покупка', desc: 'Купил косметику' },
  { id: 'collector', icon: '💎', name: 'Коллекционер', desc: '5 предметов косметики в коллекции' },
  { id: 'collector_15', icon: '👑', name: 'Ценитель', desc: '15 предметов косметики в коллекции' },
  { id: 'generous', icon: '🎁', name: 'Щедрая душа', desc: 'Подарил косметику другу' },
  { id: 'gifted', icon: '💝', name: 'Сюрприз!', desc: 'Получил косметику в подарок' },
  { id: 'veteran', icon: '🎖️', name: 'Старожил', desc: 'С Hytpotchi больше 30 дней' },
  { id: 'half_year', icon: '🗓️', name: 'Полгода с нами', desc: 'С Hytpotchi больше 180 дней' },
  { id: 'year', icon: '🎂', name: 'Год с Hytpotchi', desc: 'С Hytpotchi больше года' },
  { id: 'licensed', icon: '✅', name: 'С лицензией', desc: 'Привязал лицензию Minecraft' },
  { id: 'critic', icon: '🗳️', name: 'Критик', desc: 'Оценил обновление лаунчера' },
  { id: 'viewer', icon: '📺', name: 'Зритель', desc: 'Пришёл по коду блогера' },
  { id: 'play_1h', icon: '🎮', name: 'Первый час', desc: 'Наиграл первый час через Hytpotchi' },
  { id: 'play_10h', icon: '⏱️', name: '10 часов в игре', desc: 'Наиграл 10 часов через Hytpotchi' },
  { id: 'play_50h', icon: '🔥', name: '50 часов в игре', desc: 'Наиграл 50 часов через Hytpotchi' },
  { id: 'play_100h', icon: '🏆', name: '100 часов в игре', desc: 'Наиграл 100 часов через Hytpotchi' },
  { id: 'play_250h', icon: '⚔️', name: 'Без выходных', desc: 'Наиграл 250 часов через Hytpotchi' },
  { id: 'play_500h', icon: '🌟', name: 'Легенда', desc: 'Наиграл 500 часов через Hytpotchi' },
  { id: 'marathon', icon: '🏃', name: 'Марафон', desc: 'Играл 4 часа без перерыва' },
  { id: 'night_owl', icon: '🦉', name: 'Сова', desc: 'Запустил игру глубокой ночью' },
  { id: 'modder', icon: '🧩', name: 'Моддер', desc: 'Играл в сборку с модами' },
  { id: 'loaders', icon: '🔀', name: 'Мультизагрузчик', desc: 'Играл и на Fabric, и на Forge' },
  { id: 'old_school', icon: '📼', name: 'Олдскул', desc: 'Играл в Minecraft старше 1.13' },
  { id: 'builder', icon: '🧱', name: 'Сборщик', desc: 'Создал 3 сборки' },
  { id: 'architect', icon: '🏗️', name: 'Архитектор', desc: 'Создал 10 сборок' },
  { id: 'new_year', icon: '🎄', name: 'С Новым годом!', desc: 'Зашёл в лаунчер в новогоднюю ночь' },
]

const LOCAL_KEY = 'hyt.ach.local'

/** Значки за события, которые видит только этот лаунчер */
export function localAchievements(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Запомнить значок за событие (сервер узнает при следующей синхронизации в «Аккаунтах») */
export function markAchievement(id: string) {
  const list = localAchievements()
  if (list.includes(id)) return
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify([...list, id]))
  } catch {
    /* ignore */
  }
}

/** Запуск игры: с 0 до 5 утра — «Сова» */
export function onGameLaunched(at = new Date()) {
  if (at.getHours() < 5) markAchievement('night_owl')
}

/** Выход из игры: 4 часа подряд — «Марафон» */
export function onGameExited(playedSecs: number) {
  if (playedSecs >= 4 * 3600) markAchievement('marathon')
}

/** Лаунчер открыт в новогоднюю ночь: 31 декабря с 18:00 до 1 января 12:00 */
export function checkNewYear(now = new Date()) {
  const m = now.getMonth()
  const d = now.getDate()
  const h = now.getHours()
  if ((m === 11 && d === 31 && h >= 18) || (m === 0 && d === 1 && h < 12)) markAchievement('new_year')
}

/** Версия старше 1.13 (1.12.2, 1.7.10…) */
function oldVersion(v: string) {
  const m = /^1\.(\d+)/.exec(v)
  return !!m && Number(m[1]) < 13
}

/** Что заработано в этом лаунчере: часы в игре, сборки, загрузчики, версии + значки за события */
export function launcherAchievements(instances: { playtimeSecs: number; loader: Loader | null; gameVersion: string }[]): string[] {
  const hours = instances.reduce((s, i) => s + (i.playtimeSecs || 0), 0) / 3600
  const played = instances.filter((i) => i.playtimeSecs > 0)
  const ids: string[] = []
  for (const [h, id] of [
    [1, 'play_1h'],
    [10, 'play_10h'],
    [50, 'play_50h'],
    [100, 'play_100h'],
    [250, 'play_250h'],
    [500, 'play_500h'],
  ] as const) {
    if (hours >= h) ids.push(id)
  }
  if (played.some((i) => i.loader)) ids.push('modder')
  if (played.some((i) => i.loader === 'fabric' || i.loader === 'quilt') && played.some((i) => i.loader === 'forge' || i.loader === 'neoforge')) ids.push('loaders')
  if (played.some((i) => oldVersion(i.gameVersion))) ids.push('old_school')
  if (instances.length >= 3) ids.push('builder')
  if (instances.length >= 10) ids.push('architect')
  return [...ids, ...localAchievements()]
}
