import {CreatorStorageError,vpsFiles} from './creatorVps.ts'
import {ask,configured,reserve,settleAI,type AssistantEnv} from './assistant.ts'
import type {Ticket} from './workersAssistant.ts'
import {advance,type Assembly,multipart,partSize,type Files} from './creatorParts.ts'
import {readBook} from '../../../src/lib/studioQuests.ts'
import {wallet} from './wallet.ts'
import {InvoiceDeclined,lava,shopEnabled,type ShopEnv} from './shop.ts'

type Actor={id:string;nick:string;admin:boolean}
type Data=Record<string,unknown>
type Profile={nick:string;bio:string;score:number;pro:boolean}
type Release={
  tags?:string[];downloads?:number;starts?:number;paidAt?:number;rejectedAt?:number;images?:number;cancelRequested?:boolean
  comments?:{user:string;nick:string;text:string;at:number}[]
  id:string;pack:string;owner:string;nick:string;name:string;description:string;version:string
  digest:string;size:number;price:number;time:number;state:'review'|'quote'|'pending'|'live'|'rejected'|'withdrawn'|'previous'|'blocked'
  report:string;reason?:string;order?:string;url?:string;checkUntil?:number;votes:Record<string,number>
}
type Room={owner:string;members:string[];expires:number;revision:number;book:unknown}
type Storage={
  get<T>(key:string):Promise<T|undefined>
  put(key:string,value:unknown):Promise<void>
  list<T>(options:{prefix:string}):Promise<Map<string,T>>
  delete(key:string):Promise<unknown>
  setAlarm?(when:number):Promise<void>
  transaction?<T>(fn:(storage:Storage)=>Promise<T>):Promise<T>
}
export interface CreatorEnv extends AssistantEnv {
  CREATOR_VPS_TOKEN?:string
  CREATOR?:{idFromName(name:string):unknown;get(id:unknown):{fetch(req:Request):Promise<Response>}}
  CREATOR_FILES?:Files
  CREATOR_CHECK?:{fetch(req:Request):Promise<Response>}
  CREATOR_BASE_RUB?:string
  CREATOR_MB_RUB?:string
  CREATOR_PAYMENTS?:string
  COIN_STORE?:string
}
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}})
const fail=(error:string,status=400)=>reply({error},status)
const hash=/^[a-f0-9]{64}$/
const clean=(v:unknown,n=120)=>typeof v==='string'?v.trim().slice(0,n):''
const maxBytes=4*1024*1024
const encoder=new TextEncoder()
const keyOf=(actor:string,digest:string)=>'uploads/'+actor+'/'+digest
const publicRelease=(r:Release)=>{
  const {name,description,id,pack,version,nick,digest,size,time,owner}=r
  const votes=Object.values(r.votes)
  return {name,description,id,pack,version,nick,digest,size,time,owner,count:votes.length,tags:r.tags??[],images:r.images??0,downloads:r.downloads??0,comments:r.comments??[],
    rating:votes.length?votes.reduce((a,b)=>a+b,0)/votes.length:0}
}

export async function creatorRoute(req:Request,env:CreatorEnv,actor:Actor){
  try{return await route(req,env,actor)}
  catch(e){
    if(e instanceof CreatorStorageError)return fail(e.message,[413,422,507].includes(e.status)?e.status:503)
    return fail('Связь с сервисом Creator прервалась. Проверьте состояние и повторите действие.',503)
  }
}

