import {useState} from 'react'
import {ImagePlus,Plus} from 'lucide-react'
import type {Award} from '../../server/skins/src/profile-awards'
import {decodeAvatar} from '../lib/avatarImage'
import {scenes} from '../lib/localArt'
import {api} from '../lib/ipc'
import './AwardStudio.css'

export function AwardMark({item}:{item:Award}){
  return <span className={'aw-mark aw-'+item.kind} style={{color:item.color}} title={item.name} aria-label={item.name}>
    {item.kind==='title'?'✦ '+item.name:item.icon.startsWith('data:image/webp;')?<img src={item.icon} alt={item.name}/>:item.icon}
  </span>
}
export function AwardStudio({account,nick,list,update}:{account:string;nick:string;list:Award[];update:(a:Award[])=>void}){
  const [kind,choose]=useState<Award['kind']>('badge')
  const [name,type]=useState('')
  const [color,tint]=useState('#67edba')
  const [icon,pick]=useState('♛')
  const [busy,work]=useState(false)
  const [error,warn]=useState('')
  const sample={name:name.trim()||(kind==='badge'?'Ваш значок':'Ваш титул'),id:'',color,kind,icon}
  async function upload(f:File){
    work(true);warn('')
    try{
      if(f.size>8388608)throw Error()
      const img=await decodeAvatar(f)
      try{
        const c=document.createElement('canvas')
        c.width=c.height=72
        const k=72/Math.max(img.width,img.height)
        const w=k*img.width,h=k*img.height
        c.getContext('2d')!.drawImage(img,(72-w)/2,(72-h)/2,w,h)
        const data=c.toDataURL('image/webp',.86)
        if(data.length>9000||!data.startsWith('data:image/webp;'))throw Error()
        pick(data)
      }finally{img.close()}
    }catch{warn('Не удалось прочитать картинку. Выберите PNG, JPEG или WebP до 8 МБ.')}finally{work(false)}
  }
  async function create(){
    work(true);warn('')
    try{
      const data=await api.adminCall<{awards:Award[]}>(account,'profile/create',{award:sample})
      update(data.awards);type('')
    }catch(e){warn((e as Error).message)}finally{work(false)}
  }
  return <div className="aw-studio">
    <div className="aw-preview" style={{backgroundImage:'linear-gradient(#08161d55,#061218ee),url('+scenes[1].url+')'}}>
      <small>ПРЕДПРОСМОТР</small>
      <strong>{nick}{kind==='badge'&&<AwardMark item={sample}/>}</strong>
      {kind==='title'?<AwardMark item={sample}/>:<span>{sample.name}</span>}
    </div>
    <fieldset disabled={busy}>
      <div className="pa-tools">{(['badge','title'] as const).map(k=><button key={k} className={'btn sm '+(k===kind?'primary':'ghost')} onClick={()=>choose(k)}>{k==='badge'?'Значок':'Титул'}</button>)}</div>
      <div className="pa-tools"><input aria-label="Название награды" placeholder={kind==='badge'?'Название значка':'Текст титула'} maxLength={36} value={name} onChange={e=>type(e.target.value)}/>
      <input type="color" aria-label="Цвет награды" value={color} onChange={e=>tint(e.target.value)}/></div>
      {kind==='badge'&&<div className="aw-icons">{['✦','♛','⚡','◆','✿','☾','♜','★'].map(v=><button key={v} style={{color}} aria-pressed={icon===v} onClick={()=>pick(v)}>{v}</button>)}
        <label><ImagePlus size={16}/> Загрузить<input type="file" hidden accept="image/png,image/webp,image/jpeg" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void upload(f)}}/></label></div>}
      <button className="btn primary" disabled={!name.trim()} onClick={()=>void create()}><Plus size={15}/> Создать для выдачи</button>
      {error&&<small role="alert">{error}</small>}
    </fieldset>
    <h4>Каталог · {list.length}</h4>
    <div className="aw-list">{list.map(x=><div key={x.id}><AwardMark item={x}/>{x.kind==='badge'&&x.name}</div>)}</div>
  </div>
}
