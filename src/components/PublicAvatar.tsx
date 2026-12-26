import { useEffect, useState, type ReactNode } from 'react'
import { api, isTauri } from '../lib/ipc'
import type { Account } from '../lib/types'

export function profileNick(a: Account) {
  return a.kind === 'hytpotchi' ? a.username : a.hytpotchi
}

let server: Promise<string | null> | undefined
const changes = new Map<string, string | null>()
export function updatePhoto(nick: string, value: string | null) {
  changes.set(nick.toLowerCase(), value)
  window.dispatchEvent(new Event('hyt-avatar'))
}

export function PublicAvatar({ nick, children, size }: { nick: string; children: ReactNode; size?: number }) {
  const key = nick.toLowerCase()
  const [base,setBase] = useState<string | null>(null)
  const [failed,setFailed] = useState('')
  const [photo,setPhoto] = useState(() => changes.get(key))
  useEffect(() => {
    if (!isTauri) {
      if (document.getElementById('tg-team') || location.pathname.startsWith('/tg')) setBase(location.origin)
      return
    }
    const sync = () => setPhoto(changes.get(key))
    sync()
    window.addEventListener('hyt-avatar',sync)
    server ??= api.sharedSkinsGet().then(r=>r.server).catch(()=>null)
    void server.then(setBase)
    return () => window.removeEventListener('hyt-avatar',sync)
  },[key])
  const src = photo === undefined && base && /^[a-z0-9_]{3,16}$/.test(key)
    ? base.replace(/\/$/,'') + '/api/avatar/' + key : photo
  if (!src || failed===src) return <>{children}</>
  return <img key={src} className={size ? 'avatar' : undefined} alt="" loading="lazy"
    style={{width:size ?? '100%',height:size ?? '100%',objectFit:'cover',borderRadius:size ? undefined : 'inherit',imageRendering:'auto'}}
    src={src} onError={()=>setFailed(src)} />
}
