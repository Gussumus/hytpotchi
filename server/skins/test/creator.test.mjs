import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CreatorHub,creatorRoute} from '../src/creator.ts'
import verifier from '../../creator-check/src/index.ts'
import {zipSync,strToU8} from 'fflate'

import {createHash,randomBytes} from 'node:crypto'
const sha=b=>createHash('sha256').update(b).digest('hex')
const alice={id:'a',nick:'Alice',admin:false},bob={id:'b',nick:'Bob',admin:false},admin={id:'admin',nick:'Staff',admin:true}
function fixture(){
 const hubs=new Map(),files=new Map()
 const env={
  CREATOR:{idFromName:n=>n,get:n=>{
    if(!hubs.has(n)){
      const m=new Map()
      const storage={get:async k=>structuredClone(m.get(k)),put:async(k,v)=>m.set(k,structuredClone(v)),
        delete:async k=>m.delete(k),list:async({prefix})=>structuredClone(new Map([...m].filter(([k])=>k.startsWith(prefix))))}
      hubs.set(n,new CreatorHub({storage},env))
    }
    return hubs.get(n)
  }},
  CREATOR_FILES:{
   head:async k=>files.has(k)?{size:files.get(k).byteLength}:null,
   put:async(k,v,opts)=>{
    const bytes=await new Response(v).arrayBuffer()
    if(opts)assert.equal(sha(new Uint8Array(bytes)),opts.sha256)
    files.set(k,bytes)
   },
   get:async(k,{range}={})=>{
    if(!files.has(k))return null
    const bytes=files.get(k)
    const slice=!range?bytes:range.suffix?bytes.slice(-range.suffix):bytes.slice(range.offset,range.offset+range.length)
    return {size:bytes.byteLength,body:new Response(slice).body,arrayBuffer:async()=>slice}
   }
  },
  CREATOR_CHECK:{fetch:async r=>verifier.fetch(r,{
    FILES:env.CREATOR_FILES,
    REQUIRE_LAUNCH:'no'
  })},
  CREATOR_BASE_RUB:'100',CREATOR_MB_RUB:'2',LAVA_SHOP_ID:'unit',LAVA_SECRET_KEY:'test'
 }
 const call=async(actor,action,payload={},status=200)=>{
   const response=await creatorRoute(new Request('https://unit/api/creator',{method:'POST',body:JSON.stringify({action,...payload})}),env,actor)
   const result=await response.json()
   assert.equal(response.status,status,JSON.stringify(result))
   return result
 }
 const upload=async(bytes)=>{
   const digest=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex')
   const response=await creatorRoute(new Request('https://unit/api/creator/files/'+digest,{method:'PUT',body:bytes}),env,alice)
   assert.equal(response.status,200)
   return digest
 }
 return {env,call,upload}
}
test('relay limit applies even without Content-Length and disabled markets reject uploads',async()=>{
 const {env}=fixture()
 const put=()=>creatorRoute(new Request('https://unit/api/creator/files/'+'a'.repeat(64),{method:'PUT',body:new Uint8Array(4194305)}),env,alice)
 assert.equal((await put()).status,413)
 env.CREATOR_PAYMENTS='disabled'
 assert.equal((await put()).status,503)
 delete env.CREATOR_PAYMENTS
 env.CREATOR_BASE_RUB='0'
 assert.equal((await put()).status,503)
})
test('closing submissions also stops previously uploaded archives entering review',async()=>{
 const {call,env,upload}=fixture()
 const digest=await upload(archive('1'))
 env.CREATOR_PAYMENTS='disabled'
 await call(alice,'submit',{name:'Pack',rights:true,version:'1',digest},503)
 assert.deepEqual((await call(admin,'list')).review,[])
})
test('room invitations, concurrent writes, wakeup, close',async()=>{
 const {call}=fixture()
 const chapter={id:'one',title:'One',color:'#ffffff',quests:[]}
 const book={format:1,chapters:[chapter]}
 await call(alice,'room.create',{book:{format:1,chapters:[{id:'one'}]}},400)
 const {code}=await call(alice,'room.create',{book})
 await call(bob,'room.write',{code,revision:1,book},403)
 await call(bob,'room.join',{code})
 await call(bob,'room.write',{code,revision:1,book:{format:1,chapters:[]}},400)
 assert.equal((await call(alice,'room.join',{code})).revision,1)
 const pending=call(alice,'room.wait',{code,revision:1})
 const update=await call(bob,'room.write',{code,revision:1,book:{...book,chapters:[{...chapter,id:'two'}]}})
 assert.equal(update.revision,2)
 assert.equal((await pending).revision,2)
 assert.equal((await call(alice,'room.write',{code,revision:1,book})).conflict,true)
 await call(bob,'room.close',{code},403)
 await call(alice,'room.close',{code})
 await call(bob,'room.join',{code},404)
})
function archive(versionId,extra={}){
 return zipSync({'modrinth.index.json':strToU8(JSON.stringify({versionId,name:'Pack',game:'minecraft',formatVersion:1,
  dependencies:{minecraft:'1.20.1',forge:'47.4.10'},files:[]})),
  'overrides/config/settings.json':strToU8('{}'),
  'overrides/scripts/example.zs':strToU8('// test'),
  'overrides/patchouli_books/demo/book.json':strToU8('{}'),
  'overrides/datapacks/demo/pack.mcmeta':strToU8('{}'),
  'overrides/global_packs/demo/pack.mcmeta':strToU8('{}'),...extra})
}
test('multipart resumes, isolates owners, verifies the assembled hash and serves ranges',async t=>{
 const {call,env}=fixture()
 Object.assign(env,{CREATOR_BASE_RUB:'199',CREATOR_MB_RUB:'0',CREATOR_PAYMENTS:'enabled'})
 const previous=globalThis.FixedLengthStream
 globalThis.FixedLengthStream=class extends TransformStream{constructor(){super()}}
 t.after(()=>{globalThis.FixedLengthStream=previous})
 const n=3145728
 const bytes=archive('1',{'overrides/resourcepacks/large.zip':[randomBytes(n*2+71),{level:0}]})
 const chunks=[bytes.slice(0,n),bytes.slice(n,n*2),bytes.slice(n*2)]
 const plan={digest:sha(bytes),size:bytes.length,parts:chunks.map(sha)}
 const route=(path,body)=>creatorRoute(new Request('https://unit/api/creator/files/'+path,body?{method:'PUT',body}:{}),env,alice)
 const put=(i,b=chunks[i])=>route(plan.parts[i]+'/part',b)
 assert.equal((await put(0)).status,200)
 assert.equal((await put(1,chunks[0])).status,400)
 assert.deepEqual((await call(alice,'parts',plan)).missing,[1,2])
 assert.deepEqual((await call(bob,'parts',plan)).missing,[0,1,2])
 await call(alice,'assemble',plan,409)
 await put(1);await put(2)
 await call(alice,'assemble',{...plan,digest:'a'.repeat(64)},409)
 await call(alice,'assemble',plan)
 assert.deepEqual((await call(alice,'parts',plan)).missing,[])
 const release=await call(alice,'submit',{name:'Pack',rights:true,version:'1',digest:plan.digest})
 assert.equal(release.size,bytes.length)
 assert.equal((await route(plan.digest+'/0')).status,403)
 assert.equal(release.price,199)
 const id=release.id
 const review={id,approve:true,reason:'checked'}
 await call(admin,'review',{...review,price:200},400)
 await call(admin,'review',{...review,price:199})
 let invoices=0
 t.mock.method(globalThis,'fetch',async(url,params)=>{
   const req=JSON.parse(params.body)
   if(String(url).endsWith('/create')){
     invoices++
     return Response.json({data:{url:'https://test.invalid/pay'}})
   }
   return Response.json({data:{status:'success',shop_id:'unit',order_id:req.orderId,amount:199}})
 })
 await call(alice,'pay',{id,confirm:199})
 await call(bob,'download',{digest:plan.digest},403)
 await env.CREATOR.get('market').alarm()
 await env.CREATOR.get('market').alarm()
 assert.equal(invoices,1)
 assert.deepEqual((await call(bob,'list')).catalog.map(item=>item.id),[id])
 const received=createHash('sha256')
 for(const i of [0,1,2]){
   const response=await creatorRoute(new Request('https://unit/api/creator/files/'+plan.digest+'/'+i),env,bob)
   assert.equal(response.status,200)
   received.update(new Uint8Array(await response.arrayBuffer()))
 }
 assert.equal(received.digest('hex'),plan.digest)
 await call(bob,'installed',{id})
 for(const i of [0,1,2])assert.equal(sha(new Uint8Array(await (await route(plan.digest+'/'+i)).arrayBuffer())),plan.parts[i])
 assert.equal((await route(plan.digest+'/3')).status,416)
})
test('512 MiB boundary streams 171 parts without allocating the whole file',async t=>{
 const {env,call}=fixture()
 const previous=globalThis.FixedLengthStream
 globalThis.FixedLengthStream=class extends TransformStream{constructor(){super()}}
 t.after(()=>{globalThis.FixedLengthStream=previous})
 const chunk=new Uint8Array(3145728),end=chunk.subarray(0,2097152)
 const parts=Array(170).fill(sha(chunk)).concat(sha(end))
 const expected=createHash('sha256')
 for(let i=0;i<170;i++)expected.update(chunk)
 const digest=expected.update(end).digest('hex')
 const size=512*1048576
 let transferred=0
 const plan={size,digest,parts}
 const first=await call(alice,'parts',plan)
 assert.equal(first.next,30)
 assert.equal(first.missing.length,30)
 assert.equal((await call(alice,'parts',{...plan,offset:150})).missing.length,21)
 let complete=false
 env.CREATOR_FILES.head=async k=>complete&&k.startsWith('uploads/')?{size}:null
 const tail=parts.at(-1)
 env.CREATOR_FILES.get=async k=>{
   if(k.includes('bundle-')){
     const last=k.endsWith('-10')
     return {size:last?32*1048576:48*1048576,body:new ReadableStream({start(c){
       for(let i=0;i<(last?10:16);i++)c.enqueue(chunk)
       if(last)c.enqueue(end)
       c.close()
     }})}
   }
   const data=k.endsWith(tail)?end:chunk
   return {size:data.length,body:new ReadableStream({start(c){c.enqueue(data);c.close()}})}
 }
 env.CREATOR_FILES.put=async(k,body,options)=>{
   if(!options){
     let length=0
     for await(const data of body)length+=data.length
     assert.equal(length,k.endsWith('-10')?32*1048576:48*1048576)
     return
   }
   const actual=createHash('sha256')
   for await(const data of body){transferred+=data.length;actual.update(data)}
   assert.equal(actual.digest('hex'),options.sha256)
   complete=true
 }
 const worker=env.CREATOR.get('assembly:a:'+digest)
 for(let i=0;i<12;i++){
   const pending=await call(alice,'queue',plan)
   assert.equal(pending.pending,true)
   assert.equal(pending.groups,i)
   const running=worker.alarm()
   const poll=await call(alice,'queue',plan)
   assert.ok(poll.pending||poll.digest===digest)
   await running
 }
 assert.equal((await call(alice,'queue',plan)).digest,digest)
 assert.equal(transferred,size)
})
test('streaming verifier accepts a large compressed override and rejects a different digest',async()=>{
 const {env,upload,call}=fixture()
 const bytes=archive('1',{'overrides/resourcepacks/big.zip':new Uint8Array(32*1048576)})
 const digest=await upload(bytes)
 const result=await call(alice,'submit',{name:'Pack',rights:true,version:'1',digest})
 assert.equal(result.state,'review')
 const fake='b'.repeat(64)
 await env.CREATOR_FILES.put('uploads/a/'+fake,bytes)
 await call(alice,'submit',{name:'Pack',rights:true,version:'1',digest:fake},400)
 await call(alice,'parts',{digest,parts:[digest],size:512*1048576+1},400)
})
test('runner queues verified bytes once and gates moderation by digest',async t=>{
 const {env,upload,call}=fixture()
 const bytes=archive('1')
 const digest=await upload(bytes)
 const body={name:'Pack',rights:true,version:'1',digest}
 env.CREATOR_CHECK.fetch=r=>verifier.fetch(r,{CREATOR_VPS_TOKEN:'storage',RUNNER_TOKEN:'runner'})
 let status=404,uploads=0,answer={}
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   if(url.startsWith('https://hytpotchi.hugitorch.ru/creator-store/')){
     assert.equal(init.headers.get('Authorization'),'Bearer storage')
     return new Response(init.method==='HEAD'?null:bytes,{status:init.headers.has('Range')?206:200,headers:{'content-length':String(bytes.length)}})
   }
   assert.equal(url,'https://hytpotchi.hugitorch.ru/creator-runner/jobs/'+digest)
   assert.equal(init.headers.Authorization,'Bearer runner')
   assert.equal(init.redirect,'error')
   if(init.method==='PUT'){
     uploads++
     assert.equal(sha(new Uint8Array(await new Response(init.body).arrayBuffer())),digest)
     status=202
   }
   return Response.json(answer,{status})
 })
 for(let i=0;i<2;i++)assert.equal((await call(alice,'submit',body,202)).state,'testing')
 assert.equal(uploads,1)
 answer={digest,stage:'Подготовка',position:1}
 assert.equal((await call(alice,'testProgress',{digest})).stage,'Подготовка · место 1')
 await call(bob,'testProgress',{digest},404)
 status=200
 answer={digest,passed:false,report:'Нет образа для этой версии игры и загрузчика'}
 assert.deepEqual(await call(alice,'testProgress',{digest}),{complete:true,passed:false,stage:answer.report})
 assert.equal((await call(admin,'list')).review.length,0)
 answer={passed:true,digest:'a'.repeat(64)}
 await call(alice,'testProgress',{digest},503)
 await call(alice,'submit',body,400)
 answer={passed:false,digest}
 await call(alice,'submit',body,400)
 answer={passed:true,digest,report:'OK'}
 assert.deepEqual(await call(alice,'testProgress',{digest}),{complete:true,passed:true,stage:'OK'})
 // A successful game test alone must never create a submission or an invoice.
 assert.deepEqual((await call(alice,'list')).mine,[])
 assert.deepEqual((await call(admin,'list')).review,[])
 await call(alice,'submit',{...body,version:'different'},400)
 assert.deepEqual((await call(admin,'list')).review,[])
 const first=await call(alice,'submit',body)
 assert.equal(first.state,'review')
 assert.equal((await call(alice,'submit',body)).id,first.id)
 assert.deepEqual((await call(admin,'list')).review.map(r=>r.id),[first.id])
 await call(admin,'review',{id:first.id,approve:false,reason:'Revise the description'})
 assert.deepEqual((await call(admin,'list')).review,[])
 const retry=await call(alice,'submit',{...body,description:'Revised'})
 assert.equal(retry.state,'review')
 assert.notEqual(retry.id,first.id)
 assert.deepEqual((await call(admin,'list')).review.map(r=>r.id),[retry.id])
 assert.deepEqual((await call(bob,'list')).catalog,[])
 assert.equal(uploads,1)
})
test('preflight reveals runtime versions without disclosing queued submissions',async()=>{
 const {env,call}=fixture()
 const profiles=['1.20.1','1.20.1-forge-47.4.28']
 env.CREATOR_CHECK.fetch=async req=>{
   assert.equal(new URL(req.url).pathname,'/queue')
   return Response.json({profiles:[...profiles,'/private',null],ready:true,paused:false,
     jobs:[{digest:'private',stage:'private'}],capacity:1,free:45,blockers:['private']})
 }
 assert.equal((await call(alice,'list')).compatibilityCheck,true)
 assert.deepEqual(await call(alice,'compatibility'),{profiles,ready:true,paused:false,full:true})
 env.CREATOR_CHECK.fetch=async()=>Response.json({ready:true,capacity:4,jobs:[]})
 assert.equal((await call(alice,'compatibility')).profiles,undefined)
 env.CREATOR_CHECK.fetch=async()=>new Response(null,{status:503})
 assert.match((await call(alice,'compatibility',{},503)).error,/Стенд/)
})
test('a failed store request returns actionable JSON and can be retried',async t=>{
 const {env,call}=fixture()
 const digest='a'.repeat(64),payload={size:1,digest,parts:[digest]}
 env.CREATOR_VPS_TOKEN='unit'
 let status=507
 t.mock.method(globalThis,'fetch',async()=>new Response(null,{status}))
 assert.match((await call(alice,'parts',payload,507)).error,/места/)
 status=502
 assert.match((await call(alice,'parts',payload,503)).error,/хранилище/i)
 status=404
 assert.deepEqual((await call(alice,'parts',payload)).missing,[0])
})
test('assistant requires consent, strips unrelated context and reserves one budget for all players',async t=>{
 const {env,call}=fixture()
 const data={task:'Сборка',prompt:'Космос',version:'1.20.1',loader:'forge',consent:true,logs:'private'}
 assert.equal((await call(alice,'assistantStatus')).enabled,false)
 await call(alice,'assistant',data,503)
 Object.assign(env,{AI_KEY:'fixture',AI_MODEL:'test',AI_ENDPOINT:'https://unit.invalid/chat/completions',
   AI_MONTHLY_KOPECKS:'20',AI_MAX_CALL_KOPECKS:'10',AI_DAILY_REQUESTS:'1'})
 await call(alice,'reserveAI',{},403)
 await call(alice,'assistant',{...data,consent:false},400)
 let count=0
 t.mock.method(globalThis,'fetch',async(url,params)=>{
   count++
   assert.equal(url,env.AI_ENDPOINT)
   assert.equal(params.headers.Authorization,'Bearer fixture')
   assert.equal(params.body.includes('private'),false)
   assert.equal(params.body.includes('fixture'),false)
   if(count===2)return new Response('unavailable',{status:503})
   return Response.json({choices:[{message:{content:JSON.stringify({answer:'Готово',mods:['ad-astra','../bad','ad-astra']})}}]})
 })
 assert.deepEqual((await call(alice,'assistant',data)).mods,['ad-astra'])
 await call(alice,'assistant',data,429)
 await call(bob,'assistant',data,502)
 await call(admin,'assistant',data,429)
 assert.equal(count,2)
})
test('assistant concurrent reservations cannot overspend',async t=>{
 const {env,call}=fixture()
 Object.assign(env,{AI_KEY:'fixture',AI_MODEL:'test',AI_ENDPOINT:'https://unit.invalid/chat',
   AI_MONTHLY_KOPECKS:'10',AI_MAX_CALL_KOPECKS:'10',AI_DAILY_REQUESTS:'5'})
 let count=0
 t.mock.method(globalThis,'fetch',async()=>{count++;return Response.json({choices:[{message:{content:'{"answer":"ok"}'}}]})})
 const data={task:'Квесты',prompt:'Ферма',version:'1.20.1',loader:'forge',consent:true}
 await Promise.all([call(alice,'assistant',data),call(bob,'assistant',data,429)])
 assert.equal(count,1)
})
test('Workers AI routes launcher questions, normalizes both formats and protects the shared meter',async t=>{
 const {env,call}=fixture()
 const models=[]
 const data={task:'launcher',prompt:'Где каталог?',screen:'home',consent:true}
 Object.assign(env,{AI_PROVIDER:'workers-free',AI_DAILY_NEURONS:'9000',AI_DAILY_REQUESTS:'20',
   AI:{run:async(model,input)=>{
     models.push(model)
     if(model.includes('granite')){
       assert.equal(input.max_tokens,320)
       return {response:'Откройте каталог.',usage:{prompt_tokens:1000,completion_tokens:250}}
     }
     assert.equal(input.max_completion_tokens,800)
     assert.equal(input.chat_template_kwargs.enable_thinking,false)
     return {choices:[{message:{content:'<think>hidden</think>Проверьте журнал.'}}],usage:{prompt_tokens:1000,completion_tokens:250}}
   }}})
 t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected network')})
 assert.equal((await call(alice,'assistantStatus')).workers,true)
 await call(alice,'assistant',{...data,consent:false},400)
 await call(bob,'settleAI',{ticket:{units:10000},actual:0},403)
 assert.equal((await call(alice,'assistant',data)).model,'Granite 4.0 Micro')
 assert.equal((await call(alice,'assistant',{...data,prompt:'Почему вылетает игра?'})).answer,'Проверьте журнал.')
 assert.deepEqual(models,['@cf/ibm-granite/granite-4.0-h-micro','@cf/zai-org/glm-4.7-flash'])
 const meter=await env.CREATOR.get('assistant-budget').db.get('neurons')
 assert.equal(meter.units,4082+14600)
 assert.equal(globalThis.fetch.mock.callCount(),0)
})
test('Workers AI refuses over-budget jobs, keeps failed reservations and never retries via paid API',async t=>{
 const {env,call}=fixture()
 let count=0
 Object.assign(env,{AI_PROVIDER:'workers-free',AI_DAILY_NEURONS:'1',AI_DAILY_REQUESTS:'20',
   AI_ENDPOINT:'https://unit.invalid/chat',AI_MODEL:'test',AI_KEY:'fixture',AI_MONTHLY_KOPECKS:'100',AI_MAX_CALL_KOPECKS:'1',
   AI:{run:async()=>{count++;throw Error('unavailable')}}})
 t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected network')})
 const data={task:'launcher',prompt:'Как запустить игру?',screen:'home',consent:true}
 await call(alice,'assistant',data,429)
 assert.equal(count,0)
 env.AI_DAILY_NEURONS='9000'
 await call(alice,'assistant',data,502)
 assert.ok((await env.CREATOR.get('assistant-budget').db.get('neurons')).units>0)
 assert.equal(count,1)
 assert.equal(globalThis.fetch.mock.callCount(),0)
})
test('only owner can control the isolated queue',async t=>{
 const {env,call}=fixture()
 env.CREATOR_CHECK.fetch=r=>verifier.fetch(r,{RUNNER_TOKEN:'runner'})
 await call(alice,'runner',{command:'pause'},403)
 await call(admin,'runner',{command:'other'},400)
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   assert.equal(init.headers.Authorization,'Bearer runner')
   assert.equal(init.method,url.endsWith('/queue')?'GET':'POST')
   return Response.json({paused:url.endsWith('/pause')})
 })
 for(const command of ['pause','resume','status'])assert.equal((await call(admin,'runner',{command})).paused,command==='pause')
})
test('archive warnings distinguish similar mods and rejected private files',async()=>{
 const {call,upload}=fixture()
 const submit=async(files,status)=>call(alice,'submit',{name:'Pack',rights:true,version:'1',digest:await upload(archive('1',files))},status)
 await submit({'overrides/config/accounts.json':strToU8('{}')},400)
 await submit({'overrides/config/data.txt':new Uint8Array([127,69,76,70])},400)
 const r=await submit({'overrides/mods/a-1.0.jar':strToU8('example'),'overrides/mods/a-2.0.jar':strToU8('example')},200)
 assert.match(r.report,/Возможные дубликаты/)
})
test('invalid archives and mismatched versions cannot enter review',async()=>{
 const {call,upload}=fixture()
 for(const bytes of [Buffer.from('bad'),archive('2'),archive('1',{'overrides/saves/world/level.dat':strToU8('private')})]){
   const digest=await upload(bytes)
   await call(alice,'submit',{name:'Pack',rights:true,version:'1',digest},400)
 }
 assert.equal((await call(admin,'list')).review.length,0)
})
test('only author can cancel publication and a confirmed payment wins',async t=>{
 const {call,env,upload}=fixture()
 env.CREATOR_PAYMENTS='enabled'
 const digest=await upload(archive('1'))
 let status='created'
 t.mock.method(globalThis,'fetch',async(url,params)=>Response.json({data:{
   url:'https://test.invalid/pay',status,shop_id:'unit',order_id:JSON.parse(params.body).orderId,amount:120
 }}))
 for(const result of ['quote','expired','success']){
   const {id}=await call(alice,'submit',{name:'Pack',rights:true,version:'1',digest})
   await call(admin,'review',{id,price:120,approve:true,reason:'checked'})
   await call(bob,'cancelPayment',{id},403)
   if(result==='quote'){
     assert.equal((await call(alice,'cancelPayment',{id})).state,'withdrawn')
     continue
   }
   status='created'
   await call(alice,'pay',{id,confirm:120})
   assert.equal((await call(alice,'cancelPayment',{id})).url,undefined)
   status=result
   assert.equal((await call(alice,'status',{id})).state,result==='success'?'live':'withdrawn')
 }
})
test('invoice rejection permits retry, ambiguous failure keeps the original order',async t=>{
 const {call,env,upload}=fixture()
 const digest=await upload(archive('1'))
 const {id}=await call(alice,'submit',{name:'Pack',rights:true,version:'1',digest})
 await call(admin,'review',{id,price:120,approve:true,reason:'checked'})
 env.CREATOR_PAYMENTS='enabled'
 let count=0,order
 t.mock.method(globalThis,'fetch',async(url,params)=>{
   const req=JSON.parse(params.body)
   if(String(url).endsWith('/create')){
     count++
     if(count===1)return Response.json({error:'invalid amount'},{status:422})
     order=req.orderId
     throw Error('lost response')
   }
   assert.equal(req.orderId,order)
   return Response.json({data:{status:'success',shop_id:'unit',order_id:order,amount:120}})
 })
 await call(alice,'pay',{id,confirm:120},502)
 assert.equal((await call(alice,'list')).mine[0].state,'quote')
 await call(alice,'pay',{id,confirm:120},503)
 await call(alice,'pay',{id,confirm:120},403)
 assert.equal((await call(alice,'status',{id})).state,'live')
 assert.equal(count,2)
})
test('market moderation, price confirmation, payment, update and blocking',async t=>{
 const {call,env,upload}=fixture()
 const digest=await upload(archive('1'))
 const body={name:'Pack',rights:true,version:'1',digest}
 const {id}=await call(alice,'submit',body)
 const duplicate=await call(alice,'submit',body)
 assert.equal(duplicate.id,id)
 assert.equal(duplicate.existing,true)
 await call(bob,'download',{digest},403)
 const review={id,price:120,approve:true,reason:'checked'}
 await call(bob,'review',review,403)
 await call(admin,'review',review)
 await call(alice,'pay',{id,confirm:100},403)
 await call(alice,'pay',{id,confirm:120},503)
 env.CREATOR_PAYMENTS='enabled'
 let invoices=0
 t.mock.method(globalThis,'fetch',async(url,params)=>{
  const req=JSON.parse(params.body)
  if(String(url).endsWith('/create')){invoices++;return Response.json({data:{url:'https://test.invalid/pay'}})}
  return Response.json({data:{status:'success',shop_id:'unit',order_id:req.orderId,amount:120}})
 })
 await call(alice,'pay',{id,confirm:120})
 await call(alice,'pay',{id,confirm:120},403)
 await env.CREATOR.get('market').alarm()
 assert.equal(invoices,1)
 await call(bob,'vote',{id,stars:5})
 await call(admin,'pro',{id,score:79,pro:true,reason:'test'},400)
 await call(admin,'pro',{id,score:81,pro:true,reason:'test'})
 const view=await call(bob,'list')
 assert.equal(view.catalog[0].rating,5)
 assert.equal(view.profiles.a.pro,true)
 assert.equal(view.review.length,0)
 await call(bob,'recordStart',{digest},403)
 for(let i=0;i<2;i++){
   const res=await creatorRoute(new Request('https://unit/api/creator/files/'+digest+'/0'),env,bob)
   assert.equal(res.status,200)
   await res.arrayBuffer()
   await call(bob,'installed',{id})
 }
 const stats=(await call(alice,'list')).mine.find(r=>r.id===id)
 assert.equal(stats.starts,1)
 assert.equal(stats.downloads,1)
 const next=await call(alice,'submit',{...body,previous:id,version:'2',digest:await upload(archive('2'))})
 assert.equal(next.price,0)
 await call(bob,'download',{digest})
 await call(admin,'review',{...review,id:next.id})
 await call(bob,'download',{digest},403)
 await call(admin,'block',{id:next.id,reason:'issue'})
 await call(bob,'download',{digest:next.digest},403)
 assert.equal((await call(alice,'list')).catalog.length,0)
})
