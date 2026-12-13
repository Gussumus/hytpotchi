import { useStore } from '../store'
import { IconPackage } from './Icons'

function heading(label: string, job?: string) {
  if (job?.startsWith('studio-')) return 'Ставим моды проекта'
  return label.startsWith('Готовим сборку') || label.includes('друга') ? 'Ставим сборку друга' : 'Устанавливаем модпак'
}

/** Модальный прогресс установки модпака */
export function PackProgress() {
  const pack = useStore((s) => s.pack)
  if (!pack) return null
  const pct = pack.total > 0 ? Math.round((pack.done / pack.total) * 100) : 0
  return (
    <div className="modal-backdrop">
      <div className="modal pack-modal" role="dialog" aria-label="Установка модпака">
        <div className="pack-icon">
          <IconPackage size={28} />
        </div>
        <h2>{heading(pack.label, pack.job)}</h2>
        <p className="muted">{pack.label}</p>
        <div className="bar">
          <div style={{ width: `${pct}%` }} />
        </div>
        <span className="muted small">
          {pack.total > 1 ? `${pack.done} из ${pack.total}` : 'Подождите…'}
        </span>
      </div>
    </div>
  )
}
