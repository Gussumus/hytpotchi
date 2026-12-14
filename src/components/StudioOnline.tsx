import {useEffect,useState} from 'react'
import {api,openExternal,on,isTauri} from '../lib/ipc'
import type {Instance,StudioProject} from '../lib/types'
import {rememberTab,useStore} from '../store'
import './StudioAdvanced.css'

type Pack={id:string;owner:string;nick:string;name:string;description:string;version:string;digest:string;size:number;rating:number;count:number;time:number}
type Release=Pack&{state:string;price:number;reason?:string;report:string;url?:string}
type Profile={nick:string;score:number;bio:string;pro:boolean}
type Data={admin:boolean;profile:Profile;profiles:Record<string,Profile>;me:string;catalog:Pack[];mine:Release[];review:Release[];base:number|null;rate:number}
const states:Record<string,string>={review:'На проверке',quote:'Цена утверждена',pending:'Ожидает оплаты',live:'Опубликовано',previous:'Прошлая версия',blocked:'Заблокировано',rejected:'Отклонено',withdrawn:'Снято'}
const size=(n:number)=>(n/1048576).toFixed(2)+' МиБ'

export function StudioOnline({inst,project,view}:{inst?:Instance;project?:StudioProject;view?:'catalog'|'review'}){
 const navigate=useStore(s=>s.setScreen)
 const openCatalog=()=>{rememberTab('hyt.catalogSource','community');navigate('content')}
 const openReview=()=>{rememberTab('hyt.adminTab','creator');navigate('admin')}
 const refresh=useStore(s=>s.refreshInstances)
 type Progress={job:string;stage:string;done:number;total:number}
 const [progress,track]=useState<Progress>()
 const [snapshot,describeSnapshot]=useState('')
 const [cached,cache]=useState(false)
 const [pausing,pause]=useState(false)
 const [stopped,stop]=useState('')
 useEffect(()=>on<Progress>('creator-progress',event=>track(old=>old?.job===event.job?event:old)),[])
 useEffect(()=>{
   let active=true
   cache(false);describeSnapshot('')
   if(inst)void api.creatorPack('cached',inst.id).then(r=>{if(active){cache(!!r.cached);describeSnapshot(r.metadata?r.metadata.name+' · '+r.metadata.version:'')}}).catch(()=>{})
   return ()=>{active=false}
 },[inst?.id])
 async function transfer(action:'upload'|'resume'|'install',id:string,total?:number){
   track({job:'creator-'+id,done:0,total:0,stage:action==='upload'?'Экспорт сборки':'Проверка частей'})
   pause(false)
   try{
     const result=await api.creatorPack(action,id,total)
     if(result.paused){stop(id);notify('На паузе. Принятые части сохранены.')}
     else stop('')
     return result
   }finally{
     track(undefined)
     if(action!=='install')await api.creatorPack('cached',id).then(r=>{cache(!!r.cached);describeSnapshot(r.metadata?r.metadata.name+' · '+r.metadata.version:'')}).catch(()=>{})
   }
 }
 const [data,set]=useState<Data>()
 const [error,warn]=useState('')
 const [busy,lock]=useState(false)
 const [page,show]=useState(view==='review'?'Модерация':!view&&inst?'Публикации':'Каталог')
 const [bio,describe]=useState('')
 const [search,filter]=useState('')
 const [sort,order]=useState('new')
 const [rights,allow]=useState(false)
 const [previous,update]=useState('')
 const [notice,notify]=useState('')
 const [selected,select]=useState('')
 async function load(){
   const value=await api.creator<Data>({action:'list'})
   set(value);describe(value.profile.bio)
 }
 async function run(action:()=>Promise<void>){
   warn('');notify('');lock(true)
   try{await action();await load()}
   catch(e){warn((e as Error).message);if(data)await load().catch(()=>{})}
   finally{lock(false)}
 }
 useEffect(()=>{void run(async()=>{})},[])
 const send=(body:Record<string,unknown>)=>run(async()=>{
   const r=await api.creator<{url?:string;state?:string}>(body)
   if(r.url&&body.action==='pay'&&r.url.startsWith('https://'))await openExternal(r.url)
   notify(r.state?states[r.state]:'Сохранено')
 })
 async function submit(resume=false){
   if(!inst||!project||!rights)return
   const {digest,paused,metadata}=await transfer(resume?'resume':'upload',inst.id)
   if(paused)return
   if(!digest)throw Error('Сервер не подтвердил сборку архива')
   const result=await api.creator<{existing?:boolean;state:string;reason?:string}>({action:'submit',name:metadata?.name??inst.name,version:metadata?.version??project.version,description:metadata?.description??project.description,digest,rights,previous})
   if(result.existing){
     notify('Заявка уже существует · '+states[result.state]+(result.reason?' · '+result.reason:''))
     return
   }
   await api.creatorPack('finish',inst.id,undefined,digest).then(()=>cache(false)).catch(()=>warn('Не удалось очистить сохранённую копию архива'))
   allow(false);show('Публикации');notify('Архив отправлен на проверку')
 }
 const list=data?.catalog.filter(p=>(!selected||p.owner===selected)&&[p.name,p.nick,p.description].join(' ').toLowerCase().includes(search.toLowerCase()))
   .sort((a,b)=>sort==='new'?b.time-a.time:b.rating-a.rating)
 return <section className="sa-panel">
   <div className="sa-line"><strong>{view==='review'?'Заявки на сборки':view==='catalog'?'Сборки сообщества':'Creator Market'}</strong>
     <button className="btn ghost sm" disabled={busy} onClick={()=>void run(async()=>{})}>Обновить</button>
     {busy&&!progress&&'Подключение…'}
   </div>
   {!isTauri&&<p>Демо · передача 96 МиБ имитируется в браузере. Прогресс сохранится после обновления страницы. Файлы и деньги не отправляются.</p>}
   {progress&&<section className="sa-panel" aria-live="polite">
     <strong>{progress.stage}</strong>
     {progress.total>0&&<>
       <progress style={{width:'100%'}} value={progress.done} max={progress.total}/>
       <span>{size(progress.done)} из {size(progress.total)} · {Math.floor(progress.done*100/progress.total)}%</span>
       {progress.done<progress.total&&<button className="btn ghost sm" disabled={pausing} onClick={async()=>{
         pause(true)
         try{await api.packPause(progress.job,true)}catch{pause(false)}
       }}>{pausing?'Пауза после текущей части…':'Пауза'}</button>}
     </>}
   </section>}
   {error&&<p role="alert">{error}</p>}
   {notice&&<p>{notice}</p>}
   {data&&<fieldset disabled={busy}>
     {!view&&<div className="sa-line">
       {['Каталог','Профиль','Публикации',...(data.admin?['Модерация']:[])].map(p=>
         <button className={'btn sm '+(page===p?'primary':'ghost')} key={p} onClick={()=>show(p)}>{p}</button>)}
     </div>}
     {page==='Каталог'&&<>
       <div className="sa-line">
         <input value={search} onChange={e=>filter(e.target.value)} placeholder="Сборка или автор"/>
         <select value={sort} onChange={e=>order(e.target.value)}><option value="new">Новинки</option><option value="rating">По оценкам</option></select>
         {selected&&<button className="btn ghost sm" onClick={()=>select('')}>Все авторы</button>}
       </div>
       {selected&&<p>{data.profiles[selected]?.bio}</p>}
       {!list?.length&&<p>Публикаций пока нет</p>}
       {list?.map(p=><article key={p.id} className="sa-panel">
         <h3>{p.name} · {p.version}</h3>
         <div className="sa-line">
           <button className="btn ghost sm" onClick={()=>select(p.owner)}>{p.nick} {data.profiles[p.owner]?.pro?'· Pro':(data.profiles[p.owner]?.score??0)>=40?'· Проверенный':''}</button>
           <span>★ {p.rating.toFixed(1)} ({p.count}) · Архив {size(p.size)}</span>
         </div>
         <p>{p.description}</p>
         <div className="sa-line">
           <button className="btn primary sm" onClick={()=>void run(async()=>{
             const r=await transfer('install',p.digest,p.size)
             if(r.paused)return
             await refresh();notify('Установлена отдельная сборка «'+r.name+'»')
           })}>{stopped===p.digest?'Продолжить скачивание':'Установить бесплатно'}</button>
           {p.owner!==data.me&&[1,2,3,4,5].map(stars=><button className="btn ghost sm" key={stars} onClick={()=>void send({action:'vote',id:p.id,stars})}>{stars}★</button>)}
         </div>
       </article>)}
     </>}
     {page==='Профиль'&&<>
       <h3>{data.profile.nick} · {data.profile.score}/100 {data.profile.pro?'· Pro Creator':''}</h3>
       <label>Об авторе<textarea maxLength={500} value={bio} onChange={e=>describe(e.target.value)}/></label>
       <button className="btn ghost sm" onClick={()=>void send({action:'profile',bio})}>Сохранить профиль</button>
     </>}
     {page==='Публикации'&&<>
       <p>Отправьте сборку на проверку. После одобрения подтвердите цену и оплатите публикацию. Одобренные обновления появляются сразу и бесплатно.</p>
       <div className="sa-line">
         {data.admin&&<button className="btn ghost sm" onClick={openReview}>Админ → Заявки на сборки ({data.review.filter(r=>r.state==='review').length})</button>}
         <button className="btn ghost sm" onClick={openCatalog}>Каталог → Сборки сообщества</button>
       </div>
       {inst&&project?<section className="sa-panel">
         <h3>{inst.name} · {project.version}</h3>
         <select value={previous} onChange={e=>update(e.target.value)}>
           <option value="">Новая публикация</option>
           {data.mine.filter(p=>p.state==='live').map(p=><option key={p.id} value={p.id}>Обновить {p.name} бесплатно</option>)}
         </select>
         <p>{previous?'Обновление бесплатно':data.base?'Предварительно от '+data.base+' ₽ + '+data.rate+' ₽ за МБ. Цена подтверждается отдельно.':'Тариф пока не задан'}</p>
         <label><input type="checkbox" checked={rights} onChange={e=>allow(e.target.checked)}/> Проверил содержимое .mrpack, включая конфиги и скрипты. Личных данных нет, права на распространение есть.</label>
         <p>До 512 МиБ · части по 3 МиБ. После паузы или сбоя можно продолжить с сохранённой копии.</p>
         {cached&&<>
           <p>Есть незавершённая загрузка {snapshot}. Изменения после экспорта в неё не войдут.</p>
           <button className="btn primary sm" disabled={!rights||!data.base} onClick={()=>void run(()=>submit(true))}>Продолжить загрузку</button>
         </>}
         <button className={'btn sm '+(cached?'ghost':'primary')} disabled={!rights||!data.base} onClick={()=>{
           if(!cached||confirm('Заменить сохранённую копию новым экспортом?'))void run(()=>submit())
         }}>{cached?'Начать новый экспорт':'Загрузить .mrpack на проверку'}</button>
       </section>:<p>Для отправки откройте нужный проект в продвинутом режиме.</p>}
       {data.mine.map(r=><article className="sa-panel" key={r.id}>
         <strong>{r.name} · {r.version} · {states[r.state]}</strong>
         {r.state==='review'&&<p>Заявка отправлена. Дождитесь решения владельца.</p>}
         {r.state==='quote'&&<p>Одобрено. После оплаты сборку увидят игроки.</p>}
         {r.state==='live'&&<button className="btn ghost sm" onClick={openCatalog}>Посмотреть в каталоге</button>}
         <span>{r.reason} {r.report}</span>
         {r.state==='quote'&&<button className="btn primary sm" onClick={()=>void send({action:'pay',id:r.id,confirm:r.price})}>{isTauri?'Подтвердить цену и перейти к оплате':'Демо · подтвердить оплату'} · {r.price} ₽</button>}
         {r.state==='pending'&&<>
           {r.url?.startsWith('https://')&&<button className="btn ghost sm" onClick={()=>void openExternal(r.url!)}>Открыть счёт</button>}
           <button className="btn ghost sm" onClick={()=>void send({action:'status',id:r.id})}>Проверить оплату</button>
         </>}
         {r.state==='live'&&<button className="btn ghost sm" onClick={()=>void send({action:'withdraw',id:r.id})}>Снять с публикации</button>}
       </article>)}
     </>}
     {page==='Модерация'&&data.admin&&<>
       <p>Укажите причину решения и проверьте цену. Новые сборки попадут в каталог после оплаты автором. Обновления публикуются сразу.</p>
       <div className="sa-line">
         <strong>На проверке · {data.review.filter(r=>r.state==='review').length}</strong>
         <button className="btn ghost sm" onClick={openCatalog}>Открыть сборки сообщества</button>
         {view&&<button className="btn ghost sm" onClick={()=>navigate('studio')}>В Studio</button>}
       </div>
       {data.review.filter(r=>r.state==='review').map(r=><Review key={r.id} release={r} profile={data.profiles[r.owner]} send={send}/>)}
       <details><summary>Опубликованные и заблокированные</summary>
       {data.review.filter(r=>r.state!=='review').map(r=><Review key={r.id} release={r} profile={data.profiles[r.owner]} send={send}/>)}</details>
     </>}
   </fieldset>}
 </section>
}

