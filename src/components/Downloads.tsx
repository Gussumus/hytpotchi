import { create } from 'zustand'
import { createPortal } from 'react-dom'
import { api } from '../lib/ipc'
import { useStore } from '../store'
import { Modal } from './Modal'

type Task = {id:string; title:string; instance:string; pack:string; error?:string}
interface Queue {
  pending:Task[]
  history:Task[]
  running:boolean
  pause:boolean
  revision:number
}
export const useDownloads = create<Queue>(() => ({pending:[], history:[], running:false, pause:false, revision:0}))

export function toggleTask(item:Task) {
  useDownloads.setState(({pending,running}) => {
    const found = pending.find(t => t.id === item.id && t.instance === item.instance)
    if (found && running && found === pending[0]) return {}
    return {pending:found ? pending.filter(t => t !== found) : [...pending,item]}
  })
}

async function start() {
  if (useDownloads.getState().running) return
  useDownloads.setState({ running:true, pause:false })
  try {
    while (!useDownloads.getState().pause) {
      const current = useDownloads.getState().pending[0]
      if (!current) break
      const {instances,progress} = useStore.getState()
      const instance = instances.find(i => i.id === current.instance)
      let error:string|undefined
      try {
        if (!instance) throw Error('Сборка удалена')
        if (instance.running || progress[current.instance]) throw Error('Сначала закройте игру')
        await api.install(current.id, current.instance)
      } catch (e) { error = e instanceof Error ? e.message : String(e) }
      useDownloads.setState(s => ({
        pending:s.pending.slice(1), revision:s.revision+1,
        history:[{...current,error},...s.history].slice(0,40)
      }))
    }
  } finally { useDownloads.setState({running:false}) }
}

export function Downloads({close}:{close:()=>void}) {
  const {pending,history,running,pause} = useDownloads()
  const progress = useStore(s => s.progress)
  const pack = useStore(s => s.pack)
  const active = [...Object.values(progress),pack].filter(p => !!p)
  return createPortal(<Modal width={640} title="Загрузки" subtitle="Очередь модов работает, пока открыт лаунчер" onClose={close}>
    {active.map((p,i) => <div key={i}><strong>{p.label}</strong><progress style={{width:'100%'}} value={p.total?p.done:undefined} max={p.total||1}/></div>)}
    <div className="section-head"><strong>В очереди · {pending.length}</strong>
      {running ? <button className="btn ghost sm" disabled={pause} onClick={()=>useDownloads.setState({pause:true})}>{pause?'Завершаем текущий мод…':'Пауза после мода'}</button>
      : <button className="btn primary sm" disabled={!pending.length} onClick={start}>{pause?'Продолжить':'Установить по очереди'}</button>}
    </div>
    {!pending.length && <p className="muted">Добавляйте моды кнопкой «В очередь» в каталоге.</p>}
    {pending.map((t,i)=><div className="task310" key={t.instance+':'+t.id}>
      <span>{t.title}<small>{t.pack}</small></span>
      {running && !i ? <strong>Установка…</strong> : <>
        {i > Number(running) && <button className="btn ghost sm" onClick={()=>{const list=[...pending];list.splice(i,1);list.splice(Number(running),0,t);useDownloads.setState({pending:list})}}>Выше</button>}
        <button className="btn ghost sm" onClick={()=>toggleTask(t)}>Убрать</button></>}
    </div>)}
    {!!history.length && <h3>За этот сеанс</h3>}
    {history.map((t,i)=><div className="task310" key={i}><span>{t.title}<small>{t.pack} · {t.error || 'Установлено'}</small></span>
      {t.error && <button className="btn ghost sm" disabled={pending.some(p=>p.instance===t.instance&&p.id===t.id)} onClick={()=>toggleTask(t)}>Повторить</button>}</div>)}
  </Modal>,document.body)
}
