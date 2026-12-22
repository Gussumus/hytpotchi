import type { NoticeKind } from '../lib/types'
import { IconBell, IconChart, IconGift, IconInbox, IconMegaphone, IconMessage, IconPlay, IconUserPlus, IconUsers } from './Icons'

const ICONS: Record<NoticeKind, typeof IconBell> = {
  invite: IconPlay,
  chat: IconMessage,
  playing: IconUsers,
  friend_request: IconUserPlus,
  friend_accept: IconUsers,
  support: IconInbox,
  gift: IconGift,
  announce: IconMegaphone,
  smm: IconChart,
}

/** Иконка события в колокольчике. Новый вид от сервера, которого лаунчер ещё не знает, — просто колокольчик */
export function NoticeIcon({ kind }: { kind: NoticeKind }) {
  const Icon = ICONS[kind] ?? IconBell
  return <Icon size={17} />
}
