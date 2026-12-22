import { useState } from 'react'
import type {LocalContent} from '../lib/types'
import { formatSize } from '../lib/format'
import { useStore } from '../store'

type Snapshot = {time:number; files:Record<string,string>}
function read(key:string):Snapshot[] {
  try {
    const saved=JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(saved) ? saved.filter(s=>Number.isFinite(s?.time) && s.files && typeof s.files==='object').slice(0,8) : []
  } catch { return [] }
}

export function ContentHistory({id,items}:{id:string;items:LocalContent[]}) {
  const key='hyt.contents.'+id
  const [history,setHistory]=useState(()=>read(key))
  const [index,select]=useState(0)
  const toast=useStore(s=>s.toast)
  const files=Object.fromEntries(items.map(i=>[i.kind+'/'+i.filename, (i.enabled?'вкл':'выкл')+' · '+i.size]))
  const old=history[index]?.files
  const changes=old ? [
    ...Object.keys(files).filter(k=>!(k in old)).map(k=>'Добавлено · '+k),
    ...Object.keys(old).filter(k=>!(k in files)).map(k=>'Убрано · '+k),
    ...Object.keys(files).filter(k=>k in old && old[k]!==files[k]).map(k=>'Изменено · '+k)
  ] : []
  const total=items.reduce((sum,i)=>sum+i.size,0)
  function save() {
    try {
      const next=[{time:Date.now(),files},...history].slice(0,8)
      localStorage.setItem(key,JSON.stringify(next))
      setHistory(next)
      select(0)
      toast('success','Состав сохранён для сравнения')
    } catch { toast('error','Не удалось сохранить список файлов') }
  }
  return <details className="restore-list">
    <summary>Состав сборки · {formatSize(total)} · {items.length} файлов</summary>
    {([['mod','Моды'],['resourcepack','Ресурспаки'],['shader','Шейдеры']] as const).map(([kind,label])=>{
      const size=items.reduce((n,i)=>n+(i.kind===kind?i.size:0),0)
      return <div key={kind} className="task310"><span>{label}</span>
        <progress value={size} max={total||1}/>{formatSize(size)}</div>
    })}
    <p>Сравнение по имени, размеру и состоянию файлов. Хранятся последние восемь списков. Для отката файлов используйте историю Studio.</p>
    <div className="row">
      <button className="btn ghost sm" onClick={save}>Запомнить состав</button>
      {old && <select aria-label="Сравнить с сохранённым списком" value={index} onChange={e=>select(Number(e.target.value))}>
        {history.map((h,i)=><option value={i} key={i}>{new Date(h.time).toLocaleString('ru-RU')}</option>)}
      </select>}
    </div>
    {old && <p>{changes.length ? 'Изменений · '+changes.length : 'Совпадает с сохранённым списком'}</p>}
    {changes.map(line=><p key={line}>{line}</p>)}
  </details>
}
