import {useEffect,useRef,useState} from 'react'
import {api} from '../lib/ipc'
import {readBook,type QuestBook} from '../lib/studioQuests'
import {mergeEdits} from '../lib/liveMerge'

type Update={code:string;owner:boolean;revision:number;book?:QuestBook;conflict?:boolean}
type Room=Update & {book:QuestBook}
const checked=(b:unknown)=>readBook(JSON.stringify(b))
export function LiveQuests({book,change}:{book:QuestBook;change:(b:QuestBook,record?:boolean)=>void}){
  const [room,setRoom]=useState<Room>()
  const [code,setCode]=useState('')
  const [error,warn]=useState('')
  const [joining,lock]=useState(false)
  const [conflict,ask]=useState<Room>()
  const [synced,status]=useState(0)
  const current=useRef(book)
  const edit=useRef(change)
  current.current=book
  edit.current=change

  async function connect(create:boolean){
    lock(true);warn('')
    try{
      const data=await api.creator<Room>(create?{action:'room.create',book:checked(book)}:{action:'room.join',code:code.trim()})
      const next=checked(data.book)
      if(!create)edit.current(next)
      current.current=next
      setRoom({...data,book:next});status(data.revision)
    }catch(e){warn((e as Error).message)}
    finally{lock(false)}
  }
  useEffect(()=>{
    if(!room||conflict)return
    let stopped=false, sending=false
    let base=room.book,revision=room.revision
    function receive(data:Update,sent?:QuestBook) {
      if(stopped||!data.book||data.revision<=revision)return
      const next=checked(data.book)
      const common=sent&&!data.conflict?sent:base
      try{
        const merged=checked(mergeEdits(common,current.current,next))
        if(JSON.stringify(merged)!==JSON.stringify(current.current)){
          current.current=merged
          edit.current(merged,false)
        }
        base=next;revision=data.revision;status(revision);warn('')
      }catch(e){
        stopped=true;ask({...room!,book:next,revision:data.revision});warn((e as Error).message)
      }
    }
    const tick=setInterval(async()=>{
      if(stopped||sending||JSON.stringify(base)===JSON.stringify(current.current))return
      sending=true
      try{
        const sent=checked(current.current)
        const data=await api.creator<Update>({action:'room.write',code:room.code,revision,book:sent})
        receive(data,sent)
      }catch(e){if(!stopped)warn((e as Error).message)}
      finally{sending=false}
    },480)
    async function listen(){
      while(!stopped){
        try{
          const data=await api.creator<Update>({action:'room.wait',code:room!.code,revision})
          if(!sending)receive(data)
          else await new Promise(resolve=>setTimeout(resolve,300))
        }catch(e){
          if(!stopped)warn((e as Error).message)
          await new Promise(resolve=>setTimeout(resolve,3500))
        }
      }
    }
    void listen()
    return ()=>{stopped=true;clearInterval(tick)}
  },[room,conflict])
  function disconnect(){setRoom(undefined);ask(undefined);warn('')}
  return <section>
    <strong>Совместная правка</strong>
    {!room ? <>
      <small>Код на 24 часа даёт доступ к книге квестов. При входе откроется книга комнаты. Сохраните свою перед подключением.</small>
      <div className="sa-line">
        <button className="btn ghost sm" disabled={joining} onClick={()=>void connect(true)}>Создать комнату</button>
        <input placeholder="Код приглашения" value={code} onChange={e=>setCode(e.target.value)}/>
        <button className="btn ghost sm" disabled={joining||!code.trim()} onClick={()=>void connect(false)}>Войти</button>
      </div>
    </> : <>
      <span>Версия комнаты {synced} · Сохраняйте итоговую книгу на диск отдельно.</span>
      <div className="sa-line">
        <input value={room.code} aria-label="Код комнаты" readOnly onFocus={e=>e.target.select()}/>
        <button className="btn ghost sm" onClick={disconnect}>Выйти</button>
        {room.owner&&<button className="btn ghost sm" onClick={()=>void api.creator({action:'room.close',code:room.code}).then(disconnect).catch(e=>warn(e.message))}>Закрыть для всех</button>}
      </div>
      {conflict&&<div className="sa-line">
        <button className="btn ghost sm" onClick={()=>{edit.current(conflict.book);setRoom(conflict);ask(undefined);warn('')}}>Принять книгу комнаты</button>
        <button className="btn ghost sm" onClick={disconnect}>Оставить свою и выйти</button>
      </div>}
    </>}
    {error&&<span role="alert">{error}</span>}
  </section>
}
