import type { StorageLike } from './hub.ts'
import type { ShopEnv } from './shop.ts'

type Entry={id:string;delta:number;item:string;at:number;balance:number;uid:string;nick:string;by?:string;reason?:string;kind:string}
type Account={balance:number;recent:Pick<Entry,'id'|'at'|'item'|'delta'>[];pending?:string}
type Store=StorageLike & {transaction?<T>(fn:(tx:StorageLike)=>Promise<T>):Promise<T>}
export type WalletRequest={uid:string;action:'read'|'credit'|'spend'|'finish'|'reverse'|'lookup';id?:string;sum?:number;item?:string;attempt?:string;reserve?:boolean;by?:string;reason?:string;expected?:number}
export type WalletReply=Account & {error?:string;order?:string;duplicate?:boolean}

// Only called internally. Balance, audit entry and retry key commit together.
export async function changeWallet(db:Store,p:WalletRequest):Promise<WalletReply>{
  const run=async(tx:StorageLike)=>{
    const key='wallet:'+p.uid
    const a=await tx.get<Account>(key)??{balance:0,recent:[]}
    const fail=(error:string)=>({...a,error})
    if(!p.uid)return fail('Нет аккаунта')
    if(p.action==='read')return a
    const retry=key+':attempt:'+p.attempt
    if(p.attempt&&(p.action==='lookup'||p.action==='spend')){
      const order=await tx.get<string>(retry)
      if(order)return {...a,order,duplicate:true}
    }
    if(p.action==='lookup')return a
    const {id,sum,item}=p
    if(!id)return fail('Не указан заказ')
    if(p.action==='finish'){
      if(a.pending===id){delete a.pending;await tx.put(key,a)}
      return a
    }
    if(!sum||!Number.isSafeInteger(sum)||sum<1||!item)return fail('Некорректная сумма')
    const entryKey=key+':entry:'+id
    const original=await tx.get<Entry>(entryKey)
    const reverse=p.action==='reverse'
    if(reverse&&(!original||Math.abs(original.delta)!==sum||original.item!==item))return fail('Нет исходной операции')
    const target=reverse?entryKey+':reverse':entryKey
    const delta=reverse?-original!.delta:p.action==='credit'?sum:-sum
    const prior=await tx.get<Entry>(target)
    if(prior)return prior.delta===delta&&prior.item===item?{...a,duplicate:true,order:id}:fail('Заказ изменился')
    if(p.expected!==undefined&&p.expected!==a.balance)return fail('Баланс изменился. Обновите журнал и проверьте сумму.')
    if(p.action==='spend'){
      if(a.pending)return fail('Сначала завершите предыдущую покупку')
      if(a.balance<sum)return fail('Не хватает монет: '+(sum-a.balance))
      if(p.reserve)a.pending=id
    }
    if(!Number.isSafeInteger(a.balance+delta))return fail('Проверьте баланс')
    a.balance+=delta
    const nick=(await tx.get<{nick:string}>('acc:'+p.uid))?.nick??p.uid
    const row:Entry={id,uid:p.uid,nick,delta,item,at:Date.now(),balance:a.balance,
      kind:p.by?'admin':reverse?'reverse':p.action,...(p.by?{by:p.by,reason:p.reason}:{})}
    // Separate sequential indexes keep both views stable when new payments arrive.
    for(const prefix of ['hc:all','hc:user:'+p.uid]){
      const seq=(await tx.get<number>(prefix))??0
      await tx.put(prefix+':'+(seq+1),row)
      await tx.put(prefix,seq+1)
    }
    a.recent=[{id,at:row.at,item,delta},...a.recent].slice(0,20)
    await tx.put(target,row)
    if(p.attempt&&p.action==='spend')await tx.put(retry,id)
    await tx.put(key,a)
    return {...a,order:id}
  }
  return db.transaction?db.transaction(run):run(db)
}

export async function coinHistory(db:StorageLike,uid?:string,before?:unknown){
  const prefix=uid?'hc:user:'+uid:'hc:all'
  const total=(await db.get<number>(prefix))??0
  const top=typeof before==='number'&&Number.isSafeInteger(before)&&before>0?Math.min(before-1,total):total
  const count=Math.min(top,30)
  const rows=await Promise.all(Array.from({length:count},(_,i)=>db.get<Entry>(prefix+':'+(top-i))))
  const balance=uid?(await db.get<Account>('wallet:'+uid))?.balance??0:undefined
  return {total,rows,balance,next:top>count?top-count+1:null}
}

export async function wallet(env:ShopEnv,p:WalletRequest){
  if(!env.FRIENDS)throw Error('Кошелёк недоступен')
  const res=await env.FRIENDS.get(env.FRIENDS.idFromName('hub')).fetch(new Request('https://hub/internal/admin/pay/wallet',{method:'POST',body:JSON.stringify(p)}))
  if(!res.ok)throw Error('Нет связи с кошельком')
  const result=await res.json() as WalletReply
  if(!Number.isSafeInteger(result.balance))throw Error('Не удалось проверить баланс')
  return result
}
