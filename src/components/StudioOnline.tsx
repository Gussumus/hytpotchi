import '../studio-refresh.css'
import { confirmConflicts } from '../lib/conflicts'
import {useEffect,useState,useRef} from 'react'
import {api,openExternal,on,isTauri,type PackReview} from '../lib/ipc'
import type {Instance,StudioProject} from '../lib/types'
import {RepairModal} from './InstanceTools'
import { useWallet } from './Wallet'
import {rememberTab,useStore,activeAccount} from '../store'
import {archiveDependencyProblem,archiveProfile,canRepairPack,profileTitle,publicationError,unsupportedProfile,type MarketStand} from '../lib/creatorMarket'
import './StudioAdvanced.css'

type Pack={id:string;pack:string;owner:string;nick:string;name:string;description:string;version:string;digest:string;size:number;rating:number;count:number;time:number;tags?:string[];images?:number;downloads?:number;comments?:{user:string;nick:string;text:string}[]}
type Extra={prefs?:{favorites:string[];following:string[];installed:Record<string,string>};dashboard?:{authors:number;downloads:number;revenue:number;reports:{key:string;id:string;name:string;nick:string;text:string}[];payments:{order:string;nick:string;name:string;price:number;paidAt?:number;state:string}[]}}
type Release=Pack&{starts?:number;state:string;price:number;reason?:string;report:string;url?:string;paidAt?:number;cancelRequested?:boolean}
async function thumbnail(file:File){
 if(file.size>8*1048576||!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('Нужны PNG, WebP или JPEG до 8 МиБ')
 const image=await createImageBitmap(file)
 try{
   const canvas=document.createElement('canvas'),scale=Math.min(1,768/Math.max(image.width,image.height))
   canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale))
   canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height)
   for(const q of [.82,.65,.45,.25]){
     const url=canvas.toDataURL('image/jpeg',q)
     if(url.length<=130000)return url
   }
   throw Error('Уменьшите разрешение скриншота')
 }finally{image.close()}
}
function Gallery({pack}:{pack:Pack}){
 const [pics,setPics]=useState<string[]>([])
 const [index,pick]=useState(0)
 const [error,fail]=useState(false)
 useEffect(()=>{
   let active=true
   if(pack.images)void api.creator<{images:string[]}>({action:'media',id:pack.id}).then(r=>{if(active)setPics(r.images)}).catch(()=>{if(active)fail(true)})
   return ()=>{active=false}
 },[pack.id,pack.images])
 if(error)return <small>Галерея недоступна</small>
 if(!pics.length)return null
 return <div><img src={pics[index]} alt={pack.name} style={{width:'100%',maxHeight:320,objectFit:'contain'}}/>
 {pics.length>1&&pics.map((_,i)=><button key={i} className="btn ghost sm" onClick={()=>pick(i)}>{i?'Скриншот '+i:'Обложка'}</button>)}</div>
}
function Feedback({id,own,send}:{id:string;own:boolean;send:(d:Record<string,unknown>)=>Promise<void>}){
 const [reason,write]=useState('')
 return <div className="sa-line"><textarea value={reason} onChange={e=>write(e.target.value)} maxLength={500} placeholder="Ваш отзыв или причина жалобы"/>
 {!own&&<button disabled={!reason.trim()} className="btn ghost sm" onClick={()=>void send({action:'comment',id,reason})}>Сохранить публичный отзыв</button>}
 <button disabled={!reason.trim()} className="btn ghost sm" onClick={()=>void send({action:'report',id,reason})}>Отправить жалобу владельцу</button></div>
}
type Profile={nick:string;score:number;bio:string;pro:boolean}
type Data={compatibilityCheck?:boolean;uploadsEnabled?:boolean;admin:boolean;profile:Profile;profiles:Record<string,Profile>;me:string;catalog:Pack[];mine:Release[];review:Release[];base:number|null;rate:number}
const states:Record<string,string>={review:'На проверке',quote:'Цена утверждена',pending:'Ожидает оплаты',live:'Опубликовано',previous:'Прошлая версия',blocked:'Заблокировано',rejected:'Отклонено',withdrawn:'Снято'}
const size=(n:number)=>(n/1048576).toFixed(2)+' МиБ'

function CheckReport({report}:{report:string}){
 if(!report)return null
 const [game,...details]=report.split(' · ')
 return <details style={{overflowWrap:'anywhere'}}>
   <summary>Отчёт проверки · {game}</summary>
   <ul>{details.map((line,i)=><li key={i}>{line}</li>)}</ul>
 </details>
}

