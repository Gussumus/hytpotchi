import { useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { DiskUsage as Usage } from '../lib/types'
import { formatSize } from '../lib/format'
import '../styles-tools.css'

/** «Настройки» → «Данные»: что занимает место, очистка кэша и автокопий (ROADMAP 33) */
export function DiskUsage() {
  const toast = useStore((s) => s.toast)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)

  async function run(key: string, work: () => Promise<number | void>) {
    setBusy(key)
    try {
      const freed = await work()
      if (typeof freed === 'number') toast('success', freed ? `Освободили ${formatSize(freed)}` : 'Удалять нечего')
      setUsage(await api.diskUsage())
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
      setConfirm(null)
    }
  }

  if (!usage)
    return (
      <div className="setting-row">
        <div>
          <h3>Место на диске</h3>
          <p className="muted small">Посчитаем, сколько занимают сборки, миры и общие файлы. На больших сборках это займёт до минуты.</p>
        </div>
        <button className="btn ghost sm" disabled={!!busy} onClick={() => void run('count', async () => {})}>
          {busy ? 'Считаем…' : 'Посчитать'}
        </button>
      </div>
    )

  const max = Math.max(1, ...usage.instances.map((i) => i.total))
  return (
    <div className="disk-usage">
      <div className="setting-row">
        <div>
          <h3>Место на диске</h3>
          <p className="muted small">
            {usage.free !== null && `Свободно ${formatSize(usage.free)}. `}
            Игра, ресурсы и Java для всех сборок занимают {formatSize(usage.shared)}. Без них не запустить игру без интернета.
          </p>
        </div>
        <button className="btn ghost sm" disabled={!!busy || !usage.cache} onClick={() => void run('cache', api.cacheClear)}>
          {busy === 'cache' ? 'Очищаем…' : usage.cache ? `Очистить кэш, ${formatSize(usage.cache)}` : 'Кэш пуст'}
        </button>
      </div>
      <ul>
        {usage.instances.map((i) => (
          <li key={i.id}>
            <div className="disk-row">
              <strong>{i.name}</strong>
              <span>{formatSize(i.total)}</span>
            </div>
            <div className="disk-bar" aria-hidden>
              <span style={{ width: `${(i.total / max) * 100}%` }} />
            </div>
            <div className="disk-row muted small">
              <span>
                Моды {formatSize(i.mods)}, миры {formatSize(i.worlds)}, копии миров {formatSize(i.copies)}
              </span>
              {i.copies > 0 &&
                (confirm === i.id ? (
                  <span className="row">
                    <button className="btn danger sm" disabled={!!busy} onClick={() => void run(i.id, () => api.worldCopiesClear(i.id))}>
                      {busy === i.id ? 'Удаляем…' : 'Удалить автокопии'}
                    </button>
                    <button className="btn ghost sm" onClick={() => setConfirm(null)}>
                      Отмена
                    </button>
                  </span>
                ) : (
                  <button className="link-btn" disabled={!!busy} onClick={() => setConfirm(i.id)}>
                    Удалить автокопии
                  </button>
                ))}
            </div>
          </li>
        ))}
      </ul>
      {!usage.instances.length && <p className="muted small">Сборок пока нет.</p>}
    </div>
  )
}
