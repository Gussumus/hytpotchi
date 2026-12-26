import { createPortal } from 'react-dom'
import { useEffect, useState, type ReactNode } from 'react'
import { api, isTauri } from '../lib/ipc'
import type { Account } from '../lib/types'
import { activeAccount, useStore } from '../store'
import { useLocalArt } from '../lib/localArt'

export function profileNick(a: Account) {
  return a.kind === 'hytpotchi' ? a.username : a.hytpotchi
}

const pending = new Map<string,Promise<string|null>>()
function download(key: string) {
  let request = pending.get(key)
  if (!request) {
    request = api.avatarPhoto(key,false).finally(()=>pending.delete(key))
    pending.set(key,request)
  }
  return request
}

const changes = new Map<string, {value:string|null; at:number}>()
export function updatePhoto(nick: string, value: string | null) {
  const key = nick.toLowerCase()
  changes.set(key,{value,at:Date.now()})
  window.dispatchEvent(new CustomEvent('hyt-avatar',{detail:key}))
}
export function refreshPhoto(nick:string) {
  window.dispatchEvent(new CustomEvent('hyt-refresh-avatar',{detail:nick.toLowerCase()}))
}

export function PublicAvatar({ nick, children, size }: { nick: string; children: ReactNode; size?: number }) {
  const key = nick.toLowerCase()
  const viewer = useStore(activeAccount)
  const own = viewer && profileNick(viewer)?.toLowerCase()===key
  const [demo] = useLocalArt('avatar', !isTauri && own ? viewer.id : undefined)
  const [remote,setPhoto] = useState<string|null>(null)
  const photo = demo || remote
  const [status,setStatus] = useState('')
  const [open,setOpen] = useState(false)
  useEffect(() => {
    setPhoto(null)
    setOpen(false)
    if (!/^[a-z0-9_]{3,16}$/.test(key)) return
    if (!isTauri) {
      if (document.getElementById('tg-team') || location.pathname.startsWith('/tg')) setPhoto('/api/avatar/'+key)
      return
    }
    let generation = 0
    const load = async (event?: Event) => {
      if (event instanceof CustomEvent && event.detail!==key) return
      const current = ++generation
      const local = changes.get(key)
      if (own && local && Date.now()-local.at < 60000 && event?.type !== 'hyt-refresh-avatar') {
        setPhoto(local.value)
        setStatus('Фото обновлено')
        return
      }
      setStatus('Обновляем фото…')
      if (!event) {
        const saved = await api.avatarPhoto(key,true).catch(()=>null)
        if (generation!==current) return
        setPhoto(saved)
      }
      try {
        const fresh = await download(key).catch(async (e:Error)=>{
          if (!e.message.includes('avatar-private')) throw e
          if(generation===current) setPhoto(null)
          if(!viewer || !profileNick(viewer)) return null
          const r=await api.referral<{photo:string|null}>(viewer.id,'plus/portrait',{nick:key})
          return r.photo ? 'data:image/'+(r.photo.startsWith('R0lGOD')?'gif':'webp')+';base64,'+r.photo : null
        })
        if (generation!==current) return
        changes.delete(key)
        setPhoto(fresh)
        setStatus(fresh ? 'Фото обновлено' : 'Фото не установлено')
        if (!fresh) setOpen(false)
      } catch {
        if (generation===current) setStatus('Сохранённая копия · сервер недоступен')
      }
    }
    void load()
    const events = ['online','hyt-avatar','hyt-refresh-avatar']
    for (const name of events) window.addEventListener(name,load)
    return () => {
      generation++
      for (const name of events) window.removeEventListener(name,load)
    }
  },[key,viewer?.id,own])
  if (!photo) return <>{children}</>
  return <>
    <img className={size ? 'avatar' : undefined} alt={'Аватарка '+nick}
      style={{width:size ?? '100%',height:size ?? '100%',objectFit:'cover',borderRadius:size ? undefined : 'inherit',imageRendering:'auto',cursor:'zoom-in'}}
      src={photo} onError={()=>setPhoto(null)} onClick={e=>{
        if(e.currentTarget.closest('.avatar-edit,.rail-account')) return
        e.stopPropagation()
        setOpen(true)
      }} />
    {open && createPortal(<dialog className="avatar-zoom" aria-label={'Аватарка '+nick}
      ref={el=>{ if(el&&!el.open) el.showModal() }}
      onKeyDown={e=>e.stopPropagation()} onCancel={()=>setOpen(false)}
      onClick={e=>{ e.stopPropagation(); if(e.target===e.currentTarget)setOpen(false) }}>
      <div className="row"><strong>{nick}</strong><span className="spacer"/>
        <button className="btn ghost sm" onClick={()=>setOpen(false)}>Закрыть</button></div>
      <img src={photo} alt={nick}/>
      {isTauri && <div className="row wrap"><small role="status">{status}</small><span className="spacer"/>
        <button className="btn primary sm" disabled={status==='Обновляем фото…'} onClick={()=>refreshPhoto(nick)}>Обновить фото</button></div>}
    </dialog>,document.body)}
  </>
}