async function route(req:Request,env:CreatorEnv,actor:Actor){
  if(env.CREATOR_VPS_TOKEN)env={...env,CREATOR_FILES:vpsFiles(env.CREATOR_VPS_TOKEN)}
  if(!env.CREATOR||!actor.id)return fail('Сервис недоступен',503)
  const path=new URL(req.url).pathname
  const [,digest,segment]=path.match(/^\/api\/creator\/files\/([a-f0-9]{64})(?:\/(part|\d{1,3}))?$/)??[]
  const send=(data:Data,room='market')=>env.CREATOR!.get(env.CREATOR!.idFromName(room)).fetch(
    new Request('https://creator/internal',{method:'POST',body:JSON.stringify({actor,data})}))
  if(path.startsWith('/api/creator/files/')){
    if(!hash.test(digest)||!env.CREATOR_FILES)return fail('Хранилище не подключено',503)
    if(req.method==='GET'){
      const auth=await send({action:'download',digest})
      if(!auth.ok)return auth
      const {key}=await auth.json() as {key:string}
      if(segment==='part')return fail('Неверная часть')
      const offset=Number(segment??0)*partSize
      const meta=await env.CREATOR_FILES.head(key)
      if(!meta||offset>=meta.size)return fail('Часть не найдена',416)
      if(segment===undefined&&meta.size>maxBytes)return fail('Скачайте архив по частям',413)
      const object=await env.CREATOR_FILES.get(key,segment===undefined?undefined:{range:{offset,length:Math.min(partSize,meta.size-offset)}})
      if(object&&offset===0)await send({action:'recordStart',digest}).catch(()=>{})
      return object?new Response(object.body,{headers:{'cache-control':'private, no-store','content-type':'application/octet-stream'}}):fail('Архив не найден',404)
    }
    if(segment&&segment!=='part')return fail('Неверная часть')
    if(req.method!=='PUT')return fail('Метод не поддерживается',405)
    if(env.CREATOR_PAYMENTS==='disabled')return fail('Приём архивов отключён',503)
    const base=Number(env.CREATOR_BASE_RUB),rate=Number(env.CREATOR_MB_RUB??0)
    if(!env.CREATOR_CHECK||!Number.isSafeInteger(base)||base<=0||!Number.isFinite(rate)||rate<0)return fail('Приём архивов отключён',503)
    const tooBig=()=>fail('Лимит загрузки через релей — 4 МБ',413)
    if(Number(req.headers.get('content-length'))>maxBytes)return tooBig()
    if(!req.body)return fail('Пустой архив')
    const reader=req.body.getReader(),buffer=new Uint8Array(maxBytes)
    let length=0
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(length+value.length>maxBytes){await reader.cancel();return tooBig()}
      buffer.set(value,length)
      length+=value.length
    }
    if(!length)return fail('Пустой архив')
    const bytes=buffer.buffer.slice(0,length)
    const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
    if(actual!==digest)return fail('Контрольная сумма не совпала')
    if(segment&&length>partSize)return tooBig()
    await env.CREATOR_FILES.put(segment?'parts/'+actor.id+'/'+digest:keyOf(actor.id,digest),bytes)
    return reply({digest,size:length})
  }
  if(req.method!=='POST')return fail('Метод не поддерживается',405)
  if(Number(req.headers.get('content-length'))>650000)return fail('Слишком большой проект',413)
  const data=await req.json().catch(()=>null) as Data|null
  if(!data||typeof data.action!=='string'||encoder.encode(JSON.stringify(data)).length>650000)return fail('Нужна команда до 650 КБ')
  if(data.action==='recordStart')return fail('Служебная команда',403)
  if(data.action==='reserveAI'||data.action==='settleAI')return fail('Служебная команда',403)
  if(data.action==='assistantStatus')return reply({enabled:configured(env),workers:env.AI_PROVIDER==='workers-free'})
  if(data.action==='assistant')return ask(env,data,
    ticket=>send({action:'reserveAI',ticket},'assistant-budget'),
    async(ticket,actual)=>{await send({action:'settleAI',ticket,actual},'assistant-budget')})
  if(data.action==='compatibility'){
    if(!env.CREATOR_CHECK)return fail('Стенд ещё не подключён',503)
    const res=await env.CREATOR_CHECK.fetch(new Request('https://check/queue',{method:'POST'}))
    if(!res.ok)return fail('Стенд временно недоступен. Повторите проверку позже.',503)
    const status=await res.json() as {profiles?:unknown;ready?:boolean;paused?:boolean;capacity?:number;jobs?:unknown[]}
    // Expose only available versions and aggregate readiness to players.
    const profiles=Array.isArray(status.profiles)?status.profiles.filter((s:unknown)=>
      typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,210}$/.test(s)):undefined
    return reply({profiles,ready:status.ready===true,paused:status.paused===true,
      full:Array.isArray(status.jobs)&&!!status.capacity&&status.jobs.length>=status.capacity})
  }
  if(data.action==='testProgress'){
    const digest=String(data.digest)
    if(!hash.test(digest)||!env.CREATOR_FILES||!env.CREATOR_CHECK)return fail('Проверка недоступна',503)
    const key=keyOf(actor.id,digest)
    if(!await env.CREATOR_FILES.head(key))return fail('Архив не найден',404)
    const res=await env.CREATOR_CHECK.fetch(new Request('https://check/progress',{method:'POST',body:JSON.stringify({digest,key})}))
    const status=await res.json() as {digest?:string;report?:string;complete?:boolean;passed?:boolean}
    if(!res.ok||status.digest!==digest)return fail(status.report||'Ошибка проверки',503)
    return reply({complete:status.complete===true,passed:status.passed,stage:status.report})
  }
  if(data.action==='runner'){
    if(!actor.admin)return fail('Нет доступа',403)
    if(!env.CREATOR_CHECK)return fail('Стенд ещё не подключён',503)
    const command=data.command
    if(command!=='status'&&command!=='pause'&&command!=='resume')return fail('Неверная команда')
    try{
      const url='https://check/queue'+(command==='status'?'':'/'+command)
      const response=await env.CREATOR_CHECK.fetch(new Request(url,{method:'POST'}))
      if(response.ok)return reply(await response.json())
    }catch{}
    return fail('Стенд недоступен',503)
  }
  if(data.action==='parts'||data.action==='assemble'||data.action==='queue'){
    if(env.CREATOR_PAYMENTS==='disabled')return fail('Приём архивов отключён',503)
    if(!env.CREATOR_FILES||!env.CREATOR_CHECK||!(Number(env.CREATOR_BASE_RUB)>0))return fail('Приём архивов отключён',503)
    if(data.action==='queue'){
      const response=await multipart(env.CREATOR_FILES,actor.id,data)
      if(!response.ok)return response
      const {job}=await response.json() as {job?:Assembly}
      if(!job)return reply({digest:data.digest,size:data.size})
      return send(data,'assembly:'+actor.id+':'+job.digest)
    }
    return multipart(env.CREATOR_FILES,actor.id,data)
  }
  if(data.action.startsWith('room.')){
    if(data.action==='room.create')data.code=crypto.randomUUID()
    if(!/^[a-f0-9-]{36}$/.test(String(data.code)))return fail('Неверный код')
    return send(data,'room:'+data.code)
  }
  return send(data)
}

