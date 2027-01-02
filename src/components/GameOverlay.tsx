import { useCallback, useEffect, useRef, useState } from 'react'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { ArrowLeft,Check,Clock3,Cpu,Gamepad2,MemoryStick,MessageCircle,Search,Shirt,UserPlus,Users } from 'lucide-react'
import { api,isTauri } from '../lib/ipc'
import type { Account,CosmeticDef,CosmeticsState,Friend,FriendsState,Instance } from '../lib/types'
import { scenes } from '../lib/localArt'
import { PublicAvatar } from './PublicAvatar'
import { FriendChat } from './FriendChat'
import { CosmeticThumb } from './CosmeticThumb'
import { Toasts } from './Toasts'
import './GameOverlay.css'
import { overlayKey } from '../lib/overlayKey'

type Ping={friend:string;nick:string;count:number}
export function ChatNotice({nick,count}:{nick:string;count:number}){
  return <div className="go-ping" role="status"><span className="go-ping-icon"><MessageCircle size={21}/></span>
    <div><strong>{nick}</strong><small>Новые сообщения · {count}</small></div>
    <kbd>Shift + {overlayKey()}</kbd></div>
}
type Metrics={seconds:number;cpu:number;memory:number}
function duration(n:number){
  return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,'0')).join(':')
}

