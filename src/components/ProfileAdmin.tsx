import { ProfileHistory } from './ProfileHistory'
import {AwardMark,AwardStudio} from './AwardStudio'
import type {Award} from '../../server/skins/src/profile-awards'
import { useEffect,useState } from 'react'
import { Check,Gift,Palette,Search,UserRound,RotateCcw } from 'lucide-react'
import { api } from '../lib/ipc'
import { profileBackdrop } from '../lib/profileBackdrops'
import { scenes } from '../lib/localArt'
import { useStore } from '../store'
import type {Account} from '../lib/types'
import { FriendProfile } from './FriendProfile'
import { defaults,frameClass,giftItems,type ProfileArt } from '../../server/skins/src/profile-custom'
import './ProfileAdmin.css'

const kinds={frame:'Рамки',back:'Фоны',fx:'Эффекты'}
type Recipient={nick:string;uid:string;owned:string[];added:string[]}
export function ProfileAdmin({account,me}:{account:Account;me:string}){
  const [target,set]=useState<Recipient>()
  const [nick,type]=useState(me)
  const [items,pick]=useState<string[]>([])
  const [studio,design]=useState(false)
  const [awards,setAwards]=useState<Award[]>([])
  const catalog=[...giftItems,...awards]
  const [history,showHistory]=useState(false)
  const [remove,revoke]=useState(false)
  const [confirm,review]=useState(false)
  const [busy,work]=useState(false)
  const [error,warn]=useState('')
  const [show,open]=useState(false)
  const toast=useStore(s=>s.toast)
  useEffect(()=>{
    let live=true
    api.adminCall<{awards:Award[]}>(account.id,'profile/catalog',{}).then(d=>{if(live)setAwards(d.awards)}).catch(e=>{if(live)warn(e.message)})
    return ()=>{live=false}
  },[account.id])
  async function submit(name:string,grant=false){
    if(busy)return
    work(true);warn('')
    try{
      const data=await api.adminCall<Recipient>(account.id,grant?remove?'profile/revoke':'profile/grant':'profile/items',
        {nick:name.trim(),...grant?{items,uid:target?.uid}:{}})
      set(data);type(data.nick);pick([]);review(false)
      if(grant)toast('success',data.added.length?(remove?'Снято':'Выдано')+' · '+data.nick+' · '+data.added.join(', '):'Коллекция не изменилась')
    }catch(e){warn((e as Error).message);review(false)}
    finally{work(false)}
  }
  const names=catalog.filter(x=>items.includes(x.id)).map(x=>x.name).join(', ')
  return <section className="pa-wrap">
    <div className="pa-hero" style={{backgroundImage:'linear-gradient(100deg,#071917 10%,#081d1c55),url('+scenes[1].url+')'}}>
      <div><small>ПРОФИЛИ</small><h2>Оформление игроков</h2></div>
      <button className="btn primary" onClick={()=>open(true)}><Palette size={16}/> Мой профиль</button>
    </div>
    {show&&<FriendProfile owner={account} nick={me} onClose={()=>open(false)}/>}
    <div className="pa-tools">{['Выдача','Снятие','История','Создать награду'].map((label,i)=><button key={label} disabled={busy} className={'btn sm '+((studio?3:history?2:Number(remove))===i?'primary':'ghost')} onClick={()=>{design(i===3);showHistory(i===2);revoke(i===1);pick([]);review(false);warn('')}}>{label}</button>)}</div>
    {studio?<AwardStudio account={account.id} nick={me} list={awards} update={v=>{setAwards(v);toast('success','Награда создана. Выберите получателя во вкладке «Выдача».')}}/>:history?<ProfileHistory awards={awards} account={account} target={target?.nick}/>:<>
    <form className="pa-tools" onSubmit={e=>{e.preventDefault();void submit(nick)}}>
      <input value={nick} placeholder="Ник игрока" aria-label="Ник игрока" maxLength={16} disabled={busy} onChange={e=>{type(e.target.value);set(undefined);review(false);pick([])}}/>
      <button className="btn primary" disabled={busy||!nick.trim()}><Search size={16}/> Найти</button>
      <button type="button" className="btn ghost" disabled={busy} onClick={()=>void submit(me)}><UserRound size={15}/> Себе</button>
    </form>
    {error&&<div role="alert">{error}</div>}
    {!target&&<p className="muted">Выберите получателя. {remove?'Снятые предметы исчезнут из коллекции. Активное оформление сбросится.':'Предметы появятся в его коллекции без списания монет.'}</p>}
    {target&&<>
      <div className="pa-tools"><strong>{target.nick}</strong><small>В коллекции · {catalog.filter(x=>target.owned.includes(x.id)).length} из {catalog.length}</small>
        <button className="btn ghost sm" disabled={busy||confirm} onClick={()=>pick(items.length?[]:catalog.filter(x=>target.owned.includes(x.id)===remove).map(x=>x.id))}>{items.length?'Снять выбор':remove?'Выбрать все имеющиеся':'Выбрать недостающие'}</button>
      </div>
      {Object.entries({badge:"Значки",title:"Титулы",...kinds}).map(([kind,label])=>catalog.some(x=>x.kind===kind)&&<div key={kind}><h4>{label}</h4>
        <div className="pa-grid">{catalog.filter(x=>x.kind===kind).map(x=>{
          const owned=target.owned.includes(x.id),selected=items.includes(x.id)
          return <button key={x.id} aria-pressed={selected} disabled={busy||confirm||owned!==remove} onClick={()=>pick(selected?items.filter(i=>i!==x.id):[...items,x.id])}>
            {'icon' in x?<span className="pa-sample aw-sample"><AwardMark item={x}/></span>:<span className={'pa-sample sz-'+(kind==='frame'?'base':x.id)} style={{backgroundImage:'url('+profileBackdrop(x.id,kind==='frame'?0:1)+')'}}>
              {kind==='frame'&&<span className={'pc-portrait pc-'+frameClass(x.id)}><span className="pc-face">{target.nick[0]}</span></span>}
            </span>}
            <strong>{x.name}{(owned||selected)&&<Check size={14}/>}</strong>
            <small>{selected?'Выбрано':owned!==remove?owned?'Уже есть':'Нет в коллекции':'Выбрать'}</small>
          </button>
        })}</div></div>)}
      <footer className="pa-tools">
        {confirm?<><span>{remove?'Снять у игрока':'Выдать игроку'} <strong>{target.nick}</strong> · {names}</span>
          <button className="btn ghost sm" disabled={busy} onClick={()=>review(false)}>Отмена</button>
          <button className="btn primary" disabled={busy} onClick={()=>void submit(target.nick,true)}>Подтвердить</button></>:
          <><span>Получатель · <strong>{target.nick}</strong></span><button className="btn primary" disabled={!items.length||busy} onClick={()=>review(true)}><Gift size={16}/> {remove?'Снять':'Выдать'} · {items.length}</button></>}
      </footer>
    </>}
    </>}
  </section>
}

