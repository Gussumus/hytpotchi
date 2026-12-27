import {useEffect,useState} from 'react'
import {api} from '../lib/ipc'
import type {Account} from '../lib/types'
import type {ProfileEntry} from '../../server/skins/src/profile-history'
import {giftItems} from '../../server/skins/src/profile-custom'

type Page={rows:ProfileEntry[];before:number}
export function ProfileHistory({account,target,awards}:{awards:import('../../server/skins/src/profile-awards').Award[];account:Account;target?:string}){
  const [query,set]=useState({nick:target||'',by:'',item:'',action:'',from:'',to:''})
  const [page,show]=useState<Page>({rows:[],before:0})
  const [busy,work]=useState(false)
  const [error,warn]=useState('')
  async function search(q:typeof query,before?:number){
    work(true);warn('')
    const start=q.from?+new Date(q.from+'T00:00'):0
    const end=new Date(q.to+'T00:00')
    try{
      const to=q.to?end.setDate(end.getDate()+1):0
      if(to&&start>=to)throw Error('Проверьте даты')
      const data=await api.adminCall<Page>(account.id,'profile/history',{nick:q.nick.trim(),filters:{...q,from:start,to},before})
      show(prev=>before?{...data,rows:prev.rows.concat(data.rows)}:data)
    }catch(e){warn((e as Error).message)}finally{work(false)}
  }
  useEffect(()=>{void search(query)},[])
  function field(key:keyof typeof query){
    return {value:query[key],onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLSelectElement>)=>{
      set({...query,[key]:e.target.value});show({rows:[],before:0});warn('')
    }}
  }
  return <>
    <form onSubmit={e=>{e.preventDefault();void search(query)}}>
      <fieldset disabled={busy} className="pa-tools pa-filters">
        <input aria-label="Игрок" placeholder="Все игроки" {...field('nick')}/>
        <input aria-label="Администратор" placeholder="Администратор или ID" {...field('by')}/>
        <select aria-label="Операция" {...field('action')}><option value="">Все операции</option><option value="grant">Выдача</option><option value="revoke">Снятие</option></select>
        <select aria-label="Предмет" {...field('item')}><option value="">Все предметы</option>{[...giftItems,...awards].map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <label>С <input type="date" {...field('from')}/></label>
        <label>по <input type="date" {...field('to')}/></label>
        <button className="btn primary">Показать</button>
        <button type="button" className="btn ghost" onClick={()=>{const all={nick:'',by:'',item:'',action:'',from:'',to:''};set(all);void search(all)}}>Вся история</button>
      </fieldset>
    </form>
    {error&&<div role="alert">{error}</div>}
    {!busy&&!error&&!page.rows.length&&<small>{page.before?'В этой части журнала совпадений нет':'Нет записей. Измените фильтры и нажмите «Показать».'}</small>}
    {page.rows.map((x,i)=><article className="pa-event" key={i}>
      <strong style={{color:x.action==='grant'?'var(--mint)':'#ffb498'}}>{x.action==='grant'?'Выдача':'Снятие'} · {x.items.map(t=>t.name).join(', ')}</strong>
      <time>{new Date(x.at).toLocaleString('ru-RU')}</time>
      <span>Игрок · {x.nick}<small>ID {x.uid}</small></span><span>Администратор · {x.by}<small>ID {x.actor}</small></span>
    </article>)}
    {busy?<small>Загрузка журнала…</small>:page.before>0&&<button className="btn ghost" onClick={()=>void search(query,page.before)}>Показать ещё</button>}
  </>
}
