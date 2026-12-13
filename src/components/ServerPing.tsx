import { useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import type { ServerStatus } from '../lib/types'

/** Ответы недолго помним, чтобы один адрес в двух местах не спрашивать дважды */
const FRESH = 30_000
const cache = new Map<string, { at: number; reply: Promise<ServerStatus> }>()

function ping(address: string) {
  const hit = cache.get(address)
  if (hit && Date.now() - hit.at < FRESH) return hit.reply
  const reply = api.ping(address)
  cache.set(address, { at: Date.now(), reply })
  reply.catch(() => cache.delete(address))
  return reply
}

/** Отвечает ли сервер друга и сколько там игроков. Без адреса — мир открыт туннелем лаунчера, опросить его нельзя */
export function ServerPing({ address }: { address: string | null | undefined }) {
  const [status, setStatus] = useState<{ address: string; value: ServerStatus } | null>(null)

  useEffect(() => {
    if (!address) return
    let alive = true
    const ask = () =>
      ping(address)
        .then((value) => alive && setStatus({ address, value }))
        .catch(() => {})
    void ask()
    const timer = window.setInterval(() => void ask(), FRESH + 1000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [address])

  if (!address)
    return (
      <span className="server-ping" title="Мир открыт через лаунчер: пинг и игроков до входа узнать нельзя">
        <span className="online-dot" /> мир открыт
      </span>
    )
  const s = status?.address === address ? status.value : null
  if (!s) return <span className="server-ping">проверяем сервер…</span>
  if (!s.online) return <span className="server-ping off">сервер не отвечает</span>
  return (
    <span className="server-ping">
      <span className="online-dot" /> онлайн · игроков {s.players ?? 0}
      {s.maxPlayers ? `/${s.maxPlayers}` : ''} · {s.pingMs} мс
    </span>
  )
}
