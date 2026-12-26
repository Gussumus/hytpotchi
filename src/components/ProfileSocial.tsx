import { useState } from 'react'
import { Heart, Send, Trash2, Gamepad2, RefreshCw, LockKeyhole } from 'lucide-react'
import { PublicAvatar } from './PublicAvatar'
import type { ProfileSocial, WallAction } from '../lib/profileSocial'

type Props = {data:ProfileSocial; busy:boolean; run:(a:WallAction)=>Promise<boolean>; own:boolean}
const date=(t:number)=>new Date(t).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})

export function ProfileWall({data,busy,run,own}:Props){
  const [message,setMessage]=useState('')
  const [remove,setRemove]=useState('')
  return <section className="pc-wall">
    <div className="row wrap">
      <strong>Стена · {data.posts.length}</strong><span className="spacer"/>
      {own&&<button className="btn ghost sm" disabled={busy} onClick={()=>void run({action:'settings',closed:!data.closed,share:data.share})}>
        <LockKeyhole size={14}/>{data.closed?'Разрешить друзьям писать':'Закрыть для новых записей друзей'}</button>}
      <button className="btn ghost sm" aria-label="Обновить стену" disabled={busy} onClick={()=>void run({action:'list'})}><RefreshCw size={14}/></button>
    </div>
    {data.canPost?<form onSubmit={async e=>{
      e.preventDefault()
      if(message.trim() && await run({action:'post',text:message.trim()}))setMessage('')
    }}>
      <textarea rows={2} placeholder="Оставить запись на стене…" maxLength={360} value={message} disabled={busy} onChange={e=>setMessage(e.target.value)}/>
      <div className="row wrap"><small>Видно игрокам Hytpotchi · {message.length}/360</small><span className="spacer"/>
        <button className="btn primary sm" disabled={busy||!message.trim()}><Send size={14}/>Опубликовать</button>
      </div>
    </form>:<small>{data.closed?'Владелец закрыл стену для новых записей.':'Писать на стене могут друзья.'}</small>}
    {!data.posts.length&&<p className="muted">Здесь пока нет записей.</p>}
    {data.posts.map(p=><article key={p.id}>
      <div className="pc-author"><PublicAvatar nick={p.nick}>{p.nick[0]}</PublicAvatar></div>
      <div><div className="row wrap"><strong>{p.nick}</strong><small>{date(p.at)}</small><span className="spacer"/>
        {p.canRemove&&<button disabled={busy} className="btn ghost sm" aria-label="Удалить запись" onClick={()=>{
          if(remove===p.id)void run({action:'remove',id:p.id})
          else setRemove(p.id)
        }}>{remove===p.id?'Подтвердить удаление':<Trash2 size={14}/>}</button>}
        {remove===p.id&&<button className="btn ghost sm" onClick={()=>setRemove('')}>Отмена</button>}
      </div>
      <p>{p.text}</p>
      <button disabled={busy||!data.canLike} className="pc-like" aria-label={'Нравится · '+p.likes} aria-pressed={p.liked} onClick={()=>void run({action:'like',id:p.id,liked:!p.liked})}>
        <Heart size={15} fill={p.liked?'currentColor':'none'}/>{p.likes}
      </button></div>
    </article>)}
  </section>
}

export function RecentGames({data,own,busy,run}:Props){
  return <section className="pc-wall">
    <div className="row wrap"><strong>Последние сеансы</strong><span className="spacer"/>
      {own&&<label className="row"><input type="checkbox" checked={data.share} disabled={busy} onChange={e=>void run({action:'settings',closed:data.closed,share:e.target.checked})}/> Показывать друзьям</label>}
    </div>
    <small>1 XP за минуту игры с включённым статусом в сети. В режиме «Невидимка» история не записывается.</small>
    {!data.games.length&&<p className="muted">Нет доступных сеансов.</p>}
    {data.games.map(g=><article key={g.at}><div className="pc-author"><Gamepad2/></div>
      <div><div className="row wrap"><strong>{g.name}</strong><span className="spacer"/><b>{Math.floor(g.ms/60000)} мин</b></div>
      <small>Minecraft {g.version} · {date(g.at)}</small>
      <progress value={g.ms} max={Math.max(1,...data.games.map(s=>s.ms))}/></div>
    </article>)}
  </section>
}
