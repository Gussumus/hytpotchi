// Private service binding. No public route and no execution of code from a modpack.
import {createHash} from 'node:crypto'
import {vpsFiles} from '../../skins/src/creatorVps.ts'
type Env = {
  FILES?:{get(key:string,options?:{range:{suffix:number}}):Promise<{size:number;body:ReadableStream<Uint8Array>;arrayBuffer():Promise<ArrayBuffer>}|null>}
  CREATOR_VPS_TOKEN?:string
  RUNNER_TOKEN?:string
  REQUIRE_LAUNCH?:string
}
const MiB=1024*1024
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:false})
function requireValue(value:unknown,message:string):asserts value{
  if(!value)throw new Error(message)
}
const table=Uint32Array.from({length:256},(_,i)=>{
  let v=i
  for(let n=0;n<8;n++)v=(v&1)?0xedb88320^(v>>>1):v>>>1
  return v>>>0
})
function cursor(stream:ReadableStream<Uint8Array>){
  const reader=stream.getReader(),hash=createHash('sha256')
  let pending:Uint8Array=new Uint8Array()
  async function take(n:number){
    const out=new Uint8Array(n)
    for(let i=0;i<n;){
      if(!pending.length){
        const {done,value}=await reader.read()
        requireValue(!done,'Архив обрезан')
        pending=value
        hash.update(value)
      }
      const k=Math.min(n-i,pending.length)
      out.set(pending.subarray(0,k),i)
      pending=pending.subarray(k)
      i+=k
    }
    return out
  }
  async function entry(length:number,method:number,size:number,index:boolean){
    let left=length
    const raw=new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(c){
        const n=Math.min(left,65536)
        if(n)c.enqueue(await take(n))
        left-=n
        if(!left)c.close()
      }
    })
    const data=method===8?raw.pipeThrough(new DecompressionStream('deflate-raw')):raw
    const r=data.getReader(),out=new Uint8Array(index?size:Math.min(size,4))
    let pos=0,v=0xffffffff
    for(;;){
      const {done,value}=await r.read()
      if(done)break
      requireValue(pos+value.length<=size,'Превышен размер файла')
      if(pos<out.length)out.set(value.subarray(0,out.length-pos),pos)
      pos+=value.length
      for(let i=0;i<value.length;i++)v=(v>>>8)^table[(v^value[i])&255]
    }
    requireValue(!left&&pos===size,'Неверный размер файла')
    return {data:out,crc:(v^0xffffffff)>>>0}
  }
  return {take,entry,async finish(){
    requireValue(!pending.length&&(await reader.read()).done,'Лишние данные')
    return hash.digest('hex')
  }}
}
function checkPath(path:string){
  const parts=path.split('/')
  // Windows forbids all ASCII control characters in archive path components.
  requireValue(path.length<=240&&parts.every(p=>p&&p!=='.'&&p!=='..'&&
    // oxlint-disable-next-line no-control-regex
    !/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(p)&&!/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)),'Некорректный путь в архиве')
}
function addPath(names:Set<string>,path:string){
  checkPath(path)
  const key=path.normalize('NFC').toLowerCase()
  requireValue(!names.has(key),'Повтор пути '+path)
  names.add(key)
}
function content(path:string){
  return /^(mods\/[^/]+\.jar|(resourcepacks|shaderpacks)\/[^/]+\.zip)$/i.test(path)
}

