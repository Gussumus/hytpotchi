import { useStore } from '../store'
import { IconPackage } from './Icons'
import { useState } from 'react'
import { api,isTauri } from '../lib/ipc'

function Pause({job}:{job:string}) {
  const [paused,set]=useState(false)
  const [busy,lock]=useState(false)
  const toast=useStore(s=>s.toast)
  return <div>
    <button className="btn ghost sm" disabled={busy} onClick={async()=>{
      lock(true)
      try {await api.packPause(job,!paused); set(!paused)}
      catch(e){toast('info',(e as Error).message)}
      finally{lock(false)}
    }}>{paused?'Продолжить':'Пауза'}</button>
    {paused && <p className="muted small">Текущие файлы докачаются. Новые подождут.</p>}
  </div>
}

function heading(label: string, job?: string) {
  if (job?.startsWith('export-')) return 'Экспортируем модпак'
  if (job?.startsWith('studio-')) return 'Ставим моды проекта'
  if (job?.startsWith('share-')) return 'Ставим сборку'
  return label.startsWith('Готовим сборку') || label.includes('друга') ? 'Ставим сборку друга' : 'Устанавливаем модпак'
}

/** Модальный прогресс установки модпака */
export function PackProgress() {
  const pack = useStore((s) => s.pack)
  if (!pack) return null
  const pct = pack.total > 0 ? Math.round((pack.done / pack.total) * 100) : 0
  return (
    <div className="modal-backdrop">
      <div className="modal pack-modal" role="dialog" aria-label={heading(pack.label,pack.job)}>
        <div className="pack-icon">
          <IconPackage size={28} />
        </div>
        <h2>{heading(pack.label, pack.job)}</h2>
        <p className="muted">{pack.label}</p>
        {pack.job?.startsWith('export-') && pack.done < pack.total && pack.label !== 'Выберите файл' &&
          <button className="btn ghost sm" onClick={()=>api.cancelExport(pack.job!).catch(e=>useStore.getState().toast('info',String(e)))}>Отменить</button>}
        <div className="bar">
          <div style={{ width: `${pct}%` }} />
        </div>
        {isTauri && (pack.job?.startsWith('studio-') || (!pack.job && pack.label==='Скачиваем моды')) && <Pause key={pack.job??'mrpack'} job={pack.job??'mrpack'}/>}
        <span className="muted small">
          {pack.total > 1 ? `${pack.done} из ${pack.total}` : 'Подождите…'}
        </span>
      </div>
    </div>
  )
}
