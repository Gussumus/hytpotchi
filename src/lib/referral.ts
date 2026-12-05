/**
 * «Пригласи друга» (ROADMAP 22): лаунчер сообщает серверу метку компьютера — при входе и после запуска игры.
 * Награда приглашённому и пригласившему выдаётся после первого запуска игры (сервер решает сам).
 */
import { api } from './ipc'
import type { Account } from './types'

const flag = (k: string) => {
  try {
    return localStorage.getItem(k)
  } catch {
    return '1'
  }
}
const setFlag = (k: string) => {
  try {
    localStorage.setItem(k, '1')
  } catch {
    /* ignore */
  }
}
const doneKey = (id: string) => `hyt.ref.done.${id}`

const hytAccount = (a: Account | null | undefined) => (a && (a.kind === 'hytpotchi' || (a.kind === 'microsoft' && a.hytpotchi)) ? a : null)

/** При входе: один раз отметить компьютер за аккаунтом (так второй аккаунт с этого компьютера не получит награду) */
export async function referralHello(account: Account | null | undefined) {
  const a = hytAccount(account)
  const key = a && `hyt.ref.dev.${a.id}`
  if (!a || !key || flag(key)) return
  try {
    const r = await api.referral<{ pending: boolean }>(a.id, 'device', { played: false })
    setFlag(key)
    if (!r.pending) setFlag(doneKey(a.id))
  } catch {
    /* сервер недоступен или старый — попробуем в следующий раз */
  }
}

/** После запуска игры: если игрок пришёл по коду — награда. true — награда выдана */
export async function referralPlayed(account: Account | null | undefined): Promise<boolean> {
  const a = hytAccount(account)
  if (!a || flag(doneKey(a.id))) return false
  try {
    const r = await api.referral<{ pending: boolean; rewarded: boolean }>(a.id, 'device', { played: true })
    if (!r.pending) setFlag(doneKey(a.id))
    return r.rewarded
  } catch {
    return false
  }
}

/** Ввёл код друга — снова проверять после запуска игры */
export function referralEntered(accountId: string) {
  try {
    localStorage.removeItem(doneKey(accountId))
  } catch {
    /* ignore */
  }
}