function Review({release:r,profile,send}:{release:Release;profile:Profile;send:(d:Record<string,unknown>)=>Promise<void>}){
 const [reason,write]=useState('')
 const [price,setPrice]=useState(r.price)
 const [score,setScore]=useState(profile?.score??0)
 const [pro,setPro]=useState(profile?.pro??false)
 const id=r.id
 return <article className="sa-panel">
   <strong>{r.name} · {r.version} · {r.nick} · {states[r.state]}</strong>
   <span>{r.description}</span><small>{r.digest} · {size(r.size)}</small><p>{r.report}</p>
   <input placeholder="Обязательная причина решения" value={reason} onChange={e=>write(e.target.value)}/>
   <fieldset disabled={!reason.trim()}>
     {r.state==='review'&&<div className="sa-line">
       <label>{r.price?'Цена публикации, ₽':'Бесплатное обновление'}<input aria-label="Цена" disabled={!r.price} type="number" value={price} onChange={e=>setPrice(Number(e.target.value))}/></label>
       <button className="btn primary sm" onClick={()=>void send({action:'review',id,price,approve:true,reason})}>{r.price?'Одобрить и выставить цену':'Одобрить и опубликовать'}</button>
       <button className="btn ghost sm" onClick={()=>void send({action:'review',id,approve:false,reason})}>Отклонить</button>
     </div>}
     {r.state==='live'&&<button className="btn ghost sm" onClick={()=>void send({action:'block',id,reason})}>Остановить выдачу</button>}
     <div className="sa-line">
       Доверие <input type="number" min={0} max={100} value={score} onChange={e=>setScore(Number(e.target.value))}/>
       <label>Pro<input type="checkbox" checked={pro} onChange={e=>setPro(e.target.checked)}/></label>
       <button className="btn ghost sm" onClick={()=>void send({action:'pro',id,reason,score,pro})}>Изменить статус</button>
     </div>
   </fieldset>
 </article>
}