type Stand={profiles?:string[];ready:boolean;blockers?:string[];paused:boolean;capacity:number;load:number|null;free:number;jobs:{digest:string;stage:string;bytes:number;position:number;active:boolean}[]}
function RunnerPanel(){
 const [info,setInfo]=useState<Stand>()
 const [error,setError]=useState('')
 const [changing,setChanging]=useState(false)
 const pending=useRef(false)
 async function request(command:'status'|'pause'|'resume'){
   if(pending.current)return
   pending.current=true
   setChanging(true)
   try{
     const result=await api.creator<Stand>({action:'runner',command})
     if(!Array.isArray(result?.jobs))throw Error('Стенд не подключён')
     setInfo(result);setError('')
   }catch(e){setError((e as Error).message);setInfo(undefined)}
   finally{pending.current=false;setChanging(false)}
 }
 useEffect(()=>{
   void request('status')
   const timer=setInterval(()=>{if(!document.hidden)void request('status')},15000)
   return ()=>clearInterval(timer)
 },[])
 return <section className="sa-panel">
   <div className="sa-line"><strong>Стенд Minecraft</strong>
     <button className="btn ghost sm" disabled={changing} onClick={()=>void request('status')}>Обновить</button>
   </div>
   {error&&<span>{error}</span>}
   {info&&<>
     <strong>{info.paused?'Очередь на паузе':info.ready?'Принимает задания':'Приём недоступен'} · {info.jobs.length} из {info.capacity}</strong>
     <progress aria-label="Загрузка стенда" value={info.jobs.length} max={Math.max(info.capacity,1)}/>
     {info.profiles&&<span>Доступные версии · {info.profiles.map(profileTitle).join(', ')||'Нет готовых версий'}</span>}
     {info.blockers?.map(reason=><div role="status" key={reason}>{reason}</div>)}
     <small>Свободно {(info.free/1073741824).toFixed(1)} ГиБ · Средняя нагрузка за минуту {info.load??'—'}</small>
     {info.jobs.map(job=><div key={job.digest}><strong>№{job.position} · {job.stage}</strong>
       <small> · {size(job.bytes)} · {job.digest.slice(0,12)}</small></div>)}
     <div className="sa-line"><button className="btn ghost sm" disabled={changing} onClick={()=>void request(info.paused?'resume':'pause')}>{info.paused?'Возобновить очередь':'Приостановить очередь'}</button>
       <small>Текущий запуск завершится. Пауза действует на следующие задания.</small></div>
   </>}
 </section>
}

function PublicationSteps({step,free=false}:{step:number;free?:boolean}){
 const labels=['Архив','Загрузка','Тестовый запуск','Модерация','Оплата','В каталоге']
 return <ol className="market-steps" aria-label="Этапы публикации">
   {labels.map((label,i)=>free&&i===4?null:<li key={label} aria-current={i===step?'step':undefined} className={i<step?'complete':''}>
     {i<step?'✓ ':''}{label}
   </li>)}
 </ol>
}

