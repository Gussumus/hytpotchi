import type {Chapter,Goal,Quest} from './studioQuests'

export const chapterDir='config/ftbquests/quests/chapters/'
export const taskKinds={item:'Предмет',checkmark:'Отметка',kill:'Победить моба',dimension:'Измерение',advancement:'Достижение'}
export const rewardKinds={item:'Предмет',xp:'Опыт',xp_levels:'Уровни опыта'}

// Значения SNBT сохраняют числовые суффиксы и типы массивов.
class Literal { raw:string; constructor(raw:string){this.raw=raw} }
type Tag=string|Literal|Compound|Tag[]
interface Compound {[key:string]:Tag}
const compound=(v:Tag):Compound=>v && typeof v==='object' && !Array.isArray(v) && !(v instanceof Literal)?v:Object.create(null)
const list=(v:Tag):Tag[]=>Array.isArray(v)?v:[]
const str=(v:Tag):string=>typeof v==='string'?v:v instanceof Literal?v.raw:''
const num=(v:Tag,fallback=0)=>Number(str(v).replace(/[dflbs]$/i,''))||fallback
const item=(v:Tag)=>str(v)||str(compound(v).id)

export function parseSnbt(text:string):Compound{
 let i=0
 function space(){
   while(i<text.length){
     if(/[\s,]/.test(text[i])){i++;continue}
     if(text[i]==='#'||text.startsWith('//',i)){while(i<text.length&&text[i]!=='\n')i++;continue}
     break
   }
 }
 function fail():never{throw Error('Не удалось прочитать SNBT, строка '+text.slice(0,i).split('\n').length)}
 function token(key=false):string{
   const quote=text[i]
   if(quote==='"'||quote==="'"){
     i++
     let value=''
     while(i<text.length){
       const c=text[i++]
       if(c===quote)return value
       if(c!=='\\'){value+=c;continue}
       const next=text[i++]
       value+=next==='n'?'\n':next==='r'?'\r':next==='t'?'\t':next===quote||next==='\\'?next:'\\'+next
     }
     fail()
   }
   const start=i
   while(i<text.length&&!/[\s,{}[\]]/.test(text[i])&&(!key||text[i]!==':'))i++
   if(i===start)fail()
   return text.slice(start,i)
 }
 function value(depth:number):Tag{
   if(depth>100)fail()
   space()
   if(text[i]==='{'){
     const obj:Compound=Object.create(null)
     i++;space()
     while(text[i]!=='}'){
       const key=token(true);space()
       if(text[i++]!==':'||Object.hasOwn(obj,key))fail()
       obj[key]=value(depth+1);space()
     }
     i++;return obj
   }
   if(text[i]==='['){
     const start=i++
     space()
     const typed=/^[BIL]\s*;/i.test(text.slice(i,i+6))
     if(typed)i=text.indexOf(';',i)+1
     const array:Tag[]=[]
     while(text[i]!==']'){array.push(value(depth+1));space()}
     i++
     return typed?new Literal(text.slice(start,i)):array
   }
   if(text[i]==='"'||text[i]==="'")return token()
   return new Literal(token())
 }
 const root=value(0);space()
 if(i!==text.length||root!==compound(root))fail()
 return root as Compound
}
export function printSnbt(v:Tag,depth=0):string{
 if(v instanceof Literal)return v.raw
 if(typeof v==='string')return JSON.stringify(v)
 const pad='\t'.repeat(depth)
 const isArray=Array.isArray(v)
 const fields=isArray?v.map(a=>printSnbt(a,depth+1)):Object.entries(v).map(([k,a])=>
   (/^[\w.-]+$/.test(k)?k:JSON.stringify(k))+': '+printSnbt(a,depth+1))
 const sep='\n'+pad+'\t'
 return (isArray?'[':'{')+(fields.length?sep+fields.join(sep)+'\n'+pad:'')+(isArray?']':'}')
}
function goal(v:Tag):Goal{
 const g=compound(v),kind=str(g.type)||'item'
 const field=kind==='kill'?'entity':kind
 return {ftbId:str(g.id),kind,item:item(g[field]) && !kind.startsWith('xp')?item(g[field]):kind,
   count:Math.max(1,Math.trunc(num(kind.startsWith('xp')?g[kind]:kind==='kill'?g.value:g.count,1)))}
}
export function importChapter(text:string,path:string):Chapter{
 const root=parseSnbt(text)
 if(!str(root.id)||!Array.isArray(root.quests))throw Error('Это не глава FTB Quests')
 const rows=root.quests.map(compound)
 const ids=new Set(rows.map(q=>str(q.id)))
 const minX=Math.min(0,...rows.map(q=>num(q.x))),minY=Math.min(0,...rows.map(q=>num(q.y)))
 return {source:path,originX:minX,originY:minY,id:str(root.id),title:str(root.title)||str(root.filename)||'FTB Quests',color:'#62e4b7',
   quests:rows.map((q,i):Quest=>({
     id:str(q.id),title:str(q.title)||'Квест '+(i+1),description:list(q.description).map(str).join('\n'),
     icon:item(q.icon),x:96+Math.round((num(q.x)-minX)*96),y:72+Math.round((num(q.y)-minY)*96),
     shape:str(q.shape)==='square'?'square':str(q.shape)==='diamond'?'diamond':'circle',
     size:num(q.size,1)>1?64:num(q.size,1)<1?36:48,
     requires:list(q.dependencies).map(str).filter(id=>ids.has(id)),
     tasks:list(q.tasks).map(goal),rewards:list(q.rewards).map(goal)
   }))}
}
function ftbId(id:string){
 if(/^[0-9a-f]{16}$/i.test(id))return id
 // Стабильный положительный 63-битный ID для каждой сущности проекта.
 let hash=14695981039346656037n
 for(const c of id)hash=BigInt.asUintN(64,(hash^BigInt(c.charCodeAt(0)))*1099511628211n)
 return (hash&0x7fffffffffffffffn||1n).toString(16).padStart(16,'0').toUpperCase()
}
export const chapterPath=(c:Chapter)=>c.source??chapterDir+'hyt_'+ftbId(c.id)+'.snbt'
function exportGoal(g:Goal,existing:Tag[],key:string,reward:boolean):Compound{
 const kind=g.kind??(reward&&g.item==='xp'?'xp':'item')
 const original=existing.map(compound).find(o=>str(o.id)===g.ftbId)
 if(original&&JSON.stringify(goal(original))===JSON.stringify(g))return original
 if(!Object.hasOwn(reward?rewardKinds:taskKinds,kind))throw Error('Тип доступен только для чтения: '+kind)
 const out:Compound={...(original&&str(original.type)===kind?original:{}),id:original?str(original.id):ftbId(key),type:kind}
 if(kind==='checkmark')return out
 if(kind==='xp'||kind==='xp_levels'){out[kind]=new Literal(String(g.count));return out}
 if(!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(g.item))throw Error('Укажите полный ID, например minecraft:stone')
 const field=kind==='kill'?'entity':kind
 if(item(out[field])!==g.item)out[field]=g.item
 if(kind==='item')out.count=new Literal(String(g.count)+(reward?'':'L'))
 if(kind==='kill')out.value=new Literal(g.count+'L')
 return out
}
export function exportChapter(c:Chapter,original:string|null,order=0,previousQuest?:string):string{
 const root:Compound=original?parseSnbt(original):{id:ftbId(c.id),filename:chapterPath(c).split('/').pop()!.slice(0,-5),order_index:new Literal(String(order)),default_quest_shape:''}
 if(str(root.id)!==ftbId(c.id))throw Error('ID главы на диске изменился')
 const before=original?importChapter(original,c.source??''):undefined
 if(before?.title!==c.title)root.title=c.title
 const rows=list(root.quests).map(compound)
 const byId=new Map(rows.map(q=>[str(q.id),q]))
 const old=new Map(before?.quests.map(q=>[q.id,q]))
 // Keep the editor's coordinate origin fixed across exports, including after moving the leftmost quest.
 const minX=c.originX??(c.source?before?.originX:0)??0
 const minY=c.originY??(c.source?before?.originY:0)??0
 root.quests=c.quests.map(q=>{
   const id=ftbId(q.id)
   const out:Compound={...byId.get(id),id}
   const prev=old.get(id)
   if(prev?.title!==q.title)out.title=q.title
   if(prev?.description!==q.description)out.description=q.description.split('\n')
   if(prev?.shape!==q.shape)out.shape=q.shape
   if(prev?.size!==q.size)out.size=new Literal((q.size/48).toFixed(3)+'d')
   if(prev?.x!==q.x||before?.originX!==minX)out.x=new Literal(((q.x-96)/96+minX).toFixed(5)+'d')
   if(prev?.y!==q.y||before?.originY!==minY)out.y=new Literal(((q.y-72)/96+minY).toFixed(5)+'d')
   if(prev?.icon!==q.icon){if(q.icon)out.icon=q.icon;else delete out.icon}
   const external=list(out.dependencies).filter(d=>!byId.has(str(d)))
   if(JSON.stringify(prev?.requires)!==JSON.stringify(q.requires))out.dependencies=[...external,...q.requires.map(ftbId)]
   if(!original&&previousQuest&&q===c.quests[0])out.dependencies=[ftbId(previousQuest),...q.requires.map(ftbId)]
   for(const key of ['tasks','rewards'] as const){
     if(JSON.stringify(prev?.[key])!==JSON.stringify(q[key]))out[key]=q[key].map((g,i)=>exportGoal(g,list(out[key]),q.id+key+i,key==='rewards'))
   }
   return out
 })
 return printSnbt(root)+'\n'
}
