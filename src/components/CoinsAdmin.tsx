import { useState,useEffect,useRef } from 'react'
import { RefreshCw,Search } from 'lucide-react'
import { api } from '../lib/ipc'
import { Coin } from './Wallet'
import { Modal } from './Modal'

type Row={id:string;nick:string;item:string;at:number;delta:number;balance?:number;reason?:string;by?:string;kind?:string}
type Page={nick?:string;uid?:string;balance?:number;rows:Row[];next?:number;total:number}
export function CoinsAdmin({accountId}:{accountId:string}){
  const [page,set]=useState<Page>()
  const [nick,type]=useState('')
  const [sum,amount]=useState('')
  const [reason,why]=useState('')
  const [error,warn]=useState('')
  const [busy,work]=useState(false)
  const [confirm,ask]=useState<{attempt:string;delta:number}>()
  const lock=useRef(false)
  async function load(name='',before?:number,adjust=false){
    if(lock.current)return
    lock.current=true;work(true);warn('')
    try{
      const data=await api.adminCall<Page>(accountId,adjust?'money/adjust':'money/coins',{
        nick:name.trim(),before,...adjust?{...confirm,reason:reason.trim(),expected:page?.balance,uid:page?.uid}:{}
      })
      set(before?{...data,rows:[...page!.rows,...data.rows]}:data)
      if(!before){type(data.nick||'');amount('');why('')}
      if(adjust)window.dispatchEvent(new Event('wallet-change'))
    }catch(e){warn((e as Error).message)}
    finally{ask(undefined);work(false);lock.current=false}
  }
  useEffect(()=>{void load()},[accountId])
  const value=Number(sum)
  const valid=!busy&&Number.isSafeInteger(value)&&value>0&&reason.trim().length>=3&&page?.nick===nick.trim()
  const target=page?.nick
  return <section className="hc-admin">
    <div className="hc-row"><h2><Coin/> HytCoin</h2><button className="btn ghost sm" disabled={busy} onClick={()=>void load(target)}><RefreshCw size={15}/> Обновить</button></div>
    <form onSubmit={e=>{e.preventDefault();void load(nick)}} className="hc-controls">
      <input placeholder="Ник игрока" aria-label="Ник игрока" maxLength={16} value={nick} onChange={e=>type(e.target.value)}/>
      <button className="btn primary" disabled={busy}><Search size={16}/> Найти</button>
      <button type="button" className="btn ghost" disabled={busy} onClick={()=>void load()}>Все операции</button>
    </form>
    {error&&<div role="alert">{error}</div>}
    {target&&<div className="hc-manage">
      <div><small>Баланс · {target}</small><h2><Coin/> {page.balance?.toLocaleString('ru')} HC</h2></div>
      <div className="hc-controls">
        <input type="number" min={1} placeholder="Сумма HC" value={sum} onChange={e=>amount(e.target.value)}/>
        <input placeholder="Причина операции" value={reason} maxLength={180} onChange={e=>why(e.target.value)}/>
        <button className="btn primary" disabled={!valid} onClick={()=>ask({attempt:crypto.randomUUID(),delta:value})}>+ Выдать</button>
        <button className="btn ghost hc-minus" disabled={!valid||value>page.balance!} onClick={()=>ask({attempt:crypto.randomUUID(),delta:-value})}>− Списать</button>
      </div>
    </div>}
    <h3>История · {target||'Все игроки'} · {page?.total??0}</h3>
    {page?.rows.map((r,i)=><div className="hc-log" key={r.id+i}>
      <button className="btn ghost sm" disabled={busy} onClick={()=>void load(r.nick)}>{r.nick}</button>
      <div><strong>{r.kind==='reverse'?'Возврат · ':''}{r.item==='coins'?'Пополнение':r.item}</strong>
      {r.by&&<div>{r.by} · {r.reason}</div>}
      <small>{new Date(r.at).toLocaleString('ru')} · {r.id}</small></div>
      <div><b className={r.delta<0?'hc-minus':''}>{r.delta>0?'+':''}{r.delta} HC</b>
      {r.balance!==undefined&&<small>Остаток {r.balance} HC</small>}</div>
    </div>)}
    {page&&!page.rows.length&&<small>Операций пока нет</small>}
    {page?.next&&<button className="btn ghost" disabled={busy} onClick={()=>void load(target,page.next)}>Показать ещё</button>}
    {confirm&&<Modal title={confirm.delta>0?'Выдать монеты?':'Списать монеты?'} onClose={()=>{if(!busy)ask(undefined)}}>
      <div className="hc-wallet"><strong>{target} · {page?.balance} → {page!.balance!+confirm.delta} HC</strong>
      <span>{reason}</span><button className="btn primary" disabled={busy} onClick={()=>void load(target,undefined,true)}>Подтвердить · {confirm.delta>0?'+':''}{confirm.delta} HC</button></div>
    </Modal>}
  </section>
}
