import { useState } from 'react'
import { api, isTauri, type ModUpdateReport } from '../lib/ipc'
import type { Instance } from '../lib/types'
import { useStore } from '../store'
import { useDownloads } from './Downloads'

export function ModUpdates({inst,reload}:{inst:Instance; reload:()=>void}) {
  const [report,show] = useState<ModUpdateReport>()
  const [chosen,pick] = useState<string[]>([])
  const [busy,work] = useState('')
  const [message,setMessage] = useState('')
  const [error,warn] = useState('')
  const [held,setHeld] = useState<string[]>([])
  const locked = useDownloads(s=>s.running) || inst.running
  const preparing = useStore(s=>!!s.progress[inst.id])
  const disabled = !!busy || locked || preparing
  async function check() {
    work('Проверяем каталоги…')
    warn('')
    setMessage('')
    setHeld([])
    show(undefined)
    try {
      const result = await api.modUpdates(inst.id)
      show(result)
      pick(result.updates.map(u=>u.project))
    } catch(e) { warn(String(e)) } finally { work('') }
  }
  async function apply() {
    const list = report?.updates.filter(u=>chosen.includes(u.project))
    if (!list?.length || !window.confirm('Обновить моды (' + list.length + ')? Предыдущая точка отката ремонта будет заменена копией текущих модов и списка контента.')) return
    work('Подготавливаем обновления…')
    warn('')
    try {
      const left = await api.modUpdatesApply(inst.id,Object.fromEntries(list.map(u=>[u.project,u.version])))
      show(undefined)
      setHeld(left)
      reload()
      setMessage(isTauri ? 'Обновлено модов · '+(list.length-left.length)+'. Для отмены откройте «Починить» → «Откат ремонта».' : 'Демо · файлы остались без изменений')
    } catch(e) { warn(String(e)) } finally { work('') }
  }
  return <section className="restore-list">
    <div className="row" style={{flexWrap:'wrap'}}>
      <button className="btn ghost sm" disabled={disabled} onClick={check}>{busy || 'Проверить обновления модов'}</button>
      <small className="muted">{locked||preparing?'Дождитесь завершения загрузок и закройте игру':'Включённые моды из Modrinth и CurseForge'}</small>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {!!held.length && <details open><summary>Остались прежними, новые версии не подойдут этой сборке · {held.length}</summary>{held.map(s=><p key={s}>{s}</p>)}</details>}
    {report && <>
      <p role="status">Проверено · {report.checked}　Доступно обновлений · {report.updates.length}</p>
      {!!report.skipped.length && <details><summary>Пропущено · {report.skipped.length}</summary>{report.skipped.map((s,i)=><p key={i}>{s}</p>)}</details>}
      {report.updates.map(u=><label key={u.project} className="task310">
        <input type="checkbox" checked={chosen.includes(u.project)} disabled={disabled} onChange={e=>pick(e.target.checked?[...chosen,u.project]:chosen.filter(id=>id!==u.project))}/>
        <span>{u.title}<small>{u.current} → {u.next}</small></span>
        <small>{u.project.startsWith('cf:')?'CurseForge':'Modrinth'}</small>
      </label>)}
      {!!report.updates.length && <>
        <p>Перед заменой создадим точку отката. Моды, новые версии которых не подойдут остальным, останутся прежними.</p>
        <button className="btn primary sm" disabled={disabled||!chosen.length} onClick={apply}>Обновить выбранные · {chosen.length}</button>
      </>}
    </>}
  </section>
}
