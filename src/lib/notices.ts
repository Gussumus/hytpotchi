/**
 * Колокольчик и уведомления Windows (ROADMAP 32): что за событие, куда ведёт и как называется в «Настройках».
 * Серверные виды — server/skins/src/inbox.ts; invite и playing лаунчер узнаёт сам из синхронизации друзей.
 */
import type { Screen } from '../store'
import type { NoticeKind } from './types'

export interface NoticeMeta {
  icon: string
  /** Заголовок уведомления Windows */
  title: string
  /** Подпись галочки в «Настройках» */
  setting: string
  /** Куда ведёт нажатие; support — окно «Написать админу» */
  go: Screen | 'support'
}

export const NOTICE_META: Record<NoticeKind, NoticeMeta> = {
  invite: { icon: '🎮', title: 'Приглашение в мир', setting: 'Друг зовёт в свой мир', go: 'friends' },
  chat: { icon: '💬', title: 'Сообщение от друга', setting: 'Сообщения от друзей', go: 'friends' },
  playing: { icon: '🟢', title: 'Друг в игре', setting: 'Друг зашёл в игру', go: 'friends' },
  friend_request: { icon: '👋', title: 'Заявка в друзья', setting: 'Заявки в друзья и принятые заявки', go: 'friends' },
  friend_accept: { icon: '🤝', title: 'Новый друг', setting: '', go: 'friends' },
  support: { icon: '💬', title: 'Ответ поддержки', setting: 'Ответ поддержки', go: 'support' },
  gift: { icon: '🎁', title: 'Вам подарок', setting: 'Подарки', go: 'cosmetics' },
  announce: { icon: '📢', title: 'Объявление Hytpotchi', setting: 'Объявления', go: 'home' },
  smm: { icon: '📣', title: 'SMM и продвижение', setting: 'SMM: посты и выплаты блогерам', go: 'admin' },
}

/** Галочки в «Настройках»: принятая заявка идёт вместе с заявками */
export const NOTICE_SETTINGS: NoticeKind[] = ['invite', 'chat', 'playing', 'friend_request', 'support', 'gift', 'announce', 'smm']

/** Включено ли уведомление Windows для этого вида (friend_accept — по галочке заявок) */
export function notifyEnabled(prefs: Record<NoticeKind, boolean>, kind: NoticeKind): boolean {
  return kind === 'friend_accept' ? prefs.friend_request : prefs[kind]
}

/** «5 мин назад», «вчера в 18:20», «3 декабря» */
export function ago(at: number, now = Date.now()): string {
  const min = Math.round((now - at) / 60_000)
  if (min < 1) return 'только что'
  if (min < 60) return `${min} мин назад`
  const d = new Date(at)
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const today = new Date(now)
  const yesterday = new Date(now - 86_400_000)
  if (d.toDateString() === today.toDateString()) return `сегодня в ${time}`
  if (d.toDateString() === yesterday.toDateString()) return `вчера в ${time}`
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
}
