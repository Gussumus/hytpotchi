import { api, isTauri } from './ipc'
import type { Account } from './types'
import { demoSpend } from './demoWallet'
import { act,calendar,login,type Season,type Rank,type Look } from '../../server/skins/src/season'

export interface WallPost {
  id:string;nick:string;text:string;at:number;likes:number;liked:boolean;canRemove:boolean
}
import {awardsFor,type Award} from '../../server/skins/src/profile-awards'
export interface ProfileSocial {
  awards?:Award[]
  art?:import('../../server/skins/src/profile-custom').ProfileArt|null
  season?:Season;look?:Look;badges?:string[];collection?:string[];leaders?:Rank[]
  xp:number
  games:{name:string;version:string;at:number;ms:number}[]
  posts:WallPost[]
  share:boolean;closed:boolean;canPost:boolean;canLike:boolean
}
export type WallAction = {action:'buyHC';item:string;price:number}|{action:'leaders'}|{action:'rank';listed:boolean}|{action:'claim';reward:string}|{action:'buy'|'wear';item:string}|{action:'style';color:string}|{action:'list'} | {action:'post';text:string} | {action:'remove';id:string} |
  {action:'like';id:string;liked:boolean} | {action:'settings';closed:boolean;share:boolean}

export const titles=[
  {id:'rookie',name:'Искатель приключений',level:1},
  {id:'miner',name:'Хранитель шахт',level:3},
  {id:'wanderer',name:'Странник миров',level:5},
  {id:'architect',name:'Архитектор порталов',level:10},
  {id:'warden',name:'Страж Края',level:20},
  {id:'legend',name:'Легенда Hytpotchi',level:50},
]

export async function profileSocial(account:Account,nick:string,action:WallAction):Promise<ProfileSocial>{
  if(isTauri)return api.referral<ProfileSocial>(account.id,'plus/social',{nick,...action})
  const self=account.hytpotchi||account.username
  const key='demo.wall.'+nick.toLowerCase()
  const now=Date.now()
  const data:ProfileSocial=JSON.parse(localStorage.getItem(key)||'null')??{
    xp:1642,share:self!==nick,closed:false,canPost:true,canLike:true,
    games:['Северное сияние','Лесные миры','Выживание с друзьями'].map((name,i)=>({
      name,version:['1.21.1','1.20.1','1.21.4'][i],at:now-(i+1)*86400000,ms:[5040000,2280000,7620000][i]
    })),
    posts:['Портал у маяка готов. Сегодня идём в Край?','Спасибо за сборку! На моём ноутбуке теперь стабильные 90 FPS.'].map((text,i)=>({
      id:'demo'+i,nick:['Alex','Maks_Q'][i],text,at:now-(i+1)*3600000,likes:4-i,liked:false,canRemove:self===nick
    }))
  }
  const s=calendar(now,data.season)
  if(!data.season)Object.assign(s,{balance:135,streak:4,last:s.day-1,days:3,today:2100000,weekly:9800000,monthly:17280000,weekend:4200000,badges:[s.month],owned:['tide']})
  login(s)
  const id=nick.toLowerCase()
  data.art=JSON.parse(localStorage.getItem('demo.art.'+id)||'null')
  const gifts:string[]=JSON.parse(localStorage.getItem('demo.grants.'+id)||'[]')
  s.owned=!data.season&&localStorage.getItem('demo.grants.'+id)!==null?gifts:[...new Set([...s.owned,...gifts])]
  if(action.action==='buyHC'&&!s.owned.includes(action.item)){
    demoSpend(account.id,action.price,action.item)
    s.owned.push(action.item)
  }
  if(['style','rank','claim','buy','wear'].includes(action.action)){
    const problem=act(s,action)
    if(problem)throw Error(problem)
  }
  const leaders=[{nick:'Alex',xp:3250},{nick:'Maks_Q',xp:1420},{nick:'Nova',xp:910}]
  if(s.listed)leaders.push({nick:self,xp:data.xp})
  Object.assign(data,{awards:awardsFor(JSON.parse(localStorage.getItem("demo.awards")||"[]"),s.owned,s.revoked),season:s,look:s.look,badges:s.badges,collection:s.owned,leaders:leaders.sort((a,b)=>b.xp-a.xp)})
  if(action.action==='post')data.posts.unshift({id:crypto.randomUUID(),nick:self,text:action.text,at:now,likes:0,liked:false,canRemove:true})
  if(action.action==='remove')data.posts=data.posts.filter(p=>p.id!==action.id)
  if(action.action==='like'){
    const post=data.posts.find(p=>p.id===action.id)
    if(post&&post.liked!==action.liked){post.liked=action.liked;post.likes+=action.liked?1:-1}
  }
  if(action.action==='settings'){data.closed=action.closed;data.share=action.share}
  data.posts=data.posts.slice(0,40)
  localStorage.setItem(key,JSON.stringify(data))
  return data
}