export function StudioOnline({inst,project,view}:{inst?:Instance;project?:StudioProject;view?:'catalog'|'review'}){
 const account=useStore(activeAccount)
 const wallet=useWallet(view?undefined:account?.id)
 const navigate=useStore(s=>s.setScreen)
 const openCatalog=()=>{rememberTab('hyt.catalogSource','community');navigate('content')}
 const openReview=()=>{rememberTab('hyt.adminTab','creator');navigate('admin')}
 const refresh=useStore(s=>s.refreshInstances)
 type Progress={job:string;stage:string;done:number;total:number}
 const [progress,track]=useState<Progress>()
 const [snapshot,describeSnapshot]=useState('')
 const [cached,cache]=useState(false)
 const [review,setReview]=useState<PackReview>()
 const [verified,verify]=useState<string>()
 const [reading,readCache]=useState(!!inst)
 const [compatibility,showCompatibility]=useState<MarketStand>()
 const [checking,checkStand]=useState(false)
 const [standError,reportStand]=useState('')
 const runtime=archiveProfile(review?.dependencies)
 const [stale,showStale]=useState('')
 const dependency=archiveDependencyProblem(review)
 const [excluded,exclude]=useState<string[]>([])
 const [fileQuery,searchFiles]=useState('')
 const [pausing,pause]=useState(false)
 const [stopped,stop]=useState('')
 useEffect(()=>on<Progress>('creator-progress',event=>track(old=>old?.job===event.job?event:old)),[])
 useEffect(()=>{
   let active=true
   watch(undefined);cache(false);describeSnapshot('');setReview(undefined);verify(undefined);exclude([]);allow(false)
   update('');setTags('');setImages([]);stop('');notify('');warn('')
   if(inst)void api.creatorPack('cached',inst.id).then(r=>{
     if(!active||!r.cached)return
     cache(true);setReview(r.metadata?.review);exclude(r.metadata?.excluded??[])
     describeSnapshot(r.metadata?r.metadata.name+' · '+r.metadata.version:'')
     if(r.stale)showStale(r.changedMods?.length?
       'Состав модов изменился. Пересоберите архив. Отличаются файлы '+r.changedMods.slice(0,5).join(', ')+(r.changedMods.length>5?' и ещё '+(r.changedMods.length-5):''):
       'Сборка изменилась после ремонта или обновления. Пересоберите архив и снова проверьте файлы.')
     else verify(r.metadata?.digest)
   }).catch(()=>{if(active)warn('Не удалось прочитать сохранённую копию. Пересоберите архив.')})
     .finally(()=>{if(active)readCache(false)})
   return ()=>{active=false}
 },[inst?.id])
 async function transfer(action:'resume'|'install',id:string,total?:number){
   track({job:'creator-'+id,done:0,total:0,stage:'Проверка частей'})
   pause(false)
   try{
     const result=await api.creatorPack(action,id,total,action==='resume'?verified:undefined)
     if(result.paused){stop(id);notify('На паузе. Принятые части сохранены.')}
     else stop('')
     return result
   }finally{
     track(undefined)
     if(action!=='install')await api.creatorPack('cached',id).then(r=>{
       cache(!!r.cached);describeSnapshot(r.metadata?r.metadata.name+' · '+r.metadata.version:'')
       if(!r.cached||r.stale||r.metadata?.digest!==verified){verify(undefined);allow(false)}
     }).catch(()=>{})
   }
 }
 const [needle,findRelease]=useState('')
 const [state,chooseState]=useState('')
 const [data,set]=useState<Data&Extra>()
 const releases=(data?.review??[]).filter(r=>(!state||state===r.state)&&
   [r.nick,r.name,r.version,...(r.tags??[])].join(' ').toLowerCase().includes(needle.trim().toLowerCase()))
 const [section,sectionTo]=useState('all')
 const [tags,setTags]=useState('')
 const [images,setImages]=useState<string[]>([])
 const [coupon,setCoupon]=useState('')
 const [error,warn]=useState('')
 const [busy,lock]=useState(false)
 const [page,show]=useState(view==='review'?'Модерация':!view&&inst?'Публикации':'Каталог')
 const [bio,describe]=useState('')
 const [search,filter]=useState('')
 const [sort,order]=useState('new')
 const [rights,allow]=useState(false)
 const [previous,update]=useState('')
 const [notice,notify]=useState('')
 const [testing,watch]=useState<{body:Record<string,unknown>;digest:string;instance:string}>()
 const [repair,showRepair]=useState(false)
 const [stage,setStage]=useState('')
 const [standRefresh,refreshStand]=useState(0)
 useEffect(()=>{
   if(!data?.compatibilityCheck||!runtime||!verified||data.uploadsEnabled===false){
     checkStand(false);showCompatibility(undefined);reportStand('');return
   }
   let active=true
   checkStand(true);reportStand('')
   void api.creator<MarketStand>({action:'compatibility'}).then(status=>{
     if(active)showCompatibility(status)
   }).catch(()=>{
     if(active){showCompatibility(undefined);reportStand('Не удалось узнать доступные версии. Повторите проверку или продолжите отправку.')}
   }).finally(()=>{if(active)checkStand(false)})
   return ()=>{active=false}
 },[runtime,verified,data?.compatibilityCheck,data?.uploadsEnabled,standRefresh])
 const missing=unsupportedProfile(runtime,compatibility)
 useEffect(()=>{
   if(!testing||testing.instance!==inst?.id)return
   let active=true
   let retries=0
   let timer=setTimeout(poll,8000)
   async function poll(){
     if(!testing||!active)return
     try{
       const status=await api.creator<{complete:boolean;stage?:string;passed?:boolean}>({action:'testProgress',digest:testing.digest})
       if(!active)return
       retries=0
       if(!status.complete){
         setStage(status.stage||'Ожидаем ответа стенда')
         timer=setTimeout(poll,8000)
         return
       }
       watch(undefined)
       if(status.passed===false){
         warn(publicationError(status.stage||'Сборка не прошла тестовый запуск',runtime))
         return
       }
       await run(()=>publish(testing.body,testing.digest,testing.instance))
     }catch(e){
       if(!active)return
       if(++retries<=3){
         setStage('Восстанавливаем связь со стендом · '+retries+' из 3')
         timer=setTimeout(poll,8000*retries)
         return
       }
       watch(undefined);warn(publicationError((e as Error).message,runtime)+' · Нажмите «Загрузить или продолжить» для повторной проверки.')
     }
   }
   return ()=>{active=false;clearTimeout(timer)}
 },[testing,inst?.id,runtime])
 const [selected,select]=useState('')
 useEffect(()=>{
   if(!data?.me||view==='review')return
   try{
     const key='hyt.creator.states.'+data.me
     const last=JSON.parse(localStorage.getItem(key)??'{}') as Record<string,string>
     for(const r of data.mine){
       if(last[r.id]&&last[r.id]!==r.state&&['live','quote','blocked','rejected'].includes(r.state)){
         const negative=r.state==='blocked'||r.state==='rejected'
         useStore.getState().toast(negative?'error':'success',r.name+' · '+states[r.state]+(negative&&r.reason?' · '+r.reason:''))
       }
     }
     localStorage.setItem(key,JSON.stringify(Object.fromEntries(data.mine.map(r=>[r.id,r.state]))))
   }catch{/* Хранилище браузера может быть отключено. */}
   if(busy||testing||!isTauri||!data.mine.some(r=>['review','pending','live'].includes(r.state)))return
   let active=true
   const timer=setInterval(async()=>{
     if(!document.hidden){
       try{
         const fresh=await api.creator<Data>({action:'list'})
         if(active&&fresh.me===data.me)set(fresh)
       }catch{/* Повтор при следующем обновлении. */}
     }
   },60000)
   return ()=>{active=false;clearInterval(timer)}
 },[data,view,busy,testing])
 async function load(){
   const value=await api.creator<Data>({action:'list'})
   set(value);describe(value.profile.bio)
 }
 async function run(action:()=>Promise<void>){
   warn('');notify('');lock(true)
   try{await action();await load()}
   catch(e){warn(e instanceof Error?e.message:String(e));if(data)await load().catch(()=>{})}
   finally{lock(false)}
 }
 useEffect(()=>{void run(async()=>{})},[])
 const send=(body:Record<string,unknown>)=>run(async()=>{
   const r=await api.creator<{url?:string;state?:string;code?:string}>(body)
   if(r.code)setCoupon(r.code)
   if(body.action==='pay')window.dispatchEvent(new Event('wallet-change'))
   if(r.url&&body.action==='pay'&&r.url.startsWith('https://'))await openExternal(r.url)
   notify(r.state?states[r.state]:'Сохранено')
 })
 async function prepare(){
   if(!inst||!project)return
   if(!(await confirmConflicts(inst.id,'Всё равно подготовить архив?')))return
   allow(false);verify(undefined)
   track({job:'creator-'+inst.id,done:0,total:0,stage:'Подготовка архива'})
   try{
     const r=await api.creatorPack('prepare',inst.id,undefined,undefined,excluded)
     setReview(r.review);cache(!!r.cached);verify(r.digest);searchFiles('');showStale('')
     describeSnapshot(inst.name+' · '+project.version)
   }finally{track(undefined)}
 }
 async function submit(){
   if(!inst||!project||!verified||!review)throw Error('Пересоберите архив и проверьте файлы.')
   if(!rights)throw Error('Подтвердите проверку файлов перед отправкой.')
   if(dependency)throw Error(dependency)
   if(missing)throw Error(publicationError('Нет образа для этой версии',runtime))
   try{
     const {digest,paused,metadata}=await transfer('resume',inst.id)
     if(paused)return
     if(!digest||digest!==verified)throw Error('Сервер не подтвердил сборку архива')
     track({job:'submit-'+inst.id,done:0,total:0,stage:'Архив получен. Передаём на проверку'})
     await publish({action:'submit',name:metadata?.name??inst.name,version:metadata?.version??project.version,description:metadata?.description??project.description,digest,rights,previous,tags:tags.split(','),images},digest,inst.id)
   }catch(e){throw Error(publicationError(e instanceof Error?e.message:String(e),runtime))}
   finally{track(undefined)}
 }
 async function publish(body:Record<string,unknown>,digest:string,instance:string){
   const result=await api.creator<{existing?:boolean;state:string;reason?:string}>(body).catch(e=>{
     useStore.getState().toast('error',String(body.name)+' · '+(e as Error).message)
     throw e
   })
   if(result.state==='testing'){
     setStage(result.reason||'Идёт тестовый запуск')
     watch({body,digest,instance})
     return
   }
   if(result.existing){
     notify('Заявка уже существует · '+states[result.state]+(result.reason?' · '+result.reason:''))
     return
   }
   useStore.getState().toast('success',String(body.name)+' · проверка пройдена, заявка у модератора')
   await api.creatorPack('finish',instance,undefined,digest).then(()=>{cache(false);setReview(undefined);verify(undefined)}).catch(()=>warn('Не удалось очистить сохранённую копию архива'))
   allow(false);update('');show('Публикации');notify('Архив отправлен на проверку')
 }
 const favorite=(p:Pack)=>data?.prefs?.favorites.includes(p.pack)
 const following=(p:Pack)=>data?.prefs?.following.includes(p.owner)
 const newer=(p:Pack)=>data?.prefs?.installed[p.pack]&&data.prefs.installed[p.pack]!==p.id
 const list=data?.catalog.filter(p=>(section==='all'||section==='favorites'&&favorite(p)||section==='following'&&following(p)||section==='updates'&&newer(p))&&(!selected||p.owner===selected)&&[p.name,p.nick,p.description,...p.tags??[]].join(' ').toLowerCase().includes(search.toLowerCase()))
   .sort((a,b)=>sort==='new'?b.time-a.time:b.rating-a.rating)
 const feedbackRef=useRef<HTMLDivElement>(null)
 const inline=!!data&&page==='Публикации'
 const active=!!progress||!!testing||!!error||!!notice
 useEffect(()=>{
   if(inline&&active)feedbackRef.current?.scrollIntoView({block:'nearest'})
 },[inline,active,progress?.job,!!progress?.total,!!testing,error,notice])
 const feedback=active&&<div ref={feedbackRef}>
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
   {error&&<section className="sa-panel" role="alert"><strong>Не удалось завершить действие</strong><span>{error}</span>
     {inline && inst && canRepairPack(error) && <>
       <p>Проверьте локальную сборку «{inst.name}». После исправления пересоберите архив и снова проверьте его содержимое.</p>
       <button className="btn primary sm" disabled={busy||!!testing} onClick={()=>showRepair(true)}>Починить сборку</button>
     </>}
   </section>}
   {notice&&<p>{notice}</p>}
   {testing&&<section className="sa-panel" role="status">
     <strong>{String(testing.body.name)} · {stage}</strong><progress style={{width:'100%'}}/>
     <small>После проверки заявка уйдёт модератору. Если закроете экран, нажмите «Загрузить или продолжить» после возвращения.</small>
     <button className="btn ghost sm" onClick={()=>watch(undefined)}>Перестать следить</button>
   </section>}
 </div>
 return <section className="sa-panel studio-market">
   {wallet.panel}
   <div className="sa-line studio-heading"><strong>{view==='review'?'Заявки на сборки':view==='catalog'?'Сборки сообщества':'Creator Market'}</strong>
     <button className="btn ghost sm" disabled={busy} onClick={()=>void run(async()=>{})}>Обновить</button>
     {busy&&!progress&&'Подключение…'}
   </div>
   {!isTauri&&view!=='review'&&<p>Демо · передача 96 МиБ имитируется в браузере. Прогресс сохранится после обновления страницы. Файлы и деньги не отправляются.</p>}
   {repair&&inst&&<RepairModal inst={inst} onClose={()=>{
     showRepair(false)
     // Сбрасываем копию, только если ремонт действительно изменил моды или настройки
     void api.creatorPack('cached',inst.id).then(r=>{
       if(r.cached&&!r.stale&&r.metadata?.digest)return
       allow(false);verify(undefined)
       showStale(r.cached?'После ремонта пересоберите архив, чтобы отправить свежую копию.':'')
     }).catch(()=>{allow(false);verify(undefined);showStale('Пересоберите архив и снова проверьте файлы.')})
   }}/>}
   {!inline&&feedback}
   {data&&<><fieldset disabled={busy||!!testing}>
     {!view&&<div className="sa-line studio-tabs">
       {['Каталог','Профиль','Публикации',...(data.admin?['Модерация']:[])].map(p=>
         <button className={'btn sm '+(page===p?'primary':'ghost')} key={p} onClick={()=>show(p)}>{p}</button>)}
     </div>}
     {page==='Каталог'&&<>
       <div className="sa-line">
         <input value={search} onChange={e=>filter(e.target.value)} placeholder="Сборка, автор или тег"/>
         <select value={section} onChange={e=>sectionTo(e.target.value)}><option value="all">Все сборки</option><option value="favorites">Избранное</option><option value="following">Подписки</option><option value="updates">Обновления ({data.catalog.filter(newer).length})</option></select>
         <select value={sort} onChange={e=>order(e.target.value)}><option value="new">Новинки</option><option value="rating">По оценкам</option></select>
         {selected&&<button className="btn ghost sm" onClick={()=>select('')}>Все авторы</button>}
       </div>
       {selected&&<p>{data.profiles[selected]?.bio}</p>}
       {!list?.length&&<p>Публикаций пока нет</p>}
       {list?.map(p=><article key={p.id} className="sa-panel">
         <h3>{p.name} · {p.version}</h3>
         <Gallery pack={p}/>
         <small>{p.tags?.join(' · ')} · Установок {p.downloads??0}</small>
         {newer(p)&&<strong>Есть обновление. Новая версия установится отдельно, старые миры останутся в прежней сборке.</strong>}
         <div className="sa-line">
           <button className="btn ghost sm" onClick={()=>select(p.owner)}>{p.nick} {data.profiles[p.owner]?.pro?'· Pro':(data.profiles[p.owner]?.score??0)>=40?'· Проверенный':''}</button>
           <span>★ {p.rating.toFixed(1)} ({p.count}) · Архив {size(p.size)}</span>
         </div>
         <p>{p.description}</p>
         <div className="sa-line">
           <button className="btn primary sm" onClick={()=>void run(async()=>{
             const r=await transfer('install',p.digest,p.size)
             if(r.paused)return
             await api.creator({action:'installed',id:p.id}).catch(()=>warn('Установка не попала в статистику'))
             await refresh();notify('Установлена отдельная сборка «'+r.name+'»')
           })}>{stopped===p.digest?'Продолжить скачивание':'Установить бесплатно'}</button>
           {p.owner!==data.me&&[1,2,3,4,5].map(stars=><button className="btn ghost sm" key={stars} onClick={()=>void send({action:'vote',id:p.id,stars})}>{stars}★</button>)}
         </div>
         <div className="sa-line">
           <button className="btn ghost sm" onClick={()=>void send({action:'favorite',id:p.id,on:!favorite(p)})}>{favorite(p)?'Убрать из избранного':'В избранное'}</button>
           {p.owner!==data.me&&<button className="btn ghost sm" onClick={()=>void send({action:'follow',id:p.id,on:!following(p)})}>{following(p)?'Отписаться':'Подписаться на автора'}</button>}
         </div>
         <details><summary>Отзывы ({p.comments?.length??0}) и жалобы</summary>
           {p.comments?.map(c=><p key={c.user}><b>{c.nick}</b> {c.text}</p>)}
           <Feedback id={p.id} send={send} own={p.owner===data.me}/>
         </details>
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
         <PublicationSteps step={testing||progress?.job.startsWith('submit-')?2:verified&&!dependency?1:0} free={!!previous}/>
         <input value={tags} onChange={e=>setTags(e.target.value)} placeholder="До 6 тегов через запятую, например RPG, магия"/>
         <label>Обложка и до трёх скриншотов<input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={async e=>{
           const files=Array.from(e.target.files??[])
           try{if(files.length>4)throw Error('Выберите до четырёх картинок');setImages(await Promise.all(files.map(thumbnail)))}
           catch(err){setImages([]);warn((err as Error).message)}
         }}/></label>
         <div className="sa-line">{images.map((src,i)=><img key={i} width="100" src={src} alt={i?'Скриншот':'Обложка'}/>)}</div>
         <select value={previous} onChange={e=>update(e.target.value)}>
           <option value="">Новая публикация</option>
           {data.mine.filter(p=>p.state==='live').map(p=><option key={p.id} value={p.id}>Обновить {p.name} бесплатно</option>)}
         </select>
         <p>{previous?'Обновление бесплатно':data.base?data.rate?'Предварительно от '+data.base+' HC + '+data.rate+' HC за МБ. Цена подтверждается отдельно.':'Публикация стоит '+data.base+' HC после одобрения. Размер архива не влияет на цену.':'Тариф пока не задан'}</p>
         {data.uploadsEnabled===false&&<p role="status">Приём сборок пока закрыт. Профиль и каталог доступны.</p>}
         <button className="btn ghost sm" disabled={busy||reading} onClick={()=>{
           if(!cached||confirm('Заменить сохранённую копию новым экспортом?'))void run(prepare)
         }}>{reading?'Ищем сохранённый архив…':review||cached?'Пересобрать архив':'Рассчитать размер и проверить файлы'}</button>
         {stale&&<div className="info-box warn" role="alert">{stale}</div>}
         {dependency&&!stale&&<div className="info-box warn" role="alert">
           <span>{dependency}</span>
           <button className="btn ghost sm" onClick={()=>showRepair(true)}>Починить сборку</button>
         </div>}
         {review&&<>
           <strong>На сервере {size(review.size)} · По ссылкам {size(review.external)}</strong>
           <p>До сжатия в архиве {size(review.local)}. Всего файлов {review.files.length}.</p>
           {review.size>512*1048576&&<p role="alert">Превышен лимит 512 МиБ. Снимите отметки с лишних файлов и пересоберите архив.</p>}
           <p>Проверьте конфиги вручную. Поиск по именам и тексту до 1 МиБ может пропустить личные данные.</p>
           {excluded.length>0&&<button className="btn ghost sm" onClick={()=>{exclude([]);verify(undefined);allow(false)}}>Сбросить исключения ({excluded.length})</button>}
           <input placeholder="Поиск по пути или источнику" value={fileQuery} onChange={e=>searchFiles(e.target.value)}/>
           <div style={{maxHeight:245,overflow:'auto'}}>
             {review.files.filter(f=>(f.path+' '+f.source).toLowerCase().includes(fileQuery.toLowerCase())).sort((a,b)=>Number(!!b.warning)-Number(!!a.warning)||b.bytes-a.bytes).map(f=>
               <label key={f.path} style={{display:'block',overflowWrap:'anywhere',padding:'5px 0'}}>
                 <input type="checkbox" disabled={busy} checked={!excluded.includes(f.path)} onChange={e=>{
                   exclude(e.target.checked?excluded.filter(x=>x!==f.path):[...excluded,f.path]);verify(undefined);allow(false)
                 }}/> {f.warning?'⚠ Возможны личные данные · ':''}{f.path} · {f.source} · {size(f.bytes)}
               </label>)}
           </div>
           {!verified&&!stale&&<p>Пересоберите архив для проверки размера и состава.</p>}
         </>}
         <label style={{display:'flex',flexDirection:'row',alignItems:'flex-start',gap:8}}><input style={{width:'auto',flex:'none'}} type="checkbox" disabled={!verified||!review||busy} checked={rights} onChange={e=>allow(e.target.checked)}/> Проверил содержимое .mrpack, включая конфиги и скрипты. Личных данных нет, права на распространение есть.</label>
         <p>До 512 МиБ · части по 3 МиБ. После паузы или сбоя можно продолжить с сохранённой копии.</p>
         {cached&&<>
           <p>Сохранённая копия {snapshot}. Изменения после экспорта в неё не войдут.</p>
           {runtime&&verified&&<div className={'info-box'+(missing||standError?' warn':'')} role="status">
             <strong>{profileTitle(runtime)}</strong>
             {checking?'Проверяем совместимость со стендом…':missing?<>
               <span>{publicationError('Нет образа для этой версии',runtime)}</span>
               <small>Доступно сейчас · {compatibility?.profiles?.map(profileTitle).join(', ')||'Нет готовых версий'}</small>
             </>:standError||!compatibility?standError:
               <span>{!compatibility.ready?'Стенд временно недоступен.':compatibility.paused?'Очередь на паузе.':compatibility.full?'Очередь заполнена.':compatibility.profiles?'Стенд поддерживает эту версию.':'Версия проверится на сервере.'}</span>}
             {data.compatibilityCheck&&data.uploadsEnabled!==false&&<button className="btn ghost sm" disabled={busy||checking} onClick={()=>{warn('');refreshStand(n=>n+1)}}>Проверить ещё раз</button>}
           </div>}
           {data.uploadsEnabled===false ? <div className="info-box warn" role="status">
             <strong>Сервер пока не принимает сборки</strong>
             <span>Копия сохранена на компьютере. Пересобирать её не нужно. Когда приём откроется, можно будет продолжить загрузку.</span>
             <button className="btn ghost sm" disabled={busy} onClick={()=>void run(async()=>{})}>Проверить статус приёма</button>
           </div> : <>
             {!data.base&&<p role="status">Загрузка недоступна, пока не настроен тариф публикации.</p>}
             {!review&&<p role="alert">У сохранённой копии нет списка файлов. Нажмите «Пересобрать архив».</p>}
             {verified&&review&&!dependency&&!missing&&!rights&&!!data.base&&!testing&&<p role="status">Для загрузки проверьте файлы и поставьте галочку «Проверил содержимое .mrpack» выше.</p>}
             <button className="btn primary sm" disabled={busy||checking||missing||!!dependency||!verified||!review||review.size>512*1048576||!rights||!data.base} onClick={()=>void run(submit)}>
               {testing?'Идёт проверка…':progress?progress.stage+'…':busy?'Обработка…':stale||!verified?'Нужна новая копия архива':missing?'Версия пока не поддерживается':dependency?'Проверьте зависимости':'Загрузить или продолжить'}
             </button>
           </>}
         </>}
       </section>:<p>Для отправки откройте нужный проект в продвинутом режиме.</p>}
     </>}
   </fieldset>
   {inline&&feedback}
   {(inline||page==='Модерация')&&<fieldset disabled={busy||!!testing}>
     {inline&&<>
       {data.mine.length>0&&<section className="sa-panel">
         <strong>Все версии · {data.mine.length}</strong>
         {data.mine.length>1&&<details>
           <summary>Установки по версиям</summary>
           {data.mine.slice().sort((a,b)=>(b.downloads??0)-(a.downloads??0)).map(r=>
             <div key={r.id} className="task310"><span>{r.name} · {r.version}</span>
               <progress max={Math.max(1,...data.mine.map(m=>m.downloads??0))} value={r.downloads??0}/>
               <strong>{r.downloads??0}</strong>
             </div>)}
         </details>}
         <span>Начали скачивание {data.mine.reduce((n,r)=>n+(r.starts??0),0)} · Установок {data.mine.reduce((n,r)=>n+(r.downloads??0),0)}</span>
         <small>Один игрок учитывается один раз для каждой версии. Начала скачиваний считаются с момента обновления сервиса.</small>
       </section>}
       {data.mine.map(r=><article className="sa-panel" key={r.id}>
         <strong>{r.name} · {r.version} · {r.cancelRequested?'Ожидаем закрытия счёта':states[r.state]}</strong>
         {['review','quote','pending','live'].includes(r.state)&&<PublicationSteps step={r.state==='review'?3:r.state==='live'?6:4} free={r.state==='live' && !r.paidAt}/>}
         <small>Начали скачивание {r.starts??0} · Установок {r.downloads??0} · {r.paidAt?'Оплачено '+r.price+' HC':''}</small>
         {r.state==='quote'&&<form onSubmit={e=>{e.preventDefault();void send({action:'redeem',id:r.id,code:new FormData(e.currentTarget).get('code')})}}><input name="code" required placeholder="Код бесплатной публикации"/><button className="btn ghost sm">Применить код</button></form>}
         {r.state==='review'&&<p>Заявка отправлена. Дождитесь решения владельца.</p>}
         {r.state==='quote'&&<p>Одобрено. После оплаты сборку увидят игроки.</p>}
         {r.state==='live'&&<button className="btn ghost sm" onClick={openCatalog}>Посмотреть в каталоге</button>}
         {r.reason&&<span>{r.reason}</span>}<CheckReport report={r.report}/>
         {r.state==='quote'&&<button className="btn primary sm" onClick={()=>void send({action:'pay',coins:true,demoId:!isTauri?account?.id:undefined,id:r.id,confirm:r.price})}>{isTauri?'Списать с баланса':'Демо · подтвердить оплату'} · {r.price} HC</button>}
         {(r.state==='quote'||r.state==='pending')&&!r.cancelRequested&&<button className="btn ghost sm" onClick={()=>{
           if(confirm(r.state==='quote'?'Снять заявку на публикацию? Для повторной подачи потребуется проверка.':'Отменить публикацию? Закройте страницу оплаты. Заявка снимется после закрытия неоплаченного счёта. Если платёж пройдёт, сборка будет опубликована.'))
             void send({action:'cancelPayment',id:r.id})
         }}>Отменить оплату</button>}
         {r.state==='pending'&&<>
           {r.cancelRequested&&<p>Не оплачивайте старый счёт. Когда он истечёт, заявка снимется. Если оплата прошла, сборка появится в каталоге.</p>}
           {r.url?.startsWith('https://')&&<button className="btn ghost sm" onClick={()=>void openExternal(r.url!)}>Открыть счёт</button>}
           <button className="btn ghost sm" onClick={()=>void send({action:'status',id:r.id})}>Проверить оплату</button>
         </>}
         {r.state==='live'&&<button className="btn ghost sm" onClick={()=>void send({action:'withdraw',id:r.id})}>Снять с публикации</button>}
       </article>)}
     </>}
     {page==='Модерация'&&data.admin&&<>
       <div className="studio-stats">
         {Object.entries({'На проверке':data.review.filter(r=>r.state==='review').length,'В каталоге':data.catalog.length,...(data.dashboard?{'Авторов':data.dashboard.authors,'Установок':data.dashboard.downloads,'Оплачено':data.dashboard.revenue+' ₽'}:{})}).map(([label,value])=>
           <div key={label}><small>{label}</small><strong>{value}</strong></div>)}
       </div>
       <details className="sa-panel" open><summary>Состояние стенда</summary><RunnerPanel/></details>
       {data.dashboard&&<section className="sa-panel">

         <details><summary>Счета ({data.dashboard.payments.length})</summary>{data.dashboard.payments.map(x=><p key={x.order}>{x.nick} · {x.name} · {x.price} ₽ · {x.paidAt?'Оплачено':states[x.state]}</p>)}</details>
         <button className="btn ghost sm" onClick={()=>void send({action:'issueCode'})}>Создать одноразовый промокод на 30 дней</button>
         {coupon&&<input readOnly value={coupon} onFocus={e=>e.target.select()}/>}
         {data.dashboard.reports.map(x=><div key={x.key}>Жалоба на {x.name} от {x.nick} · {x.text}<button className="btn ghost sm" onClick={()=>void send({action:'resolve',key:x.key})}>Закрыть жалобу</button></div>)}
       </section>}
       <p>Укажите причину решения и проверьте цену. Новые сборки попадут в каталог после оплаты автором. Обновления публикуются сразу.</p>
       <div className="sa-line">
         <strong>На проверке · {data.review.filter(r=>r.state==='review').length}</strong>
         <button className="btn ghost sm" onClick={openCatalog}>Открыть сборки сообщества</button>
         {view&&<button className="btn ghost sm" onClick={()=>navigate('studio')}>В Studio</button>}
       </div>
       <div className="studio-tools">
         <input type="search" aria-label="Поиск заявок" placeholder="Сборка, автор, тег или версия" value={needle} onChange={e=>findRelease(e.target.value)}/>
         <select aria-label="Статус заявки" value={state} onChange={e=>chooseState(e.target.value)}>
           <option value="">Все статусы</option>
           {Object.entries(states).map(([k,v])=><option key={k} value={k}>{v}</option>)}
         </select>
         <button className="btn ghost sm" onClick={()=>{findRelease('');chooseState('')}}>Сбросить</button>
       </div>
       {!releases.length&&<p>{needle||state?'Нет подходящих заявок':'Заявок пока нет'}</p>}
       {releases.filter(r=>r.state==='review').map(r=><Review key={r.id} release={r} profile={data.profiles[r.owner]} send={send}/>)}
       <details open={!!needle||!!state}><summary>Остальные заявки · {releases.filter(r=>r.state!=='review').length}</summary>
       {releases.filter(r=>r.state!=='review').map(r=><Review key={r.id} release={r} profile={data.profiles[r.owner]} send={send}/>)}</details>
     </>}
   </fieldset>}</>}
 </section>
}

function Review({release:r,profile,send}:{release:Release;profile:Profile;send:(d:Record<string,unknown>)=>Promise<void>}){
 const [reason,write]=useState('')
 const [price,setPrice]=useState(r.price)
 const [score,setScore]=useState(profile?.score??0)
 const [pro,setPro]=useState(profile?.pro??false)
 const id=r.id
 return <article className="sa-panel">
   <div className="sa-line studio-heading"><strong>{r.name}</strong><span>v{r.version} · {r.nick}</span><span className="tag strong">{states[r.state]}</span></div>
   <Gallery pack={r}/>
   <small>{r.tags?.join(' · ')}</small>
   {r.comments?.map(c=><div key={c.user}>{c.nick} · {c.text}<button className="btn ghost sm" disabled={!reason.trim()} onClick={()=>void send({action:'hideComment',id,user:c.user,reason})}>Скрыть отзыв</button></div>)}
   <span>{r.description}</span><small>{r.digest} · {size(r.size)}</small><CheckReport report={r.report}/>
   <input placeholder="Обязательная причина решения" value={reason} onChange={e=>write(e.target.value)}/>
   <fieldset disabled={!reason.trim()}>
     {r.state==='review'&&<div className="sa-line">
       <label>{r.price?'Цена публикации, ₽':'Бесплатное обновление'}<input aria-label="Цена" disabled={!r.price} type="number" value={price} onChange={e=>setPrice(Number(e.target.value))}/></label>
       <button className="btn primary sm" onClick={()=>void send({action:'review',id,price,approve:true,reason})}>{r.price?'Одобрить и выставить цену':'Одобрить и опубликовать'}</button>
       <button className="btn ghost sm" onClick={()=>void send({action:'review',id,approve:false,reason})}>Отклонить</button>
       {!!r.price&&<button className="btn ghost sm" onClick={()=>{if(confirm('Опубликовать бесплатно?'))void send({action:'review',id,approve:true,free:true,reason})}}>Опубликовать бесплатно</button>}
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
