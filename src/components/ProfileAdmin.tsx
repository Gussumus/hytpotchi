import { useState } from 'react'
import { Check,Gift,Palette,Search,UserRound,RotateCcw } from 'lucide-react'
import { api } from '../lib/ipc'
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
  const [confirm,review]=useState(false)
  const [busy,work]=useState(false)
  const [error,warn]=useState('')
  const [show,open]=useState(false)
  const toast=useStore(s=>s.toast)
  async function submit(name:string,grant=false){
    if(busy)return
    work(true);warn('')
    try{
      const data=await api.adminCall<Recipient>(account.id,grant?'profile/grant':'profile/items',
        {nick:name.trim(),...grant?{items,uid:target?.uid}:{}})
      set(data);type(data.nick);pick([]);review(false)
      if(grant)toast('success',data.added.length?data.nick+' · '+data.added.join(', '):'Все выбранные предметы уже есть')
    }catch(e){warn((e as Error).message);review(false)}
    finally{work(false)}
  }
  const names=giftItems.filter(x=>items.includes(x.id)).map(x=>x.name).join(', ')
  return <section className="pa-wrap">
    <div className="pa-hero" style={{backgroundImage:'linear-gradient(100deg,#071917 10%,#081d1c55),url('+scenes[1].url+')'}}>
      <div><small>ПРОФИЛИ</small><h2>Оформление игроков</h2></div>
      <button className="btn primary" onClick={()=>open(true)}><Palette size={16}/> Мой профиль</button>
    </div>
    {show&&<FriendProfile owner={account} nick={me} onClose={()=>open(false)}/>}
    <form className="pa-tools" onSubmit={e=>{e.preventDefault();void submit(nick)}}>
      <input value={nick} placeholder="Ник игрока" aria-label="Ник игрока" maxLength={16} disabled={busy} onChange={e=>{type(e.target.value);set(undefined);review(false);pick([])}}/>
      <button className="btn primary" disabled={busy||!nick.trim()}><Search size={16}/> Найти</button>
      <button type="button" className="btn ghost" disabled={busy} onClick={()=>void submit(me)}><UserRound size={15}/> Себе</button>
    </form>
    {error&&<div role="alert">{error}</div>}
    {!target&&<p className="muted">Выберите получателя. Предметы появятся в его коллекции без списания монет.</p>}
    {target&&<>
      <div className="pa-tools"><strong>{target.nick}</strong><small>В коллекции · {giftItems.filter(x=>target.owned.includes(x.id)).length} из {giftItems.length}</small>
        <button className="btn ghost sm" disabled={busy||confirm} onClick={()=>pick(items.length?[]:giftItems.filter(x=>!target.owned.includes(x.id)).map(x=>x.id))}>{items.length?'Снять выбор':'Выбрать недостающие'}</button>
      </div>
      {Object.entries(kinds).map(([kind,label])=><div key={kind}><h4>{label}</h4>
        <div className="pa-grid">{giftItems.filter(x=>x.kind===kind).map(x=>{
          const owned=target.owned.includes(x.id),selected=items.includes(x.id)
          return <button key={x.id} aria-pressed={selected} disabled={busy||confirm||owned} onClick={()=>pick(selected?items.filter(i=>i!==x.id):[...items,x.id])}>
            <span className={'pa-sample sz-'+(kind==='frame'?'base':x.id)} style={{backgroundImage:'url('+scenes[kind==='frame'?0:x.id==='rose'?2:1].url+')'}}>
              {kind==='frame'&&<span className={'pc-portrait pc-'+frameClass(x.id)}><span className="pc-face">{target.nick[0]}</span></span>}
            </span>
            <strong>{x.name}{(owned||selected)&&<Check size={14}/>}</strong>
            <small>{owned?'Уже есть':selected?'Выбрано':'Выбрать'}</small>
          </button>
        })}</div></div>)}
      <footer className="pa-tools">
        {confirm?<><span>Выдать игроку <strong>{target.nick}</strong> · {names}</span>
          <button className="btn ghost sm" disabled={busy} onClick={()=>review(false)}>Отмена</button>
          <button className="btn primary" disabled={busy} onClick={()=>void submit(target.nick,true)}>Подтвердить</button></>:
          <><span>Получатель · <strong>{target.nick}</strong></span><button className="btn primary" disabled={!items.length||busy} onClick={()=>review(true)}><Gift size={16}/> Выдать · {items.length}</button></>}
      </footer>
    </>}
  </section>
}

export function ArtEditor({art,change,save,cancel,busy}:{art:ProfileArt;change:(v:ProfileArt)=>void;save:(v:ProfileArt|null)=>void;cancel:()=>void;busy:boolean}){
  const patch=(v:Partial<ProfileArt>)=>change({...art,...v})
  return <fieldset className="pc-editor pa-editor" disabled={busy}>
    <div><b>Свой стиль</b>
      <label>Титул<input placeholder="Свой текст под ником" value={art.title} maxLength={48} onChange={e=>patch({title:e.target.value})}/></label>
      <label>Музыкальный статус<input placeholder="Исполнитель — трек" value={art.song} maxLength={68} onChange={e=>patch({song:e.target.value})}/></label>
      <div className="pa-colors">{([['ink','Ник'],['end','Переход'],['accent','Акцент'],['surface','Фон']] as const).map(([k,label])=>
        <label key={k}><input type="color" value={art[k]} onChange={e=>patch({[k]:e.target.value})}/>{label}</label>)}</div>
      <div className="pc-options"><button aria-pressed={art.gradient} onClick={()=>patch({gradient:!art.gradient})}>Градиент ника</button>
        <button aria-pressed={!art.round} onClick={()=>patch({round:!art.round})}>Скруглённый квадрат</button></div>
    </div>
    <div>{(['frame','back','fx'] as const).map(k=><label key={k}>{kinds[k]}
      <select value={art[k]} onChange={e=>patch({[k]:e.target.value})}>
        <option value="">{k==='back'?'Мой баннер':'Без оформления'}</option>
        {k==='frame'&&<option value="custom">В цветах профиля</option>}
        {giftItems.filter(i=>i.kind===k).map(i=><option key={i.id} value={i.id}>{i.name}</option>)}
      </select></label>)}
      {([['position','Положение баннера'],['shade','Затемнение'],['glow','Свечение рамки']] as const).map(([k,label])=>
        <label key={k}>{label} · {art[k]}%<input type="range" min={0} max={k==='shade'?80:100} value={art[k]} onChange={e=>patch({[k]:Number(e.target.value)})}/></label>)}
    </div>
    <footer><button className="btn primary sm" onClick={()=>save(art)}>Сохранить стиль</button>
      <button className="btn ghost sm" onClick={cancel}>Отмена</button>
      <button className="btn ghost sm" onClick={()=>change({...defaults})}><RotateCcw size={14}/> Сбросить цвета и стиль</button>
      <button className="btn ghost sm" onClick={()=>save(null)}>Отключить свой стиль</button>
      <small>Загрузить свой баннер и изменить витрину можно через «Изменить». Личный стиль имеет приоритет над магазином.</small></footer>
  </fieldset>
}
