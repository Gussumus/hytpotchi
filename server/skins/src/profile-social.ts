import type { Activity, StorageLike, User } from './hub.ts'

interface Session { name:string; version:string; at:number; ms:number }
interface Stats { total:number; games:Session[]; until:number }
interface Post { id:string; author:string; nick:string; text:string; at:number; likes:string[] }

export async function recordGame(storage:StorageLike, id:string, game:Activity, end:number) {
  if (!game.since || end<=game.since) return
  const key='play:'+id
  const stats=await storage.get<Stats>(key)??{total:0,games:[],until:0}
  const elapsed=end-Math.max(stats.until,game.since)
  if(elapsed<=0)return
  stats.until=end
  stats.total+=elapsed
  const last=stats.games[0]
  if(last?.at===game.since)last.ms+=elapsed
  else stats.games.unshift({name:game.instance,version:game.mc,at:game.since,ms:elapsed})
  stats.games.length=Math.min(5,stats.games.length)
  await storage.put(key,stats)
}

export async function social(storage:StorageLike,me:User,target:User,friend:boolean,body:Record<string,unknown>,now:number) {
  const own=target.id===me.id
  const key='wall:'+target.id
  const posts=await storage.get<Post[]>(key)??[]
  const prefsKey='social-prefs:'+target.id
  const prefs=await storage.get<{share:boolean;closed:boolean}>(prefsKey)??{share:false,closed:false}
  const stats=await storage.get<Stats>('play:'+target.id)
  const error=(message:string,status=400)=>Response.json({error:message},{status})
  if(body.action==='settings'){
    if(!own)return error('Только владелец может изменить настройки',403)
    prefs.share=body.share===true
    prefs.closed=body.closed===true
    await storage.put(prefsKey,prefs)
  } else if(body.action==='post'){
    if(!own&&(prefs.closed||!friend))return error('Оставлять записи могут только друзья на открытой стене',403)
    const text=typeof body.text==='string'?body.text.trim():''
    if(!text||text.length>360)return error('От 1 до 360 символов')
    if(posts.some(p=>p.author===me.id&&now-p.at<5000))return error('Подождите несколько секунд',429)
    posts.unshift({id:crypto.randomUUID(),author:me.id,nick:me.nick,text,at:now,likes:[]})
    await storage.put(key,posts.slice(0,40))
  } else if(body.action==='like'||body.action==='remove'){
    const i=posts.findIndex(p=>p.id===body.id)
    if(i<0)return error('Запись уже удалена',404)
    const post=posts[i]
    if(body.action==='remove'){
      if(!own&&post.author!==me.id)return error('Нельзя удалить чужую запись',403)
      posts.splice(i,1)
    }else{
      if(!own&&!friend)return error('Лайки доступны друзьям',403)
      const likes=new Set(post.likes)
      if(body.liked===true)likes.add(me.id)
      else likes.delete(me.id)
      if(likes.size>50)return error('Достигнут лимит лайков')
      post.likes=[...likes]
    }
    await storage.put(key,posts)
  }else if(body.action!=='list')return error('Неизвестное действие')
  return Response.json({
    ...prefs,xp:Math.floor((stats?.total??0)/60000),games:own||(friend&&prefs.share)?stats?.games??[]:[],
    canPost:own||(friend&&!prefs.closed),canLike:own||friend,
    posts:posts.slice(0,40).map(({author,likes,...p})=>({...p,canRemove:own||author===me.id,likes:likes.length,liked:likes.includes(me.id)}))
  },{headers:{'cache-control':'no-store'}})
}