export function GameOverlay({id,close:onClose}:{id:string;close:()=>void}){
  const [leaving,setLeaving]=useState(false)
  const close=useCallback(()=>setLeaving(true),[])
  useEffect(()=>{
    if(!leaving)return
    const timer=setTimeout(onClose,matchMedia('(prefers-reduced-motion: reduce)').matches?0:210)
    return ()=>clearTimeout(timer)
  },[leaving,onClose])
  const preview=!id||!isTauri
  const passive=!preview&&new URLSearchParams(location.search).get('passive')==='1'
  const [inst,setInst]=useState<Instance>()
  const [account,setAccount]=useState<Account>()
  const [stats,update]=useState<Metrics|null>(null)
  const [state,setState]=useState<FriendsState>()
  const initial=id?new URLSearchParams(location.search).get('dialog'):null
  const [dialog,talk]=useState<string|null>(initial)
  const [tab,change]=useState<'friends'|'chat'|'items'>(initial?'chat':'friends')
  const chatting=tab==='chat',wardrobe=tab==='items'
  const [ping,showPing]=useState<Ping>()
  const [read,mark]=useState<Record<string,boolean>>({})
  const drafts=useRef(new Map<string,string>())
  const onRead=useCallback((peer:string)=>{
    if(!preview&&typeof BroadcastChannel!=='undefined'){
      const channel=new BroadcastChannel('hyt-chat-read')
      channel.postMessage(peer)
      channel.close()
    }
    mark(old=>old[peer]?old:{...old,[peer]:true})
    showPing(old=>old?.friend===peer?undefined:old)
  },[preview])
  const receive=useCallback((p:Ping)=>{
    mark(old=>({...old,[p.friend]:false}))
    showPing(p)
  },[])
  useEffect(()=>{
    if(!ping)return
    const t=setTimeout(()=>showPing(undefined),7000)
    return ()=>clearTimeout(t)
  },[ping])
  useEffect(()=>{
    if(preview)return
    const off=getCurrentWebviewWindow().listen<Ping>('game-chat',e=>receive(e.payload))
    return ()=>{void off.then(fn=>fn()).catch(console.error)}
  },[preview,receive])
  const [query,search]=useState('')
  const [notice,notify]=useState('')
  const [working,lock]=useState(false)
  const [items,setItems]=useState<CosmeticDef[]>([])
  const [outfit,equip]=useState<CosmeticsState>()
  const [retry,reload]=useState(0)
  useEffect(()=>{
    let live=true
    const fail=(e:unknown)=>{if(live)notify(String(e))}
    api.instanceList().then(list=>{if(live)setInst(id?list.find(i=>i.id===id):list.find(i=>i.running)??list[0])}).catch(fail)
    api.accountList().then(list=>{if(live)setAccount(list.find(a=>a.active))}).catch(fail)
    const refresh=()=>api.friendsState().then(s=>{if(live)setState(s)}).catch(fail)
    void refresh()
    const timer=setInterval(refresh,5000)
    const off=preview?null:getCurrentWebviewWindow().listen<Metrics>('game-stats',e=>{if(live)update(e.payload)})
    return ()=>{live=false;clearInterval(timer);void off?.then(fn=>fn()).catch(console.error)}
  },[id,preview,retry])
  useEffect(()=>{
    if(!wardrobe||!account||outfit)return
    let live=true
    Promise.all([api.cosmeticsCatalog(),api.cosmeticsGet(account.id)]).then(([catalog,current])=>{
      if(live){setItems(catalog.items);equip(current)}
    }).catch(e=>{if(live)notify(String(e))})
    return ()=>{live=false}
  },[wardrobe,account,outfit,retry])
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.key==='Escape'&&chatting&&dialog){
        e.stopPropagation()
        talk(null)
        return
      }
      if(e.key==='Escape'||(preview&&e.shiftKey&&e.key===overlayKey())){
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown',key,true)
    return ()=>window.removeEventListener('keydown',key,true)
  },[close,chatting,dialog,preview])
  const snap=state?.snapshot
  const friends=snap?.friends??[]
  const chat=chatting?friends.find(f=>f.id===dialog):undefined
  const unread=(f:Friend)=>read[f.id]?0:Math.max(snap?.chat?.unread[f.id]??0,ping?.friend===f.id?ping.count:0)
  const total=friends.reduce((n,f)=>n+unread(f),0)
  function openChat(peer:string){
    talk(peer);change('chat');search('');notify('');showPing(undefined)
  }
  const host=state?.hosted.find(h=>h.instanceId===inst?.id)
  const matches=(s:string)=>s.toLowerCase().includes(query.trim().toLowerCase())
  const rows=friends.filter(f=>matches(f.nick)).sort((a,b)=>unread(b)-unread(a)||Number(b.online)-Number(a.online))
  const owned=items.filter(i=>outfit&&(outfit.owned.includes(i.id)||outfit.items.includes(i.id)||(!i.price&&!i.retired&&!i.plusOnly))&&matches(i.name))
  async function invite(f:Friend){
    if(!host||working||preview)return
    lock(true)
    try{
      setState(await api.friendsInvite({to:f.id,address:host.relay?null:host.address,instanceName:host.instance,mc:host.mc,loader:host.loader}))
      notify('Приглашение отправлено · '+f.nick)
    }catch(e){notify(String(e))}finally{lock(false)}
  }
  async function wear(item:CosmeticDef){
    if(!outfit||!account||working)return
    const on=outfit.items.includes(item.id)
    const next=outfit.items.filter(x=>x!==item.id&&(on||!item.spot||items.find(i=>i.id===x)?.spot!==item.spot))
    if(!on)next.push(item.id)
    if(next.length>10){notify('Можно надеть до 10 предметов');return}
    lock(true)
    try{
      equip(preview?{...outfit,items:next}:await api.cosmeticsSet(account.id,next))
      notify(preview?'Примерка · изменения не сохраняются':'Образ сохранён. Обновление в игре зависит от мода косметики.')
    }catch(e){notify(String(e))}finally{lock(false)}
  }
  return <div className={'go-layer'+(preview?' go-preview':'')+(leaving?' go-exit':'')} style={preview?{backgroundImage:'linear-gradient(#0715178c,#041113cc),url('+scenes[0].url+')'}:undefined}>
    <section className={'go-shell'+(chatting?' go-messaging':'')+(chat?' go-has-chat':'')} aria-label="Игровой оверлей">
      <header><span className="go-brand"><Gamepad2 size={22}/> Hytpotchi</span>
        <nav>{(['friends','chat','items'] as const).map(t=><button key={t} aria-pressed={tab===t} onClick={()=>{change(t);search('');notify('');if(t==='chat'&&chatting)talk(null)}}>
            {t==='items'?<><Shirt/>Гардероб</>:t==='chat'?<><MessageCircle/>Чаты {!!total&&<b>{total}</b>}</>:<><Users/>Друзья <b>{friends.filter(f=>f.online).length}</b></>}</button>)}</nav>
        <button onClick={close}><ArrowLeft size={16}/>{preview?'Закрыть':'В игру'} <kbd>{passive?'Shift + '+overlayKey():'Esc'}</kbd></button></header>
      {ping&&ping.friend!==chat?.id&&<button className="go-incoming" onClick={()=>openChat(ping.friend)}><MessageCircle size={18}/>{ping.nick} · Новое сообщение <b>Открыть</b></button>}
      <div className="go-columns">
        {chatting?<aside className="go-directory">
          <div className="go-dir-title">Диалоги <small>{friends.filter(f=>f.online).length} в сети</small></div>
          <label className="go-search"><Search size={16}/><input disabled={passive} aria-label="Поиск друзей" placeholder="Найти друга" value={query} onChange={e=>search(e.target.value)}/></label>
          {!rows.length&&<p>{state?.error||(!state?'Загружаем…':'Друзей не найдено')}</p>}
          {rows.map(f=><button key={f.id} aria-pressed={chat?.id===f.id} onClick={()=>openChat(f.id)}>
            <span className="go-avatar"><PublicAvatar nick={f.nick} size={36}>{f.nick[0]}</PublicAvatar></span>
            <span>{f.nick}<small className={f.online?'go-online':''}>{f.online?f.host?'Мир открыт':'В сети':'Не в сети'}</small></span>
            {!!unread(f)&&<b>{unread(f)}</b>}
          </button>)}
        </aside>:<aside>
          <div className="go-cover" style={{backgroundImage:'linear-gradient(0deg,#071819f5,transparent 95%),url('+scenes[1].url+')'}}>
            <small>ТЕКУЩАЯ СБОРКА</small><strong>{inst?.name??'Minecraft'}</strong>
            <span>{inst&&[inst.gameVersion,inst.loader||'Vanilla'].join(' · ')}</span>
          </div>
          <div className="go-stats">
            <div><Clock3/>В игре <b>{stats?duration(stats.seconds):'—'}</b></div>
            <div><Cpu/>CPU игры <b>{stats?Math.round(stats.cpu)+' %':'—'}</b></div>
            <div><MemoryStick/>Память <b>{stats?(stats.memory/1024).toFixed(2)+' ГБ':'—'}</b></div>
          </div>
          <div className="go-me"><span className="go-avatar"><PublicAvatar nick={account?.username??'Игрок'} size={36}>{account?.username[0]}</PublicAvatar></span>
            <div><strong>{account?.username??'Игрок'}</strong><small>{preview?'Статистика доступна в игре':host?'Мир открыт для друзей':'Мир не открыт для друзей'}</small></div></div>
        </aside>}
        <section className="go-content">

          {chatting?chat&&!(isTauri&&preview)?<FriendChat readOnly={passive} key={chat.id} inline friend={chat} drafts={drafts.current} onRead={onRead} onClose={()=>talk(null)}/>:
            <div className="go-empty" style={{backgroundImage:`linear-gradient(180deg,#07141c40,#07141cfa 72%),url(${scenes[1].url})`}}><MessageCircle size={42}/><strong>{isTauri&&preview?'Чат доступен в игре':'Выберите друга'}</strong>
              <small>{isTauri&&preview?'В предпросмотре нет доступа к переписке':'История и поле ответа появятся здесь'}</small></div>:<>
          <label className="go-search"><Search size={16}/><input disabled={passive} aria-label="Поиск" placeholder={wardrobe?'Найти предмет':'Найти друга'} value={query} onChange={e=>search(e.target.value)}/></label>
          {notice&&<div className="go-note" role="status">{notice}<button onClick={()=>{notify('');reload(n=>n+1)}}>Обновить</button></div>}
          {wardrobe?<div className="go-items">
            {!owned.length&&<p>{!account?'Войдите в аккаунт':!outfit?'Загружаем гардероб…':'Предметов не найдено'}</p>}
            {owned.map(item=><button key={item.id} disabled={working} aria-pressed={outfit?.items.includes(item.id)} onClick={()=>void wear(item)}>
              <CosmeticThumb item={item} colors={item.parts.map(p=>p.color).slice(0,4)}/>
              {outfit?.items.includes(item.id)&&<Check size={16}/>}<span>{item.name}</span></button>)}
          </div>:<div className="go-friends">
            {!rows.length&&<p>{state?.error||(!state?'Получаем список…':!snap?'Подключите друзей в лаунчере':'Друзей не найдено')}</p>}
            {rows.map(f=><div key={f.id}>
              <span className="go-avatar"><PublicAvatar nick={f.nick} size={38}>{f.nick[0]}</PublicAvatar></span>
              <div><strong>{f.nick}</strong><small className={f.online?'go-online':''}>{f.online?f.host?'Мир открыт':'В сети':'Не в сети'}</small></div>
              {!!unread(f)&&<b>{unread(f)}</b>}
              <button title={'Чат с '+f.nick} disabled={preview&&isTauri} onClick={()=>openChat(f.id)}><MessageCircle/></button>
              <button title={host?'Пригласить '+f.nick:'Сначала откройте мир для сети'} disabled={!host||!f.online||working||preview} onClick={()=>void invite(f)}><UserPlus/></button>
            </div>)}
          </div>}
          </>}
        </section>
      </div>
      <footer><kbd>Shift</kbd> + <kbd>{overlayKey()}</kbd> {passive?'Esc в игре освобождает мышь · Ввод текста в оконном режиме':preview?'В игре открывает оверлей':'Показать или скрыть'}{!isTauri&&friends.length>0&&<button className="go-sim" onClick={()=>{const f=friends.find(x=>x.id!==dialog)??friends[0];receive({friend:f.id,nick:f.nick,count:unread(f)+1})}}>Тест уведомления</button>}<span>{preview?'Предпросмотр':inst?.name??'Minecraft'}</span></footer>
    </section>
    {!!id&&<Toasts/>}
  </div>
}
