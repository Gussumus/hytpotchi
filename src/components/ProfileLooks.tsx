import {useState} from 'react'
import {ImagePlus,Trash2,Plus,PersonStanding,Footprints,Rabbit,Plane,Music2,ArrowDown} from 'lucide-react'
import type {ProfileDesign} from '../lib/types'
import {decodeAvatar} from '../lib/avatarImage'
import {scenes} from '../lib/localArt'
import {SkinViewer3D} from './SkinViewer3D'
import './ProfileLooks.css'

type Edit={draft:ProfileDesign;change:(patch:Partial<ProfileDesign>)=>void}
const poses=[
  ['idle','Стоять',PersonStanding],['walk','Ходьба',Footprints],['run','Бег',Rabbit],
  ['crouch','Присесть',ArrowDown],['fly','Полёт',Plane],['dance','Танец',Music2]
] as const
const sceneFor=(id?:string)=>scenes.find(s=>s.id===id)??scenes[1]
export function PlayerStage({design,...props}:{design?:ProfileDesign}&React.ComponentProps<typeof SkinViewer3D>){
  const scene=sceneFor(design?.stage)
  return <section className="pl-stage" style={{backgroundImage:'linear-gradient(180deg,#06111c26,#051019a8 72%,#06131bf5),url('+scene.url+')'}}>
    <span className="pl-label">3D · {scene.name}</span>
    <SkinViewer3D {...props} emote={design?.pose??'idle'}/>
    <small>↔ Потяните, чтобы повернуть</small>
  </section>
}

export function StagePicker({draft,change}:Edit){
  return <>
    <b>Поза персонажа</b>
    <div className="pc-options pl-poses">{poses.map(([id,label,Icon])=>
      <button key={id} aria-pressed={(draft.pose??'idle')===id} onClick={()=>change({pose:id})}><Icon size={22}/>{label}</button>)}</div>
    <b>Сцена</b>
    <div className="pc-scenes">{scenes.map(scene=><button key={scene.id} aria-pressed={sceneFor(draft.stage).id===scene.id} onClick={()=>change({stage:scene.id as ProfileDesign['stage']})}><img src={scene.url} alt=""/>{scene.name}</button>)}</div>
    <small>В профиле видны текущий скин, плащ и надетая косметика.</small>
  </>
}

export function Insignia({draft,change,work}:Edit&{work:(busy:boolean)=>void}){
  const [error,warn]=useState('')
  async function upload(file:File){
    work(true);warn('')
    try{
      if(file.size>8*1024*1024)throw Error()
      const img=await decodeAvatar(file)
      try{
        const canvas=document.createElement('canvas')
        canvas.width=canvas.height=128
        const scale=128/Math.max(img.width,img.height)
        const w=img.width*scale,h=img.height*scale
        canvas.getContext('2d')!.drawImage(img,(128-w)/2,(128-h)/2,w,h)
        for(const quality of [.95,.75,.45]){
          const emblem=canvas.toDataURL('image/webp',quality)
          if(emblem.startsWith('data:image/webp;')&&emblem.length<=24000){
            change({emblem,awardBadge:'',emblemName:draft.emblemName||file.name.replace(/\.[^.]+$/,'').slice(0,32)})
            return
          }
        }
        throw Error()
      }finally{img.close()}
    }catch{warn('Не удалось загрузить значок. Выберите PNG, JPEG или WebP до 8 МБ.')}finally{work(false)}
  }
  return <section className="pl-insignia">
    <b>Авторский значок</b>
    <label className="pc-upload">{draft.emblem?<img src={draft.emblem} alt="Ваш значок"/>:<ImagePlus size={24}/>}
      {draft.emblem?'Заменить картинку':'Добавить картинку'}<input hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{
        const f=e.target.files?.[0];e.target.value='';if(f)void upload(f)
      }}/></label>
    {error&&<small role="alert">{error}</small>}
    {draft.emblem&&<><input aria-label="Название значка" placeholder="Название значка" maxLength={32} value={draft.emblemName??''} onChange={e=>change({emblemName:e.target.value})}/>
      <button className="btn ghost sm" onClick={()=>change({emblem:'',emblemName:''})}>Убрать картинку</button></>}
    <b>Свой титул</b>
    <div><input maxLength={48} aria-label="Свой титул" placeholder="Например, Хранитель миров" value={draft.signature??''} onChange={e=>change({signature:e.target.value,awardTitle:''})}/>
      <input type="color" aria-label="Цвет титула" value={draft.signatureColor||'#67edba'} onChange={e=>change({signatureColor:e.target.value})}/></div>
    <small>Только для вашего профиля. Выбор стандартного значка или титула заменит авторский.</small>
  </section>
}

type Preset={name:string;design:ProfileDesign}
export function Looks({draft,account,apply}:{draft:ProfileDesign;account:string;apply:(value:ProfileDesign)=>void}){
  const key='profile.looks.v1.'+account
  const [list,set]=useState<Preset[]>(()=>{
    try{return JSON.parse(localStorage.getItem(key)||'[]')}catch{return []}
  })
  const [name,type]=useState('')
  const [pending,confirmDelete]=useState('')
  const [message,notify]=useState('')
  function store(next:Preset[]){
    try{localStorage.setItem(key,JSON.stringify(next));set(next);type('');notify('Список обновлён')}
    catch{notify('Недостаточно места. Удалите один из пресетов.')}
  }
  return <>
    <b>Мои пресеты · {list.length}/6</b>
    <small>Сохраните текущее оформление на этом устройстве. Фото, приватность и настройки «Своего стиля» остаются общими.</small>
    <div className="pl-new"><input aria-label="Название пресета" placeholder="Название образа" maxLength={30} value={name} onChange={e=>type(e.target.value)}/>
      <button className="btn primary sm" disabled={list.length>=6||!name.trim()||list.some(x=>x.name===name.trim())} onClick={()=>store([...list,{name:name.trim(),design:draft}])}><Plus size={15}/> Создать</button></div>
    <div className="pl-list">{list.map(({name,design:d},i)=><article key={name}>
      <button onClick={()=>{apply(d);notify('Примерка · '+name+'. Нажмите «Сохранить профиль», чтобы применить.')}}>
        <img src={d.banner.startsWith('data:image/webp;')?d.banner:sceneFor(d.banner).url} alt=""/>
        <strong>{d.emblem&&<img src={d.emblem} alt=""/>}{name}</strong>
        <small>{poses.find(p=>p[0]===d.pose)?.[1]??'Стоять'} · {sceneFor(d.stage).name}</small>
      </button>
      <button aria-label={'Удалить пресет '+name} onClick={()=>confirmDelete(name)}><Trash2 size={14}/></button>
      {pending===name&&<div className="pc-options"><button onClick={()=>{store(list.filter((_,j)=>i!==j));confirmDelete('')}}>Удалить</button><button onClick={()=>confirmDelete('')}>Отмена</button></div>}
    </article>)}</div>
    <small role="status">{message}</small>
  </>
}
