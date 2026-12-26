import { useEffect,useState,useRef } from 'react'
import { createPortal } from 'react-dom'
import { WalletCards,RefreshCw,Plus } from 'lucide-react'
import { api,isTauri,openExternal } from '../lib/ipc'
import { Modal } from './Modal'
import coin from '../assets/hyt-coin.svg'
import './Wallet.css'

type Data={balance:number;pending?:string;recent:{id:string;item:string;at:number;delta:number}[]}
type Reply=Data&{paymentId:string;url:string}
type Order={item:string;name:string;price:number;to?:string;attempt:string;resolve:(id:string)=>void}
export function Coin(){return <img width="19" height="19" src={coin} alt="монет" style={{verticalAlign:'middle'}}/>}
export function useWallet(accountId?:string|null,header=false){
  const [data,set]=useState<Data>()
  const [order,ask]=useState<Order>()
  const [opened,open]=useState(false)
  const [amount,amountTo]=useState(100)
  const [busy,work]=useState(false)
  const lock=useRef(false)
  const [error,warn]=useState('')
  const [invoice,wait]=useState<{id:string;url:string}>()
  const key='hyt.wallet.'+accountId
  const demo=():Data=>JSON.parse(localStorage.getItem(key)||'null')??{balance:350,recent:[]}
  const request=(body:Record<string,unknown>)=>api.referral<Reply>(accountId!,'shop/wallet',body)
  async function refresh(){
    if(!accountId||lock.current)return
    try{
      const inv=localStorage.getItem(key+'.invoice')
      if(inv&&isTauri&&(header||opened)){
        const p=JSON.parse(inv)
        wait(p)
        const r=await api.shopPayment(accountId,p.id)
        if(r.status!=='pending'){localStorage.removeItem(key+'.invoice');wait(undefined)}
      }
      if(isTauri&&!localStorage.getItem(key+'.invoice'))wait(undefined)
      set(isTauri?await request({action:'balance'}):demo())
      warn('')
    }catch(e){warn((e as Error).message)}
  }
  useEffect(()=>{
    set(undefined);wait(undefined);open(false);ask(undefined)
    if(!accountId)return
    void refresh()
    const onFocus=()=>void refresh()
    const poll=header?setInterval(()=>{if(!document.hidden)void refresh()},30000):undefined
    window.addEventListener('focus',onFocus)
    window.addEventListener('wallet-change',onFocus)
    return ()=>{clearInterval(poll);window.removeEventListener('focus',onFocus);window.removeEventListener('wallet-change',onFocus)}
  },[accountId])
  useEffect(()=>{
    if(!invoice&&!data?.pending)return
    const id=setInterval(()=>void refresh(),6000)
    return ()=>clearInterval(id)
  },[invoice,data?.pending,accountId])
  function buy(item:string,name:string,price:number,to?:string){
    return new Promise<string>(resolve=>{
      ask({item,name,price,to,resolve,attempt:crypto.randomUUID()})
      open(true)
      void refresh()
    })
  }
  function close(){
    if(lock.current)return
    order?.resolve('')
    ask(undefined);open(false)
  }
  async function submit(top:boolean){
    if(lock.current||!accountId||(!top&&!order))return
    lock.current=true;work(true);warn('')
    try{
      const confirm=top?amount:order!.price
      const item=top?'coins':order!.item
      if(!Number.isSafeInteger(confirm)||confirm<(top?10:1)||(top&&confirm>10000))throw Error('Введите целую сумму от 10 до 10 000 ₽')
      if(isTauri){
        const r=await request({action:top?'topup':'buy',item,confirm,to:top?undefined:order!.to,attempt:top?crypto.randomUUID():order!.attempt})
        set(r)
        if(top){
          if(!r.url.startsWith('https://'))throw Error('Не получена ссылка на оплату')
          const inv={id:r.paymentId,url:r.url}
          localStorage.setItem(key+'.invoice',JSON.stringify(inv));wait(inv)
          await openExternal(r.url)
          return
        }
        order!.resolve(r.paymentId)
      }else{
        const d=demo(),delta=top?confirm:-confirm
        if(d.balance+delta<0)throw Error('Недостаточно монет')
        const id=top?crypto.randomUUID():(await api.shopBuy(accountId,item,order!.to)).paymentId
        d.balance+=delta
        d.recent.unshift({id,item:top?'Пополнение':order!.name,at:Date.now(),delta})
        localStorage.setItem(key,JSON.stringify(d));set(d)
        if(top)return
        order!.resolve(id)
      }
      ask(undefined);open(false)
    }catch(e){warn((e as Error).message)}
    finally{lock.current=false;work(false);window.dispatchEvent(new Event('wallet-change'))}
  }
  const short=order&&data?order.price-data.balance:0
  const panel=accountId&&<>
    <button title="Кошелёк HytCoin" className={'hc-entry'+(header?' hc-head':'')} onClick={()=>{open(true);void refresh()}}><Coin/> {data?.balance??'…'} HC <Plus size={15}/></button>
    {opened&&createPortal(<Modal title={order?'Подтвердите покупку':'Кошелёк Hytpotchi'} onClose={close}>
      <section className="hc-wallet">
        <div className="hc-card"><div><small><WalletCards size={15}/> HytCoin · {isTauri?'Баланс':'Демо'}</small><strong>{data?.balance??'…'} HC</strong>1 монета = 1 ₽</div><img src={coin} alt="HytCoin"/></div>
        {error&&<div role="alert">{error}</div>}
        {data?.pending&&<small>Выдаём покупку. Повторно платить не нужно.</small>}
        {order&&<><b>{order.name}{order.to?' → '+order.to:''} · {order.price} HC</b>
          {short>0?<span>Не хватает {short} HC</span>:<button className="btn primary" disabled={!data||busy||!!data.pending} onClick={()=>void submit(false)}>Списать {order.price} HC</button>}</>}
        {(!order||short>0)&&<>
          <div className="hc-options">{[50,100,250,500].map(v=><button key={v} aria-pressed={amount===v} onClick={()=>amountTo(v)}><Coin/>{v}</button>)}</div>
          <label>Своя сумма, ₽ <input type="number" min={10} max={10000} value={amount||''} onChange={e=>amountTo(Number(e.target.value))}/></label>
          {invoice?<><button className="btn primary" onClick={()=>void openExternal(invoice.url)}>Вернуться к оплате</button>
            <button className="btn ghost" onClick={()=>{localStorage.removeItem(key+'.invoice');wait(undefined)}}>Скрыть счёт без отмены</button></>:<button className="btn primary" disabled={busy||amount<10||amount>10000||!Number.isInteger(amount)} onClick={()=>void submit(true)}>{isTauri?'Пополнить за '+amount+' ₽':'Начислить '+amount+' HC в демо'}</button>}
        </>}
        <button className="btn ghost sm" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={14}/> Обновить баланс</button>
        {!order&&data?.recent.slice(0,8).map((r,i)=><div className="hc-row" key={i}><small>{new Date(r.at).toLocaleDateString('ru')} · {r.item==='coins'?'Пополнение':r.item}</small><b>{r.delta>0?'+':''}{r.delta} HC</b></div>)}
      </section>
    </Modal>,document.body)}
  </>
  return {panel,buy}
}
