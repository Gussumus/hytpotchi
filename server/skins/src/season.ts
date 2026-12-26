import { giftItems,shop } from './profile-custom.ts'
export const dayMs=86400000
export { shop }
export const tones=['','#70f6cb','#9dcaff','#c6abff','#ffacbb','#ffcf80']
export type StyleKey='frame'|'back'|'fx'
export type Look=Record<StyleKey,string>&{song:string;color:string}
export type Rank={nick:string;xp:number}
export type Season={
  day:number;week:number;month:string;last:number;streak:number;balance:number
  today:number;weekly:number;monthly:number;days:number;weekend:number
  owned:string[];badges:string[];claimed:string[];look:Look;listed:boolean
}
export function calendar(now:number,s?:Season):Season{
  const day=Math.floor(now/dayMs),week=Math.floor((day+3)/7),month=new Date(now).toISOString().slice(0,7)
  const state=s??{last:-2,streak:0,balance:0,owned:[],claimed:[],badges:[],listed:false,
    look:{song:'',color:'',back:'',frame:'',fx:''},today:0,weekly:0,monthly:0,days:0,weekend:0,day,week,month}
  if(state.day!==day)state.today=0
  if(state.week!==week){state.weekly=0;state.days=0}
  if(state.month!==month){state.monthly=0;state.weekend=0}
  Object.assign(state,{day,week,month})
  state.claimed=state.claimed.filter(k=>[day+'d',week+'w'].includes(k.split(':')[0]))
  return state
}
export function login(s:Season){
  if(s.last===s.day)return
  s.streak=s.last===s.day-1?s.streak+1:1
  s.last=s.day
  s.days++
  s.balance+=s.streak%7===0?50:5
}
export function play(s:Season,start:number,end:number){
  for(let t=start;t<end;){
    const d=Math.floor(t/dayMs),next=Math.min(end,(d+1)*dayMs),ms=next-t
    if(d===s.day)s.today+=ms
    if(Math.floor((d+3)/7)===s.week)s.weekly+=ms
    if(new Date(t).toISOString().slice(0,7)===s.month){
      s.monthly+=ms
      if((d+3)%7>=5)s.weekend+=ms
    }
    t=next
  }
  if(s.weekend>=3600000&&!s.badges.includes(s.month))s.badges.unshift(s.month)
}
export function rewards(s:Season){
  const min=(ms:number)=>Math.floor(ms/60000)
  const quests=[
    {id:s.day+'d:1',name:'Разминка',value:min(s.today),goal:10,amount:5},
    {id:s.day+'d:2',name:'Время строить',value:min(s.today),goal:45,amount:10},
    {id:s.week+'w:1',name:'На связи',value:s.days,goal:4,amount:20},
    {id:s.week+'w:2',name:'Экспедиция',value:min(s.weekly),goal:240,amount:35},
  ]
  return {quests}
}
export function act(s:Season,b:Record<string,unknown>){
  if(b.action==='claim'){
    const {quests}=rewards(s)
    const r=quests.find(x=>x.id===b.reward)
    if(!r||s.claimed.includes(r.id)||r.value<r.goal)return 'Награда недоступна'
    s.balance+=r.amount
    s.claimed.push(r.id)
  }else if(b.action==='buy'){
    const item=shop.find(x=>x.id===b.item)
    if(!item||s.owned.includes(item.id)||s.balance<item.cost)return 'Проверьте баланс и коллекцию'
    s.balance-=item.cost
    s.owned.push(item.id)
  }else if(b.action==='wear'){
    const item=giftItems.find(x=>x.id===b.item)
    if(!item||!s.owned.includes(item.id))return 'Предмет ещё не куплен'
    s.look[item.kind]=s.look[item.kind]===item.id?'':item.id
  }else if(b.action==='style'){
    if(typeof b.song!=='string'||b.song.length>68||typeof b.color!=='string'||!tones.includes(b.color))return 'Проверьте цвет и статус'
    s.look.song=b.song.trim()
    s.look.color=b.color
  }else if(b.action==='rank'&&typeof b.listed==='boolean')s.listed=b.listed
  else return 'Неизвестное действие'
}
