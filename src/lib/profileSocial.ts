import { api, isTauri } from './ipc'
import type { Account } from './types'

export interface WallPost {
  id:string;nick:string;text:string;at:number;likes:number;liked:boolean;canRemove:boolean
}
export interface ProfileSocial {
  xp:number
  games:{name:string;version:string;at:number;ms:number}[]
  posts:WallPost[]
  share:boolean;closed:boolean;canPost:boolean;canLike:boolean
}
export type WallAction = {action:'list'} | {action:'post';text:string} | {action:'remove';id:string} |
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