export function ArtEditor({art,change,save,cancel,busy}:{art:ProfileArt;change:(v:ProfileArt)=>void;save:(v:ProfileArt|null)=>void;cancel:()=>void;busy:boolean}){
  const patch=(v:Partial<ProfileArt>)=>change({...art,...v})
  return <fieldset className="pc-editor pa-editor" disabled={busy}>
    <div><b>Свой стиль</b>
      <label>Титул<input placeholder="Свой текст под ником" value={art.title} maxLength={48} onChange={e=>patch({title:e.target.value})}/></label>

      <div className="pa-colors">{([['ink','Ник'],['end','Переход'],['accent','Акцент'],['surface','Фон']] as const).map(([k,label])=>
        <label key={k}><input type="color" value={art[k]} onChange={e=>patch({[k]:e.target.value})}/>{label}</label>)}</div>
      <div className="pc-options"><button aria-pressed={art.gradient} onClick={()=>patch({gradient:!art.gradient})}>Градиент ника</button>
        <button aria-pressed={!art.round} onClick={()=>patch({round:!art.round})}>Скруглённый квадрат</button></div>
    </div>
    <div>{(['frame','back','fx'] as const).map(k=><section key={k}><b>{kinds[k]}</b>
      <div className="pc-options ps-tiles pa-grid">
        {[{id:'',name:k==='back'?'Мой баннер':'Без оформления'},...k==='frame'?[{id:'custom',name:'Цвета профиля'}]:[],...giftItems.filter(i=>i.kind===k)].map(x=>
          <button key={x.id} aria-pressed={art[k]===x.id} onClick={()=>patch({[k]:x.id})}>
            <span className={'pa-sample sz-'+x.id} style={{backgroundImage:'url('+profileBackdrop(x.id,x.id?1:0)+')'}}>
              {k==='frame'&&<span className={'pc-portrait pc-'+(frameClass(x.id)||'none')}><span className="pc-face">H</span></span>}
            </span>{x.name}
          </button>)}
      </div></section>)}
      {([['position','Положение баннера'],['shade','Затемнение'],['glow','Свечение рамки']] as const).map(([k,label])=>
        <label key={k}>{label} · {art[k]}%<input type="range" min={0} max={k==='shade'?80:100} value={art[k]} onChange={e=>patch({[k]:Number(e.target.value)})}/></label>)}
    </div>
    <footer><button className="btn primary sm" onClick={()=>save(art)}>Сохранить стиль</button>
      <button className="btn ghost sm" onClick={cancel}>Отмена</button>
      <button className="btn ghost sm" onClick={()=>change({...defaults})}><RotateCcw size={14}/> Сбросить цвета и стиль</button>
      <button className="btn ghost sm" onClick={()=>save(null)}>Отключить свой стиль</button>
      <small>Загрузить свой баннер и изменить витрину можно через «Изменить». Сохранение применит выбранные здесь рамку, фон и титул.</small></footer>
  </fieldset>
}
