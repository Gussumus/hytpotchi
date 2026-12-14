export const partSize=3*1024*1024
export const archiveLimit=512*1024*1024
type Stored={size:number;body:ReadableStream<Uint8Array>}
export type Files={
 get(key:string,options?:{range:{offset:number;length:number}}):Promise<Stored|null>
 head(key:string):Promise<{size:number}|null>
 put(key:string,bytes:ArrayBuffer|ReadableStream<Uint8Array>,opts?:{sha256:string}):Promise<unknown>
}
declare const FixedLengthStream:new(length:number)=>TransformStream<Uint8Array,Uint8Array>
const fail=(error:string,status=400)=>Response.json({error},{status})
const valid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
export async function multipart(files:Files,owner:string,d:Record<string,unknown>){
 const {digest,parts}=d,size=Number(d.size)
 if(!valid(digest)||!Number.isSafeInteger(size)||size<=0||size>archiveLimit||
    !Array.isArray(parts)||parts.length!==Math.ceil(size/partSize)||!parts.every(valid))return fail('Неверный список частей')
 const key='uploads/'+owner+'/'+digest
 const existing=await files.head(key)
 if(existing?.size===size)return Response.json({digest,size,missing:[]})
 const path=(i:number)=>'parts/'+owner+'/'+parts[i]
 const length=(i:number)=>Math.min(partSize,size-i*partSize)
 if(d.action==='parts'){
   const start=Number(d.offset??0)
   if(!Number.isInteger(start)||start<0||start>=parts.length)return fail('Неверная позиция')
   const end=Math.min(start+30,parts.length)
   const missing:number[]=[]
   for(let i=start;i<end;i+=5){
     await Promise.all(parts.slice(i,i+5).map(async(_,j)=>{
       if((await files.head(path(i+j)))?.size!==length(i+j))missing.push(i+j)
     }))
   }
   return Response.json({missing,next:end<parts.length?end:null})
 }
 if(d.action==='queue'){
   const job:Assembly={owner,digest,size,parts,index:0}
   return Response.json({job})
 }
 if(parts.length>30)return fail('Для больших архивов используйте фоновую сборку')
 return combine(files,key,size,parts.length,path,length,digest)
}

export type Assembly={owner:string;digest:string;size:number;parts:string[];index:number;error?:string}
const groupSize=16
export async function advance(files:Files,job:Assembly){
 const {parts,digest,owner,size,index}=job
 const count=Math.ceil(parts.length/groupSize)
 const group=(i:number)=>'parts/'+owner+'/bundle-'+digest+'-'+i
 const bytes=(i:number)=>Math.min(groupSize*partSize,size-i*groupSize*partSize)
 const start=index*groupSize
 if(index<count){
   const result=await combine(files,group(index),bytes(index),Math.min(groupSize,parts.length-start),
     i=>'parts/'+owner+'/'+parts[start+i],i=>Math.min(partSize,size-(start+i)*partSize))
   if(!result.ok)throw Error('Части недоступны. Продолжите загрузку.')
   job.index++
   return false
 }
 const result=await combine(files,'uploads/'+owner+'/'+digest,size,count,group,bytes,digest)
 if(!result.ok)throw Error('Не удалось проверить итоговый хеш. Продолжите загрузку.')
 return true
}

async function combine(files:Files,key:string,size:number,count:number,path:(i:number)=>string,length:(i:number)=>number,digest?:string){
 // R2 validates sha256 before committing the object, including concurrent retries.
 const stream=new FixedLengthStream(size)
 const writer=stream.writable.getWriter()
 const copy=async()=>{
   try{
     for(let i=0;i<count;i++){
       const part=await files.get(path(i))
       if(!part||part.size!==length(i))throw Error('missing part')
       const reader=part.body.getReader()
       for(;;){
         const {done,value}=await reader.read()
         if(done)break
         await writer.write(value)
       }
     }
     await writer.close()
   }catch(e){await writer.abort(e).catch(()=>{});throw e}
 }
 try{
   await Promise.all([files.put(key,stream.readable,digest?{sha256:digest}:undefined),copy()])
   return Response.json({digest,size})
 }catch{return fail('Не удалось собрать архив. Проверьте части и продолжите загрузку.',409)}
}
