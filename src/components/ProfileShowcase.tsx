import { useEffect, useState } from 'react'
import { Camera, Check, Clock3, Eye, Gamepad2, Pencil, Settings2, Star, Trophy, Upload } from 'lucide-react'
import { activeAccount, useStore } from '../store'
import { profileSocial,titles,type ProfileSocial,type WallAction } from '../lib/profileSocial'
import { ProfileWall, RecentGames } from './ProfileSocial'
import { SkinViewer3D } from './SkinViewer3D'
import { CosmeticThumb } from './CosmeticThumb'
import { api, isTauri } from '../lib/ipc'
import { profileBackdrop } from '../lib/profileBackdrops'
import { scenes } from '../lib/localArt'
import { decodeAvatar } from '../lib/avatarImage'
import type { Account, Friend, FriendProfile, ProfileDesign, CosmeticDef } from '../lib/types'
import { PublicAvatar, refreshPhoto } from './PublicAvatar'
import { AvatarEditor } from './AvatarEditor'
import { BadgeMark } from './Badges'
import logo from '../../app-icon.svg'
import './ProfileShowcase.css'
import { ALL_ACHIEVEMENTS } from '../lib/achievements'
import { BADGES } from '../../server/skins/src/profile-badges'
import { giftItems } from '../../server/skins/src/profile-custom'
import { ArtEditor } from './ProfileAdmin'
import { defaults,frameClass,type ProfileArt } from '../../server/skins/src/profile-custom'
import { Collection, SeasonPanel } from './Season'

const blank:ProfileDesign={banner:'lake',frame:'none',status:'',bio:'',pins:[],packs:[]}
const visibility = {all:'Все',friends:'Только друзья',self:'Только я'}
type Privacy = keyof typeof visibility
type Saved = {design?:ProfileDesign;visibility:Privacy}
import './ProfileStudio.css'
import {AwardMark} from './AwardStudio'
import {gradients,plusMotions} from '../../server/skins/src/profile-awards'
import {PlayerStage,StagePicker,Looks,Insignia} from './ProfileLooks'
import {useMemo} from 'react'
const sections=['Профиль','Оформление','Достижения','Сборки','Косметика','Коллекция','Персонаж','Пресеты','Символы']
const frames = {none:'Без рамки',orbit:'Орбита',polar:'Сияние',ember:'Искры'}
const effects = {none:'Без эффекта',stars:'Звездопад',aurora:'Аврора',drift:'Панорама'}
const rarity=(item:CosmeticDef)=>item.plusOnly?'Эксклюзив Plus':item.retired?'Снят с продажи':item.saleUntil?'Лимитированный':'Коллекция'
const duration = (minutes:number) => minutes<60 ? minutes+' мин' : Math.floor(minutes/60)+' ч '+minutes%60+' мин'

async function bannerFrom(file:File) {
  if(file.size>30*1024*1024)throw Error('Выберите баннер до 30 МБ')
  const image=await decodeAvatar(file)
  try {
    const canvas=document.createElement('canvas')
    canvas.width=1440
    canvas.height=384
    const scale=Math.max(canvas.width/image.width,canvas.height/image.height)
    const w=image.width*scale,h=image.height*scale
    canvas.getContext('2d',{alpha:false})!.drawImage(image,(canvas.width-w)/2,(canvas.height-h)/2,w,h)
    for (const q of [.9,.75,.55,.3,.12]) {
      const url=canvas.toDataURL('image/webp',q)
      if(url.length<240000)return url
    }
    throw Error('Выберите менее детальный баннер')
  } finally {image.close()}
}