// The Studio exporter writes ordinary single-disk ZIPs without a comment.
export async function inspectPack(buffer:ArrayBuffer){
  return inspectStream(new Response(buffer).body!,buffer.byteLength,buffer.slice(-2097152))
}
async function inspectStream(stream:ReadableStream<Uint8Array>,lengthTotal:number,buffer:ArrayBuffer,digest?:string){
  const input=cursor(stream)
  const zip=new Uint8Array(buffer)
  const base=lengthTotal-zip.length
  const view=new DataView(buffer)
  const u16=(at:number)=>view.getUint16(at,true)
  const u32=(at:number)=>view.getUint32(at,true)
  const end=zip.length-22
  requireValue(lengthTotal<=512*MiB&&end>=0&&u32(end)===0x06054b50&&u16(end+20)===0&&
    u32(end+4)===0&&u16(end+8)===u16(end+10),'Нужен обычный архив Studio .mrpack')
  let pos=u32(end+16)-base,offset=0,total=0
  const central=pos+base,count=u16(end+10)
  requireValue(count>0&&count<=4000&&pos>=0&&pos+u32(end+12)===end,'Некорректный каталог ZIP')
  const names=new Set<string>()
  let index:string|undefined
  const manual:string[]=[]
  for(let n=0;n<count;n++){
    requireValue(u32(pos)===0x02014b50,'Повреждён каталог ZIP')
    const flags=u16(pos+8),method=u16(pos+10),crc=u32(pos+16)
    const length=u32(pos+20),size=u32(pos+24),nameLen=u16(pos+28)
    const name=decoder.decode(zip.subarray(pos+46,pos+46+nameLen))
    const local=u32(pos+42)
    const header=new DataView((await input.take(30)).buffer)
    const h16=(i:number)=>header.getUint16(i,true),h32=(i:number)=>header.getUint32(i,true)
    requireValue(local===offset&&h32(0)===0x04034b50&&
      (flags&~0x806)===0&&(method===0||method===8)&&h16(6)===flags&&h16(8)===method&&
      h32(14)===crc&&h32(18)===length&&h32(22)===size&&
      (u32(pos+38)>>>28)!==10&&h16(26)===nameLen&&
      decoder.decode(await input.take(nameLen))===name,'Некорректная запись ZIP')
    await input.take(h16(28))
    pos+=46+nameLen+u16(pos+30)+u16(pos+32)
    total+=size
    offset=local+30+nameLen+h16(28)+length
    const isIndex=name==='modrinth.index.json'
    requireValue(offset<=central&&pos<=end&&size<=(isIndex?2:512)*MiB&&total<=2048*MiB,'Превышены лимиты архива')
    const entry=await input.entry(length,method,size,isIndex)
    const data=entry.data
    requireValue(entry.crc===crc,'Ошибка CRC в '+name)
    if(name==='modrinth.index.json'){
      requireValue(index===undefined&&size<=2*MiB,'Проверьте индекс модпака')
      index=decoder.decode(data)
      continue
    }
    requireValue(name.startsWith('overrides/'),'Неизвестный раздел '+name)
    const path=name.slice(10)
    addPath(names,path)
    requireValue(content(path)||/^(config|defaultconfigs|kubejs|scripts|global_packs|datapacks|patchouli_books)\//.test(path)||path==='options.txt','Недопустимый файл '+path)
    requireValue(!/\.(exe|com|bat|cmd|ps1|scr|dll|so|dylib|lnk|vbs|msi|key|pem|pfx|env)$/i.test(path)&&
      !(data[0]===77&&data[1]===90)&&!path.startsWith('config/hytpotchi/backups/'),'Проверьте содержимое '+path)
    requireValue(!/\.(sh|bash|cmd|psm1|reg|hta|class|cpl|sys|appimage)$/i.test(path)&&
      !(data[0]===127&&data[1]===69&&data[2]===76&&data[3]===70),'Исполняемый файл в сборке — '+path)
    requireValue(!/(^|\/)(launcher_accounts\.json|accounts\.json|\.env\..+|id_rsa|id_ed25519)$/i.test(path),'Возможны личные данные — '+path)
    if(content(path)||/\.(js|zs|jar|snbt|lua|groovy|wasm)$/i.test(path))manual.push(path)
  }
  requireValue(pos===end&&offset===central&&index,'Отсутствует modrinth.index.json')
  await input.take(lengthTotal-central)
  const actual=await input.finish()
  requireValue(!digest||actual===digest,'Архив изменился')
  const m=JSON.parse(index)
  requireValue(m?.formatVersion===1&&m.game==='minecraft'&&typeof m.name==='string'&&m.name.trim()&&m.name.length<=96&&
    typeof m.versionId==='string'&&m.versionId.length>0&&m.versionId.length<=50&&
    typeof m.dependencies?.minecraft==='string'&&Array.isArray(m.files)&&m.files.length<=4000,'Некорректные данные модпака')
  const deps=Object.entries(m.dependencies)
  requireValue(deps.length<=2&&deps.every(([key,v])=>['minecraft','fabric-loader','quilt-loader','forge','neoforge'].includes(key)&&
    typeof v==='string'&&/^[a-zA-Z0-9][\w.+ -]{0,100}$/.test(v)),'Неизвестный загрузчик или версия')
  let downloads=0
  for(const f of m.files){
    requireValue(typeof f?.path==='string'&&content(f.path),'Неверный путь загрузки')
    addPath(names,f.path)
    requireValue(Number.isSafeInteger(f.fileSize)&&f.fileSize>0&&/^[a-f0-9]{128}$/i.test(f.hashes?.sha512)&&
      /^[a-f0-9]{40}$/i.test(f.hashes?.sha1),'Отсутствует размер или хеш '+f.path)
    downloads+=f.fileSize
    requireValue(downloads<=16*1024*MiB&&Array.isArray(f.downloads)&&f.downloads.length===1,'Проверьте список загрузок')
    const url=new URL(f.downloads[0])
    const cf=f.path.startsWith('mods/')&&f.path.endsWith('.jar')&&/^https:\/\/(edge|mediafilez)\.forgecdn\.net\/files\/\d+\/\d+\/[^/?#]+\.jar$/i.test(url.href)
    requireValue(!url.username&&!url.password&&(cf||url.origin==='https://cdn.modrinth.com'&&url.pathname.startsWith('/data/')),'Неизвестный источник '+f.path)
  }
  const mods=new Map<string,string>()
  const conflicts:string[]=[]
  for(const path of names){
    if(!path.startsWith('mods/')||!path.endsWith('.jar'))continue
    const family=path.slice(5,-4).replace(/[-_]v?\d+\.\d+.*$/,'')
    if(mods.has(family)&&conflicts.length<3)conflicts.push(mods.get(family)+' / '+path)
    mods.set(family,path)
  }
  return {name:m.name,version:m.versionId,game:m.dependencies.minecraft,
    report:'Minecraft '+m.dependencies.minecraft+' · '+(deps.find(([k])=>k!=='minecraft')?.join(' ')??'без загрузчика')+
      (conflicts.length?' · Возможные дубликаты по имени — '+conflicts.join(', '):'')+
      ' · из каталога '+m.files.length+' · локальных файлов '+(count-1)+
      ' · распаковано '+total+' байт. Проверить права и содержимое: '+(manual.slice(0,20).join(', ')||'файлы каталога')+
      (manual.length>20?' и ещё '+(manual.length-20):'')}
}

export default {
  async fetch(request:Request,env:Env){
    const path=new URL(request.url).pathname
    if(request.method!=='POST')return new Response(null,{status:404})
    const auth={headers:{Authorization:'Bearer '+env.RUNNER_TOKEN},redirect:'error' as const,cache:'no-store' as const}
    if(['/queue','/queue/pause','/queue/resume'].includes(path)){
      if(!env.RUNNER_TOKEN)return new Response(null,{status:503})
      return fetch('https://hytpotchi.hugitorch.ru/creator-runner'+path,{...auth,method:path==='/queue'?'GET':'POST',signal:AbortSignal.timeout(8000)})
    }
    if(path!=='/validate'&&path!=='/progress')return new Response(null,{status:404})
    try{
      const {key,digest}=await request.json() as {key:string;digest:string}
      requireValue(/^[a-f0-9]{64}$/.test(digest)&&/^uploads\/[a-zA-Z0-9_-]+\/[a-f0-9]{64}$/.test(key)&&key.endsWith('/'+digest),'Неверный объект')
      const store=env.CREATOR_VPS_TOKEN?vpsFiles(env.CREATOR_VPS_TOKEN):null
      const job='https://hytpotchi.hugitorch.ru/creator-runner/jobs/'+digest
      const pending=(report='Архив принят в очередь')=>Response.json({digest,passed:false,report},{status:202})
      const status=env.RUNNER_TOKEN?await fetch(job,auth):null
      if(status?.status===202){
        const job=await status.json() as {stage?:string;position?:number;digest?:string}
        return pending(job.digest===digest&&job.stage?job.stage+' · место '+job.position:undefined)
      }
      if(status)requireValue([200,404].includes(status.status),'Стенд запуска недоступен')
      if(path==='/progress'){
        requireValue(status?.status===200,'Задание не найдено. Повторите отправку.')
        const result=await status.json() as {digest?:string;passed?:boolean;report?:string}
        requireValue(result.digest===digest,'Стенд вернул результат другой сборки')
        return Response.json({digest,complete:true,passed:result.passed===true,
          report:typeof result.report==='string'?result.report.slice(0,500):undefined})
      }
      const head=await store?.head(key)
      const length=Math.min(head?.size??0,2*MiB)
      const part=head&&head.size<=512*MiB&&length?await store!.get(key,{range:{offset:head.size-length,length}}):null
      const tail=part&&head?{size:head.size,arrayBuffer:()=>new Response(part.body).arrayBuffer()}:await env.FILES?.get(key,{range:{suffix:2*MiB}})
      requireValue(tail&&tail.size<=512*MiB,'Архив не найден или превышен лимит')
      const buffer=await tail.arrayBuffer()
      const obj=await (store??env.FILES)?.get(key)
      requireValue(obj&&obj.size===tail.size,'Архив изменился')
      const info=await inspectStream(obj.body,obj.size,buffer,digest)
      if(status){
        if(status.status===404){
          const archive=await (store??env.FILES)?.get(key)
          requireValue(archive?.size===obj.size,'Архив изменился')
          const upload={...auth,method:'PUT',body:archive.body,duplex:'half' as const}
          const queued=await fetch(job,upload)
          requireValue(queued.status===202,queued.status===503
            ?'Очередь стенда заполнена или временно недоступна. Архив сохранён. Повторите позже.'
            :'Стенд не принял архив. Повторите позже.')
          return pending()
        }
        const result=await status.json() as {passed:boolean;digest:string;report:string}
        requireValue(result.digest===digest,'Стенд вернул результат другой сборки')
        requireValue(result.passed===true,'Сборка не прошла тестовый запуск. '+String(result.report??'').slice(0,200))
        info.report+=' · '+String(result.report).slice(0,700)
      }else{
        requireValue(env.REQUIRE_LAUNCH==='no','Ожидается подключение изолированного стенда запуска')
        info.report+=' · Только статическая проверка, игра на стенде не запускалась.'
      }
      return Response.json({...info,digest,passed:true})
    }catch(error){
      return Response.json({passed:false,report:error instanceof Error?error.message:'Ошибка проверки'})
    }
  }
}