// Один объект на комнату. Отдельный объект ведёт реестр публикаций.
export class CreatorHub{
  db:Storage
  env:CreatorEnv&ShopEnv
  waiters=new Set<()=>void>()
  queue=Promise.resolve()
  constructor(state:{storage:Storage},env:CreatorEnv&ShopEnv){
    this.db=state.storage
    this.env=env.CREATOR_VPS_TOKEN?{...env,CREATOR_FILES:vpsFiles(env.CREATOR_VPS_TOKEN)}:env
  }
  async alarm(){
    const run=this.queue.then(async()=>{
      const job=await this.db.get<Assembly>('assembly')
      if(job){
        if(job.error){await this.db.delete('assembly');return}
        try{
          if(await advance(this.env.CREATOR_FILES!,job)){
            await this.db.delete('assembly')
            return
          }
        }catch(e){job.error=e instanceof Error?e.message:'Ошибка сборки'}
        await this.db.put('assembly',job)
        await this.db.setAlarm?.(Date.now()+(job.error?3600000:100))
        return
      }
      const room=await this.db.get<Room>('room')
      if(room){
        if(room.expires<=Date.now())await this.db.delete('room')
        return
      }
      if(!shopEnabled(this.env))return
      const releases=await this.db.list<Release>({prefix:'release:'})
      const pending=[...releases.values()].filter(r=>r.state==='pending'&&(r.checkUntil??0)>Date.now())
      if(!pending.length)return
      await this.db.setAlarm?.(Date.now()+60000)
      for(const r of pending){
        try{
          if(await this.verifyInvoice(r))await this.db.put('release:'+r.id,r)
        }catch{ /* Keep the same order for the next reconciliation. */ }
      }
    })
    this.queue=run.catch(()=>{})
    return run
  }
  async verifyInvoice(r:Release){
    const env=this.env
    if(!r.order)return false
    const inv=await lava<{shop_id:string;order_id:string;amount:number;status:string;url?:string}>(env,'invoice/status',{shopId:env.LAVA_SHOP_ID,orderId:r.order})
    if(inv.shop_id!==env.LAVA_SHOP_ID||inv.order_id!==r.order||Number(inv.amount)!==r.price)return false
    if(inv.status==='created'&&inv.url&&new URL(inv.url).protocol==='https:')r.url=inv.url
    if(inv.status==='success'){r.state='live';r.paidAt=Date.now()}
    if(['expired','fail'].includes(inv.status))r.state=r.cancelRequested?'withdrawn':'quote'
    if(r.state!=='pending')delete r.cancelRequested
    return true
  }
  async fetch(req:Request){
    const {actor,data}=await req.json() as {actor:Actor;data:Data}
    try{
      // A slow R2 write must not hold the relay open for status polls.
      if(data.action==='queue'){
        const active=await this.db.get<Assembly>('assembly')
        if(active&&!active.error)return reply({pending:true,groups:active.index})
      }
      if(data.action==='room.wait'){
        const current=await this.db.get<Room>('room')
        if(!current?.members.includes(actor.id)||current.expires<Date.now())return fail('Нет доступа к комнате',403)
        if(current.revision===data.revision){
          await new Promise<void>(resolve=>{
            const done=()=>{clearTimeout(timer);this.waiters.delete(done);resolve()}
            const timer=setTimeout(done,8000)
            this.waiters.add(done)
          })
        }
      }
      const run=this.queue.then(()=>{
        if(data.action==='reserveAI')return reserve(this.db,this.env,actor.id,data.ticket as Ticket|undefined)
        if(data.action==='settleAI')return settleAI(this.db,data.ticket as Ticket,Number(data.actual))
        return data.action==='queue'?this.enqueue(actor,data):String(data.action).startsWith('room.')?this.room(actor,data):this.market(actor,data)
      })
      this.queue=run.then(()=>{},()=>{})
      return await run
    }catch{return fail('Не удалось выполнить операцию Creator. Проверьте подключение сервисов.',503)}
  }
  async enqueue(a:Actor,d:Data){
    const job=await this.db.get<Assembly>('assembly')
    if(job?.error){
      await this.db.delete('assembly')
      return fail(job.error,409)
    }
    if(!job){
      const size=Number(d.size)
      if((await this.env.CREATOR_FILES!.head(keyOf(a.id,String(d.digest))))?.size===size)
        return reply({digest:d.digest,size})
      await this.db.setAlarm?.(Date.now()+100)
      await this.db.put('assembly',{owner:a.id,digest:d.digest,parts:d.parts,size,index:0})
    }
    return reply({pending:true,groups:job?.index??0})
  }
  async room(a:Actor,d:Data){
    let r=await this.db.get<Room>('room')
    if(d.action==='room.create'||d.action==='room.write'){
      try{
        const raw=JSON.stringify(d.book)
        if(encoder.encode(raw).length>524288)return fail('Книга больше 512 КБ')
        d.book=readBook(raw)
      }catch{return fail('Проверьте главы, задания и связи книги')}
    }
    if(d.action==='room.create'&&!r){
      r={owner:a.id,members:[a.id],revision:1,book:d.book,expires:Date.now()+86400000}
      await this.db.setAlarm?.(r.expires)
    }else{
      if(!r||r.expires<Date.now())return fail('Приглашение истекло',404)
      if(d.action==='room.join'&&!r.members.includes(a.id)){
        if(r.members.length>=8)return fail('В комнате уже восемь участников')
        r.members.push(a.id)
      }
      if(!r.members.includes(a.id))return fail('Нет доступа',403)
      if(d.action==='room.close'&&a.id===r.owner){
        await this.db.delete('room')
        for(const done of this.waiters)done()
        return reply({closed:true})
      }
      if(d.action==='room.wait')return reply({revision:r.revision,book:r.revision===d.revision?undefined:r.book})
      if(d.action==='room.write'){
        if(r.revision!==d.revision)return reply({conflict:true,revision:r.revision,book:r.book})
        r.book=d.book;r.revision++
      }else if(d.action!=='room.join')return fail('Нет доступа',403)
    }
    await this.db.put('room',r)
    for(const done of this.waiters)done()
    return reply({code:d.code,owner:r.owner===a.id,revision:r.revision,book:r.book})
  }
  async market(a:Actor,d:Data){
    const db=this.db,env=this.env
    const profiles=await db.list<Profile>({prefix:'profile:'})
    const releases=Array.from((await db.list<Release>({prefix:'release:'})).values())
    const profile=profiles.get('profile:'+a.id)??{nick:a.nick,bio:'',score:0,pro:false}
    const publicView=(r:Release)=>{
      const {votes:_votes,url,order:_order,...item}=r
      return {...item,...(r.owner===a.id&&r.state==='pending'&&!r.cancelRequested?{url}:{})}
    }
    const audit=async(what:string,id:string,reason:string)=>db.put('audit:'+crypto.randomUUID(),{by:a.id,at:Date.now(),what,id,reason})
    const rate=Number(env.CREATOR_MB_RUB??0),base=Number(env.CREATOR_BASE_RUB)
    type Prefs={favorites:string[];following:string[];installed:Record<string,string>}
    const prefs=await db.get<Prefs>('prefs:'+a.id)??{favorites:[],following:[],installed:{}}
    if(d.action==='issueCode'&&a.admin){
      const code=crypto.randomUUID()
      await db.put('coupon:'+code,{expires:Date.now()+30*86400000})
      await audit('coupon','new','Одно бесплатное размещение')
      return reply({code})
    }
    if(d.action==='resolve'&&a.admin&&typeof d.key==='string'&&d.key.startsWith('report:')){
      await audit('resolve',d.key,clean(d.reason))
      await db.delete(d.key)
      return reply({ok:true})
    }
    if(d.action==='list')return reply({admin:a.admin,me:a.id,profile,base,rate,compatibilityCheck:true,
      prefs,
      dashboard:a.admin?{
        authors:new Set(releases.filter(r=>r.state==='live').map(r=>r.owner)).size,
        downloads:releases.reduce((n,r)=>n+(r.downloads??0),0),
        revenue:releases.reduce((n,r)=>n+(r.paidAt?r.price:0),0),
        payments:releases.filter(r=>r.order).map(r=>({name:r.name,nick:r.nick,price:r.price,state:r.state,paidAt:r.paidAt,order:r.order})),
        reports:Array.from((await db.list<{text:string}>({prefix:'report:'})).entries()).map(([key,v])=>({key,...v}))
      }:undefined,
      uploadsEnabled:!!(env.CREATOR_FILES && env.CREATOR_CHECK && Number.isSafeInteger(base) && base>0 &&
        Number.isFinite(rate) && rate>=0 && env.CREATOR_PAYMENTS==='enabled' && shopEnabled(env)),
      profiles:Object.fromEntries([...profiles].map(([key,v])=>[key.slice(8),v])),
      catalog:releases.filter(r=>r.state==='live').map(publicRelease),
      mine:releases.filter(r=>r.owner===a.id).map(publicView),
      review:a.admin?releases.filter(r=>['review','live','blocked'].includes(r.state)).map(publicView):[]})
    if(d.action==='profile'){
      await db.put('profile:'+a.id,{...profile,nick:a.nick,bio:clean(d.bio,500)})
      return reply({ok:true})
    }
    if(d.action==='recordStart'){
      const live=releases.find(r=>r.digest===d.digest&&r.state==='live')
      if(live){
        const key='started:'+live.id+':'+a.id
        if(!await db.get(key)){
          await db.put('release:'+live.id,{...live,starts:(live.starts??0)+1})
          await db.put(key,true)
        }
      }
      return reply({ok:true})
    }
    if(d.action==='download'){
      const live=releases.find(r=>r.digest===d.digest&&r.state==='live')
      return live?reply({key:keyOf(live.owner,live.digest)}):fail('Выдача закрыта',403)
    }
    const reason=clean(d.reason,500)
    if(d.action==='submit'){
      if(!env.CREATOR_FILES||!env.CREATOR_CHECK||!Number.isSafeInteger(base)||base<=0||!Number.isFinite(rate)||rate<0)return fail('Нужны тарифы, хранилище и стенд проверки',503)
      const name=clean(d.name),version=clean(d.version,50),digest=clean(d.digest)
      if(!hash.test(digest)||!name||!version||d.rights!==true)return fail('Проверьте описание и права')
      const previous=releases.find(r=>r.id===d.previous&&r.owner===a.id&&r.state==='live')
      if(d.previous&&!previous)return fail('Обновить можно свою активную сборку',403)
      const existing=releases.find(r=>r.owner===a.id&&r.digest===digest&&!['withdrawn','rejected'].includes(r.state))
      if(existing)return reply({...publicView(existing),existing:true})
      if(env.CREATOR_PAYMENTS==='disabled')return fail('Приём архивов отключён',503)
      if(previous&&releases.some(r=>r.pack===previous.pack&&r.state==='review'))return fail('Обновление уже на проверке')
      const key=keyOf(a.id,digest)
      const object=await env.CREATOR_FILES.head(key)
      if(!object)return fail('Сначала загрузите архив')
      const check=await env.CREATOR_CHECK.fetch(new Request('https://check/validate',{method:'POST',body:JSON.stringify({key,digest})}))
      if(!check.ok)return fail('Стенд не завершил проверку',503)
      const result=await check.json() as {passed:boolean;digest:string;report:string;name:string;version:string}
      if(check.status===202&&result.digest===digest)return reply({state:'testing',reason:result.report},202)
      if(result.digest!==digest||result.passed!==true)return fail(clean(result.report,500)||'Проверка отклонена')
      if(result.name!==name||result.version!==version)return fail('Название или версия не совпадает с архивом. Обновите проект.')
      const id=crypto.randomUUID()
      const images=d.images??[]
      if(!Array.isArray(images)||images.length>4||images.some(s=>typeof s!=='string'||s.length>130000||!/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(s)))return fail('До четырёх изображений JPEG по 95 КиБ')
      if(images.length)await db.put('media:'+id,images)
      const release:Release={id,images:images.length,owner:a.id,nick:a.nick,name,version,digest,description:clean(d.description,1600),
        size:object.size,pack:previous?.pack??id,time:Date.now(),report:clean(result.report,2400),votes:{},
        tags:Array.isArray(d.tags)?[...new Set(d.tags.map(t=>clean(t,24)).filter(Boolean))].slice(0,6):[],
        price:previous?0:base+Math.ceil(rate*object.size/1048576),state:'review'}
      await db.put('profile:'+a.id,profile)
      await db.put('release:'+id,release)
      return reply(publicView(release))
    }
    const r=releases.find(r=>r.id===d.id)
    if(!r)return fail('Публикация не найдена',404)
    const mine=r.owner===a.id
    if(d.action==='media'&&(mine||a.admin||r.state==='live'))return reply({images:await db.get('media:'+r.id)??[]})
    if(d.action==='redeem'&&mine&&r.state==='quote'){
      const key='coupon:'+clean(d.code,40)
      const coupon=await db.get<{expires:number}>(key)
      if(!coupon||coupon.expires<Date.now())return fail('Код недействителен или уже использован')
      const redeem=async(tx:Storage)=>{
        await tx.delete(key)
        await tx.put('release:'+r.id,{...r,state:'live',price:0})
      }
      if(db.transaction)await db.transaction(redeem)
      else await redeem(db)
      await audit('redeem',r.id,'Промокод')
      return reply({state:'live'})
    }
    if(r.state==='live'){
      if(d.action==='favorite'||d.action==='follow'){
        const key=d.action==='favorite'?'favorites':'following'
        const value=key==='favorites'?r.pack:r.owner
        const set=new Set(prefs[key])
        if(d.on===true)set.add(value)
        else set.delete(value)
        prefs[key]=Array.from(set)
        await db.put('prefs:'+a.id,prefs)
        return reply({ok:true})
      }
      if(d.action==='installed'){
        if(prefs.installed[r.pack]!==r.id){
          prefs.installed[r.pack]=r.id
          r.downloads=(r.downloads??0)+1
          await db.put('prefs:'+a.id,prefs)
          await db.put('release:'+r.id,r)
        }
        return reply({ok:true})
      }
      if(d.action==='report'&&reason){
        await db.put('report:'+r.id+':'+a.id,{id:r.id,name:r.name,nick:a.nick,text:reason,at:Date.now()})
        return reply({ok:true})
      }
      if(d.action==='comment'&&reason&&!mine){
        r.comments=[{user:a.id,nick:a.nick,text:reason,at:Date.now()},...(r.comments??[]).filter(c=>c.user!==a.id)].slice(0,40)
        await db.put('release:'+r.id,r)
        return reply({ok:true})
      }
      if(d.action==='hideComment'&&a.admin&&reason){
        r.comments=r.comments?.filter(c=>c.user!==d.user)
        await audit('hideComment',r.id,reason)
        await db.put('release:'+r.id,r)
        return reply({ok:true})
      }
    }
    if(d.action==='vote'&&r.state==='live'&&!mine&&Number.isInteger(d.stars)&&Number(d.stars)>=1&&Number(d.stars)<=5){
      r.votes[a.id]=Number(d.stars)
    }else if(d.action==='pro'&&a.admin&&reason){
      const target=profiles.get('profile:'+r.owner)
      const score=Number(d.score)
      if(!target||!Number.isInteger(score)||score<0||score>100||d.pro&&score<80)return fail('Для Pro нужно от 80 баллов')
      await audit('trust',r.owner,reason)
      await db.put('profile:'+r.owner,{...target,score,pro:d.pro===true})
      return reply({ok:true})
    }else if(d.action==='review'&&a.admin&&r.state==='review'&&reason){
      if(d.approve===true && !d.free && r.pack===r.id && rate===0 && Number(d.price)!==r.price)return fail('Цена публикации фиксирована')
      await audit('review',r.id,reason)
      r.reason=reason
      if(d.approve!==true){r.state='rejected';r.rejectedAt=Date.now()}
      else if(r.pack!==r.id){
        const prior=releases.find(v=>v.pack===r.pack&&v.state==='live')
        if(!prior)return fail('Нет активной публикации для обновления')
        prior.state='previous'
        r.votes=prior.votes
        r.comments=prior.comments
        r.state='live'
        const publish=async(tx:Storage)=>{
          await tx.put('release:'+prior.id,prior)
          await tx.put('release:'+r.id,r)
        }
        if(db.transaction)await db.transaction(publish)
        else await publish(db)
        return reply({ok:true,state:r.state})
      }else if(d.free===true){
        await audit('free',r.id,reason)
        r.price=0;r.state='live'
      }else{
        const price=Number(d.price)
        if(!Number.isSafeInteger(price)||price<1)return fail('Проверьте цену')
        if(price!==r.price)await audit('price',r.id,r.price+' → '+price+' ₽ · '+reason)
        r.price=price;r.state='quote'
      }
    }else if(d.action==='pay'&&mine&&r.state==='quote'&&d.confirm===r.price&&d.coins===true&&env.COIN_STORE==='enabled'){
      if(env.CREATOR_PAYMENTS!=='enabled'||!shopEnabled(env))return fail('Платежи Creator отключены',503)
      // This branch is explicitly requested by the HC client.
      const id='creator-'+r.id
      const result=await wallet(env,{action:'spend',uid:a.id,id,item:'Публикация · '+r.name,sum:r.price})
      if(result.error)return fail(result.error,409)
      r.order=id
      r.state='live'
      r.paidAt=Date.now()
    }else if(d.action==='pay'&&mine&&r.state==='quote'&&d.confirm===r.price){
      if(env.CREATOR_PAYMENTS!=='enabled'||!shopEnabled(env))return fail('Платежи Creator отключены',503)
      r.order='creator-'+crypto.randomUUID()
      delete r.url
      r.checkUntil=Date.now()+86400000
      await db.setAlarm?.(Date.now()+60000)
      r.state='pending'
      await db.put('release:'+r.id,r)
      try{
        const invoice=await lava<{url:string}>(env,'invoice/create',{shopId:env.LAVA_SHOP_ID,sum:r.price,orderId:r.order,comment:'Hytpotchi Creator '+r.name})
        if(new URL(invoice.url).protocol!=='https:')throw Error('Нет адреса оплаты')
        r.url=invoice.url
      }catch(e){
        if(e instanceof InvoiceDeclined){
          r.state='quote'
          delete r.order
          delete r.checkUntil
          await db.put('release:'+r.id,r)
          return fail(e.message,e.status)
        }
        return fail('Ответ об оплате не получен. Проверьте статус счёта в публикациях.',503)
      }
    }else if(d.action==='cancelPayment'&&mine&&r.state==='quote'){
      r.state='withdrawn'
    }else if(d.action==='cancelPayment'&&mine&&r.state==='pending'&&r.order){
      r.cancelRequested=true
      if(!await this.verifyInvoice(r))return fail('Не совпадают данные счёта')
    }else if(d.action==='status'&&mine&&r.state==='pending'&&r.order){
      if(!await this.verifyInvoice(r))return fail('Не совпадают данные счёта')
    }else if(d.action==='withdraw'&&mine&&r.state==='live')r.state='withdrawn'
    else if(d.action==='block'&&a.admin&&reason&&r.state==='live'){
      await audit('block',r.id,reason)
      r.state='blocked';r.reason=reason
    }else return fail('Действие недоступно',403)
    await db.put('release:'+r.id,r)
    return reply({ok:true,url:mine&&r.state==='pending'&&!r.cancelRequested?r.url:undefined,state:r.state})
  }
}