export function ProfileShowcase({profile:p,owner,friend,status,catalog,onDesign}:{onDesign:(v:ProfileDesign)=>void;profile:FriendProfile;owner?:Account;friend?:Friend;status?:string;catalog:CosmeticDef[]}) {
  const instances=useStore(s=>s.instances)
  const viewer=useStore(activeAccount)
  const toast=useStore(s=>s.toast)
  const admin=useStore(s=>s.admin)
  const [styleDraft,previewStyle]=useState<ProfileArt>()
  const [social,setSocial]=useState<ProfileSocial>()
  const [working,work]=useState(false)
  const [wallError,setWallError]=useState('')
  const [tab,go]=useState('Обзор')
  const [inventory,setInventory]=useState<string[]>([])
  const [inspect,showItem]=useState<CosmeticDef>()
  useEffect(()=>{
    let active=true
    if(viewer)profileSocial(viewer,p.nick,{action:'list'}).then(data=>{
      if(active)setSocial(data)
    }).catch(()=>{if(active)setWallError('Сервер профилей недоступен')})
    if(owner)api.cosmeticsGet(owner.id).then(r=>{
      if(active)setInventory(isTauri?r.owned:[...r.owned,'santa_hat','halo','crown','viking_helmet'])
    }).catch(()=>{if(active)toast('error','Не удалось загрузить коллекцию')})
    return ()=>{active=false}
  },[viewer,p.nick,owner,toast])
  async function run(action:WallAction){
    if(!viewer||working)return false
    work(true)
    try{
      setSocial(await profileSocial(viewer,p.nick,action))
      setWallError('')
      return true
    }catch(e){toast('error',(e as Error).message);return false}
    finally{work(false)}
  }
  const defaultDesign=p.design??{...blank,banner:p.plus?.bg||'lake'}
  const [saved,setSaved]=useState<Saved>({design:defaultDesign,visibility:'all'})
  const worn=useMemo(()=>p.worn.flatMap(id=>catalog.filter(item=>item.id===id)),[p.worn,catalog])
  const [draft,setDraft]=useState(defaultDesign)
  const [access,setAccess]=useState<Privacy>('all')
  const [ready,setReady]=useState(false)
  const [section,switchTo]=useState(0)
  const [slot,focusSlot]=useState(0)
  const [editing,edit]=useState(false)
  const [busy,setBusy]=useState(false)
  const [view,setView]=useState<Privacy>('self')
  const [cache,setCache]=useState(0)
  const [now,tick]=useState(Date.now)
  const [error,setError]=useState('')
  const [retry,again]=useState(0)
  const activity=friend?.online ? friend.activity : null
  const playing=owner ? instances.find(i=>i.running) : undefined
  useEffect(()=>{
    if(!activity?.since && !playing)return
    const id=setInterval(()=>tick(Date.now()),30000)
    return ()=>clearInterval(id)
  },[activity?.since,playing])
  useEffect(()=>{
    if(!owner)return
    let active=true
    setError('')
    api.referral<Saved>(owner.id,'plus/design',{}).then(s=>{
      if(!active)return
      const design=s.design??p.design??{...blank,banner:p.plus?.bg||'lake'}
      setSaved({design,visibility:s.visibility})
      setDraft(design)
      setAccess(s.visibility)
      setReady(true)
    }).catch(()=>{if(active)setError('Настройки профиля недоступны. Проверьте подключение и версию сервера.')})
    void api.avatarCache().then(n=>active&&setCache(n)).catch(()=>{})
    return ()=>{active=false}
  },[owner,p,retry])
  function change(patch:Partial<ProfileDesign>){setDraft(d=>({...d,...patch}))}
  async function save(){
    if(!owner)return
    setBusy(true)
    try {
      const result=await api.referral<Saved>(owner.id,'plus/design',{design:draft,visibility:access})
      setSaved(result)
      setDraft(result.design??draft)
      onDesign(result.design??draft)
      setView('self')
      edit(false)
      refreshPhoto(p.nick)
      toast('success',isTauri?'Профиль сохранён':'Профиль сохранён в этом браузере')
    }catch(e){toast('error',(e as Error).message)}
    finally{setBusy(false)}
  }
  const scene=scenes.find(s=>s.id===draft.banner)
  const legacy=['aurora','night','forest','sunset','nether','end'].includes(draft.banner)
  const url=scene?.url??(draft.banner.startsWith('data:image/webp;base64,')?draft.banner:scenes[0].url)
  const hidden=!!owner && view!=='self' && (access==='self'||(access==='friends'&&view==='all'))
  const start=activity?.since ?? (playing?.lastPlayed?Date.parse(playing.lastPlayed):0)
  const game=activity?.instance??playing?.name
  const [findAward,searchAward]=useState('')
  const [findItem,searchItem]=useState('')
  const custom=styleDraft??social?.art
  const canStyle=!!owner&&viewer?.id===owner.id&&admin?.nick.toLowerCase()===p.nick.toLowerCase()&&(admin.owner||admin.role==='admin')
  const full=canStyle||draft.staffDisplay
  const awards=full?[...new Map([...ALL_ACHIEVEMENTS,...p.achievements].map(a=>[a.id,a])).values()]:p.achievements
  const pins=draft.pins.flatMap(id=>awards.filter(a=>a.id===id))
  function pick<T,>(list:T[],item:T,index:number){
    if(index>=0)return list.filter((_,i)=>i!==index)
    if(list.length<3)return [...list,item]
    return list.map((v,i)=>i===slot?item:v)
  }
  const badge=full&&draft.displayBadge?BADGES.find(b=>b.id===draft.displayBadge)??null:p.mainBadge
  const collection=full&&draft.displayItems?draft.displayItems:social?.collection??[]
  const look=custom?{...custom,color:custom.ink}:social?.look
  const back=draft.useBanner&&!styleDraft?'':look?.back
  const frame=draft.useFrame&&!styleDraft&&(p.plus||full||draft.frame==='none')?draft.frame:custom?frameClass(custom.frame)||'none':frameClass(look?.frame||'')||(p.plus||full?draft.frame:'none')
  async function saveStyle(art:ProfileArt|null){
    if(!canStyle||!owner||busy)return
    setBusy(true)
    try{
      const data=await api.adminCall<{art:ProfileArt|null}>(owner.id,'profile/custom',{art})
      setSocial(s=>s&&{...s,art:data.art})
      if(art&&(draft.useBanner||draft.useFrame||draft.useTitle)){
        const design={...draft,useBanner:false,useFrame:false,useTitle:false}
        const next=await api.referral<Saved>(owner.id,'plus/design',{design,visibility:access})
        setSaved(next)
        setDraft(next.design??design)
      }
      previewStyle(undefined)
      toast('success',art?'Стиль профиля сохранён':'Восстановлено обычное оформление')
    }catch(e){toast('error',(e as Error).message)}finally{setBusy(false)}
  }
  const xp=social?.xp??0
  const level=1+Math.floor(xp/120)
  const awardBadge=social?.awards?.find(a=>a.kind==='badge'&&a.id===draft.awardBadge)
  const awardTitle=social?.awards?.find(a=>a.kind==='title'&&a.id===draft.awardTitle)
  const glow=(p.plus||full)&&draft.nickGlow&&!styleDraft?gradients[draft.nickGlow as keyof typeof gradients]:undefined
  const signature=full&&!styleDraft&&draft.signature?.trim()
  const title=signature?{name:signature}:custom?.title&&(!draft.useTitle||styleDraft)?{name:custom.title}:titles.find(t=>t.id===draft.title&&(full||level>=t.level))
  const selected=draft.showcase??[]
  const showcase=selected.map(id=>catalog.find(c=>c.id===id)).filter((v):v is CosmeticDef=>!!v)
    .map(c=>!isTauri&&c.parts.length&&c.meshes?.length?{...c,meshes:undefined}:c)
  const management=!!owner&&view==='self'
  const overview=editing||tab==='Обзор'
  const slotNames=section===2?draft.pins.map(id=>awards.find(a=>a.id===id)?.name??id):section===4?selected.map(id=>catalog.find(c=>c.id===id)?.name??id):draft.packs.map(x=>x.name)
  const slots=[2,3,4].includes(section)
  return <section className={'pcard fprof-wide '+(editing||styleDraft?'ps-edit ':'')+(overview?'':'pc-subpage')+(custom?' pa-custom'+(custom.round?'':' pa-square'):'')}
    style={custom?{'--pa-a':custom.accent,'--pa-b':custom.end,'--pa-bg':custom.surface,'--pa-light':custom.glow/100,'--pa-y':custom.position+'%','--pa-dim':custom.shade/100,'--pa-radius':custom.round?'50%':'26%'} as React.CSSProperties:undefined}>
    <div className="ps-live">
    <div className={'pc-cover motion-'+(draft.effect||'none')+' sz-'+back}>
      {look?.fx&&<span aria-hidden="true" className={'profile-effect sz-'+look.fx}/>}
      {back?<img src={profileBackdrop(back)} alt=""/>:legacy?<div className={'fprof-head plus-bg-'+draft.banner} style={{height:'100%'}}/>:<img src={url} alt=""/>}
      {owner&&<div className="pc-toolbar">
        <Eye size={15}/>
        <select disabled={!!styleDraft} aria-label="Посмотреть глазами" value={view} onChange={e=>{setView(e.target.value as Privacy);go('Обзор')}}>
          <option value="self">Мой профиль</option><option value="friends">Как друг</option><option value="all">Как гость</option>
        </select>
        {canStyle&&!editing&&view==='self'&&social&&<button className="btn ghost sm" disabled={!ready||busy||working}
          onClick={()=>{go('Обзор');previewStyle(styleDraft?undefined:custom??{...defaults,ink:look?.color||defaults.ink})}}>{styleDraft?'Закрыть':'Свой стиль'}</button>}
        <button className="btn primary sm" disabled={!ready||busy||!!styleDraft} onClick={()=>{if(editing)void save();else{switchTo(0);setView('self');go('Обзор');edit(true)}}}>
          {editing?<Check size={15}/>:<Pencil size={14}/>}{editing?'Сохранить':'Изменить'}
        </button>
      </div>}
    </div>
    <div className="pc-identity">
      <div className={'pc-portrait pc-'+frame}>
        <span className="pc-face">{hidden?p.nick[0]:<PublicAvatar nick={p.nick}>{!isTauri && owner?<img width="100%" src={logo} alt="Hytpotchi"/>:p.nick[0]}</PublicAvatar>}</span>
        {friend&&<span className={'friend-dot '+friend.status}/>}
      </div>
      <div className="pc-name">
        <strong style={{color:look?.color||undefined}} className={p.plus&&!look?.color?'plus-nick':''}><span className={glow?'aw-glow':''} style={glow?{backgroundImage:'linear-gradient(105deg,'+glow[0]+','+glow[1]+','+glow[0]+')'}:custom?.gradient?{backgroundImage:'linear-gradient(100deg,'+custom.ink+','+custom.end+')',backgroundClip:'text',color:'transparent'}:undefined}>{p.nick}</span> {p.plus&&<span className="plus-tag">PLUS</span>} {awardBadge?<AwardMark item={awardBadge}/>:full&&draft.emblem?<img className="pl-emblem" alt={draft.emblemName||"Значок"} title={draft.emblemName} src={draft.emblem}/>:<BadgeMark badge={badge}/>}</strong>

        {awardTitle&&!styleDraft?<AwardMark item={awardTitle}/>:title&&<b className="pc-title" style={signature?{color:draft.signatureColor||'#67edba'}:undefined}>✦ {title.name}</b>}
        <span>{draft.status||p.plus?.caption||status||'Игрок Hytpotchi'}</span>
        {draft.status&&p.plus?.caption&&<small> · {p.plus.caption}</small>}
        {status && (draft.status||p.plus?.caption)&&!game&&<small> · {status}</small>}
      </div>
      {social&&<div className="pc-level" title={xp+' XP · 1 XP за минуту игры'}><b>{level}</b><div><strong>Уровень {level}</strong>
        <progress value={xp%120} max={120}/><small>{xp%120} / 120 XP</small></div></div>}
      {owner&&view==='self'&&<div className="pc-edit-avatar" title="Сменить фото"><Camera size={16}/>Фото<AvatarEditor account={owner}/></div>}
    </div>
    {editing&&<div className="ps-summary">
      <small>ПРЕДПРОСМОТР · {sections[section]}</small>
      {section===6?<PlayerStage design={draft} src={p.skin?.url??null} slim={!!p.skin?.slim} cape={p.cape} cosmetics={worn} height={224}/>:slots?<><div className="ps-slots">{[0,1,2].map(i=>{
        const item=showcase[i]
        return <button key={i} aria-pressed={slotNames.length===3&&slot===i} disabled={i>=slotNames.length} onClick={()=>focusSlot(i)}>
          {section===4&&item?<CosmeticThumb item={item} colors={item.parts.map(p=>p.color).slice(0,4)}/>:section===2&&pins[i]?<i>{pins[i].icon}</i>:section===3&&draft.packs[i]?<img src={scenes[i].url} alt=""/>:<i>+</i>}
          <span>{slotNames[i]||'Место '+(i+1)}</span></button>
      })}</div><small>{slotNames.length===3?'Выберите место, затем новую карточку. Повторный клик в каталоге убирает предмет.':'Выберите до трёх карточек.'}</small></>:
      section===5?<div className="ps-chips">{giftItems.filter(x=>collection.includes(x.id)).map(x=><span key={x.id}>{x.name}</span>)}</div>:
      <p>{draft.bio||'Здесь появится описание профиля'}</p>}
    </div>}
    </div>
    {styleDraft&&canStyle&&<ArtEditor art={styleDraft} busy={busy} change={previewStyle} save={saveStyle} cancel={()=>previewStyle(undefined)}/>}
    {!editing&&!styleDraft&&<nav className="pc-tabs">{['Обзор','Стена','История игр',...management&&social?.season?['Задания','Магазин']:[],...social?.look?['Рейтинг']:[]].map(t=>
      <button key={t} disabled={working} aria-pressed={tab===t} onClick={()=>{go(t);if(t==='Рейтинг')void run({action:'leaders'});if(t==='Задания')void run({action:'list'})}}>{t}{t==='Стена'&&social?' · '+social.posts.length:''}</button>)}</nav>}
    {!editing&&social&&(tab==='Рейтинг'||management&&['Задания','Магазин'].includes(tab))&&<SeasonPanel data={management?social:{...social,season:undefined}} nick={p.nick} run={run} tab={tab} busy={working}/>}
    {wallError&&<div className="pc-note">{wallError} <button className="btn ghost sm" onClick={()=>void run({action:'list'})}>Повторить</button></div>}
    {!overview&&social&&tab==='Стена'&&<ProfileWall data={owner&&!management?{...social,canPost:false,canLike:false,posts:social.posts.map(post=>({...post,canRemove:false}))}:social} own={management} run={run} busy={working}/>}
    {!overview&&social&&tab==='История игр'&&<RecentGames data={owner&&!management&&(view==='all'||!social.share)?{...social,games:[]}:social} own={management} run={run} busy={working}/>}
    {error&&<div className="pc-note">{error} <button className="btn ghost sm" onClick={()=>again(retry+1)}>Повторить</button></div>}
    {editing&&<fieldset className="pc-editor ps-controls" disabled={busy}>
      <nav>{sections.map((s,i)=>(i===5||i===8)&&!canStyle?null:<button key={s} aria-pressed={i===section} onClick={()=>{switchTo(i);focusSlot(0)}}>{s}</button>)}</nav>
      <section key={section} className="ps-pane">
      {section===6&&<div><StagePicker draft={draft} change={change}/></div>}
      {section===7&&owner&&<div><Looks account={owner.id} draft={draft} apply={value=>{setDraft(value);focusSlot(0)}}/></div>}
      {section===8&&canStyle&&<div><Insignia draft={draft} change={change} work={setBusy}/></div>}
      {section===0&&<div>
        {!!social?.awards?.length&&<>
          <b>Мои награды</b>
          <div className="pc-options aw-owned">{social.awards.map(item=>{
            const key=item.kind==='badge'?'awardBadge':'awardTitle'
            const active=draft[key]===item.id
            return <button key={item.id} aria-pressed={active} onClick={()=>change({[key]:active?'':item.id})}>
              <AwardMark item={item}/>{item.kind==='badge'&&item.name}{active?' ✓':''}
            </button>
          })}</div>
          <small>Выберите один значок и один титул. Нажмите повторно, чтобы снять.</small>
        </>}
        <label>Статус<input maxLength={64} value={draft.status} placeholder="Ищу команду для выживания" onChange={e=>change({status:e.target.value})}/></label>
        <label>О себе · {draft.bio.length}/240<textarea rows={3} maxLength={240} value={draft.bio} onChange={e=>change({bio:e.target.value})}/></label>
        <label>Кто видит аватарку<select value={access} onChange={e=>setAccess(e.target.value as Privacy)}>
          {Object.entries(visibility).map(([v,t])=><option key={v} value={v}>{t}</option>)}
        </select></label>
        <small>Баннер, статус, описание и витрина публичны. Ранее сохранённые копии фото могут остаться у других игроков.</small>
        {canStyle&&<><b>Значок у ника</b><div className="pc-options ps-tiles">{[{id:'',icon:p.mainBadge?.icon||'◉',name:'Основной'},{id:'none',icon:'–',name:'Скрыть'},...BADGES].map(b=><button key={b.id} aria-pressed={!awardBadge&&!draft.emblem&&(draft.displayBadge??'')===b.id} onClick={()=>change({displayBadge:b.id,awardBadge:'',emblem:'',emblemName:''})}><i>{b.icon}</i>{b.name}</button>)}</div></>}
        <b>Титул под ником</b>
        <div className="pc-options">{[{id:'',name:'Без титула',level:0},...titles].map(t=><button key={t.id} disabled={!canStyle&&t.level>level} aria-pressed={!awardTitle&&!signature&&!(custom?.title&&!draft.useTitle)&&(draft.title??'')===t.id} onClick={()=>change({title:t.id,useTitle:true,signature:'',awardTitle:''})}>✦ {t.name}{!canStyle&&t.level>level?' · ур. '+t.level:''}</button>)}
        {custom?.title&&<button aria-pressed={!signature&&!draft.useTitle} onClick={()=>change({useTitle:false,signature:'',awardTitle:''})}>✦ {custom.title}</button>}</div>
      </div>}
      {section===1&&<div>
        <b>Баннер</b>
        <div className="pc-scenes">{scenes.map(s=><button key={s.id} aria-pressed={!back&&s.id===draft.banner} onClick={()=>change({banner:s.id,useBanner:true})}><img src={s.url} alt=""/>{s.name}</button>)}</div>
        <label className="pc-upload"><Upload size={15}/> Загрузить свой · 1440 × 384
          <input type="file" accept="image/*,.heic,.tif" hidden onChange={async e=>{
            const file=e.target.files?.[0]
            e.target.value=''
            if(!file)return
            setBusy(true)
            try{change({banner:await bannerFrom(file),useBanner:true})}catch{toast('error','Не удалось открыть баннер. Выберите изображение до 30 МБ.')}finally{setBusy(false)}
          }}/>
        </label>
        {look?.back&&<button className="btn ghost sm" aria-pressed={!draft.useBanner} onClick={()=>change({useBanner:false})}>Фон из активного стиля</button>}
        <b>Рамка <span className="plus-tag">PLUS</span></b>
        {(custom||look?.frame)&&<button className="btn ghost sm" onClick={()=>change({useFrame:false})}>Вернуть рамку из стиля</button>}
        <div className="pc-options ps-tiles">{Object.entries(frames).map(([id,name])=><button key={id} disabled={!canStyle&&!p.plus&&id!=='none'} aria-pressed={frame===id} onClick={()=>change({frame:id,useFrame:true})}><span className={'pc-portrait pc-'+id}><span className="pc-face">{p.nick[0]}</span></span>{name}</button>)}</div>
      </div>}
      {section===2&&<div>
        <b>Достижения · {pins.length}/3</b>
        {canStyle&&<input type="search" placeholder="Поиск по всем достижениям" value={findAward} onChange={e=>searchAward(e.target.value)}/>}
        <div className="pc-options pc-catalog">{awards.filter(a=>!canStyle||[a.name,a.desc].join(' ').toLowerCase().includes(findAward.trim().toLowerCase())).map(a=><button key={a.id} title={a.desc} aria-pressed={draft.pins.includes(a.id)} onClick={()=>change({pins:pick(draft.pins,a.id,draft.pins.indexOf(a.id))})}><i>{a.icon}</i> {a.name}</button>)}</div>
        {!awards.length&&<small>Полученные достижения появятся здесь.</small>}
      </div>}
      {section===3&&<div>
        <b>Любимые сборки · {draft.packs.length}/3</b>
        <div className="pc-options ps-tiles">{instances.map((i,n)=>{
          const on=draft.packs.some(x=>x.name===i.name&&x.version===i.gameVersion)
          return <button key={i.id} aria-pressed={on} onClick={()=>change({packs:pick(draft.packs,{name:i.name,version:i.gameVersion,hours:Math.round(i.playtimeSecs/360)/10},draft.packs.findIndex(x=>x.name===i.name&&x.version===i.gameVersion))})}><img src={scenes[n%3].url} alt=""/>{i.name} · {i.gameVersion}</button>
        })}</div>
        {canStyle&&<>
          {draft.packs.map((pack,i)=><div className="pc-pack-row" key={i}>
            <input aria-label="Название сборки" placeholder="Сборка" maxLength={64} value={pack.name} onChange={e=>change({packs:draft.packs.map((x,j)=>i===j?{...x,name:e.target.value}:x)})}/>
            <input aria-label="Версия" placeholder="Версия" maxLength={32} value={pack.version} onChange={e=>change({packs:draft.packs.map((x,j)=>i===j?{...x,version:e.target.value}:x)})}/>
            <input aria-label="Часы" type="number" min={0} max={99999} value={pack.hours} onChange={e=>change({packs:draft.packs.map((x,j)=>i===j?{...x,hours:Math.max(0,Math.min(99999,Number(e.target.value)))}:x)})}/>
            <button className="btn ghost sm" aria-label="Удалить сборку с витрины" onClick={()=>change({packs:draft.packs.filter((_,j)=>i!==j)})}>×</button>
          </div>)}
          {draft.packs.length<3&&<button className="btn ghost sm" onClick={()=>change({packs:[...draft.packs,{name:'',version:'',hours:0}]})}>+ Добавить вручную</button>}
        </>}
        <small>На витрине видны название, версия и часы игры на момент выбора.</small>
        {!!draft.packs.length&&<button className="btn ghost sm" onClick={()=>change({packs:[]})}>Убрать все сборки</button>}
      </div>}
      {section===1&&<div>
        <b>Переливание ника <span className="plus-tag">PLUS</span></b>
        <div className="pc-options"><button aria-pressed={!draft.nickGlow} onClick={()=>change({nickGlow:''})}>Обычный</button>
          {Object.entries(gradients).map(([id,colors])=><button key={id} disabled={!p.plus&&!full} aria-pressed={draft.nickGlow===id} onClick={()=>change({nickGlow:id})}>
            <strong className="aw-glow" style={{backgroundImage:'linear-gradient(105deg,'+colors[0]+','+colors[1]+','+colors[0]+')'}}>{p.nick}</strong> · {id==='mint'?'Мята':id==='sun'?'Закат':'Сирень'}
          </button>)}</div>
        <b>Анимация баннера</b>
        <div className="pc-options ps-tiles">{Object.entries({...effects,...plusMotions}).map(([id,name])=><button key={id} disabled={id in plusMotions&&!p.plus&&!full} aria-pressed={(draft.effect??'none')===id} onClick={()=>change({effect:id})}><span className={'pc-cover motion-'+id}><img alt="" src={url}/></span>{name}{id in plusMotions&&<span className="plus-tag">PLUS</span>}</button>)}</div>
      </div>}
      {section===4&&<div>
        <b>Витрина косметики · {selected.length}/3</b>
        {canStyle&&<input type="search" placeholder="Поиск по каталогу косметики" value={findItem} onChange={e=>searchItem(e.target.value)}/>}
        <div className="pc-options pc-catalog">{catalog.filter(c=>canStyle?c.name.toLowerCase().includes(findItem.trim().toLowerCase()):inventory.includes(c.id)).map(c=>
          <button key={c.id} title={rarity(c)} aria-pressed={selected.includes(c.id)}
            onClick={()=>change({showcase:pick(selected,c.id,selected.indexOf(c.id))})}><CosmeticThumb item={c} colors={c.parts.map(part=>part.color).slice(0,4)}/>{c.name}</button>)}</div>
        {!canStyle&&!inventory.length&&<small>Выберите предметы после получения косметики.</small>}
        {!!selected.length&&<button className="btn ghost sm" onClick={()=>change({showcase:[]})}>Убрать все предметы</button>}
      </div>}
      {section===5&&canStyle&&<div>
        <b>Коллекция профиля · {collection.length}</b>
        <small>Выбор для витрины не меняет инвентарь и прогресс.</small>
        <div className="pc-options ps-tiles pa-grid">{giftItems.map(x=><button key={x.id} aria-pressed={collection.includes(x.id)} onClick={()=>change({displayItems:collection.includes(x.id)?collection.filter(i=>i!==x.id):[...collection,x.id]})}><span className={'pa-sample sz-'+x.id} style={{backgroundImage:'url('+profileBackdrop(x.id)+')'}}>{x.kind==='frame'&&<span className={'pc-portrait pc-'+frameClass(x.id)}><span className="pc-face">{p.nick[0]}</span></span>}</span>{x.name}</button>)}</div>
        <div className="pc-options"><button onClick={()=>change({displayItems:giftItems.map(x=>x.id)})}>Показать всё</button><button onClick={()=>change({displayItems:undefined})}>Как в инвентаре</button></div>
      </div>}
      </section>
      <footer>
        {isTauri&&<button className="btn ghost sm" onClick={async()=>{
          try{setCache(await api.avatarCache(true));toast('success','Кэш аватарок очищен')}catch{toast('error','Не удалось очистить кэш')}
        }}><Settings2 size={14}/> Очистить кэш фото · {(cache/1048576).toFixed(1)} МБ</button>}
        <span className="spacer"/>
        <button className="btn ghost sm" onClick={()=>{setDraft(saved.design??blank);setAccess(saved.visibility);edit(false)}}>Отмена</button>
        <button className="btn primary sm" onClick={()=>void save()}>Сохранить профиль</button>
      </footer>
    </fieldset>}
    {overview&&!editing&&!styleDraft&&<>
    {social&&<Collection data={{...social,collection}}/>}
    <div className="pc-show">
      {draft.bio&&<div><h4>О себе</h4><p>{draft.bio}</p></div>}
      {game&&view!=='all'&&<div className="pc-playing"><h4><Gamepad2 size={16}/> Сейчас в игре</h4>
        <strong>{game}</strong><small>Minecraft {activity?.mc??playing?.gameVersion} {start>0&&<> · <Clock3 size={12}/> {duration(Math.max(0,Math.floor((now-start)/60000)))}</>}</small>
      </div>}
    </div>
    {!!showcase.length&&<div className="pc-shelf"><h4><Star size={15}/> Витрина косметики · 3D</h4>
      <div>{showcase.map(c=><button key={c.id} className="pc-relic" onClick={()=>showItem(inspect?.id===c.id?undefined:c)} aria-pressed={inspect?.id===c.id}>
        <CosmeticThumb item={c} colors={[...new Set(c.parts.map(part=>part.color))].slice(0,4)}/><span><small>{rarity(c)}</small><strong>{c.name}</strong></span></button>)}</div>
      {inspect&&selected.includes(inspect.id)&&<section className="pc-inspect">
        <button className="btn ghost sm" onClick={()=>showItem(undefined)}>Закрыть 3D</button>
        <SkinViewer3D src={p.skin?.url??null} slim={!!p.skin?.slim} cosmetics={[inspect]} height={310}/>
        <small>{inspect.name} · Потяните, чтобы повернуть</small>
      </section>}
    </div>}
    {!!pins.length&&<div className="pc-shelf"><h4><Trophy size={15}/> Избранные достижения</h4><div>{pins.map(a=><article key={a.id} title={a.desc}><i>{a.icon}</i><strong>{a.name}</strong></article>)}</div></div>}
    {!!draft.packs.length&&<div className="pc-shelf"><h4><Star size={15}/> Любимые сборки</h4><div>{draft.packs.map((a,i)=><article key={i} style={{backgroundImage:'linear-gradient(90deg,#091318ee,#09131888),url('+scenes[i%3].url+')'}}><strong>{a.name}</strong><small>{a.version} · {a.hours} ч</small></article>)}</div></div>}
    </>}
  </section>
}
