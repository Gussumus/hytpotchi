import { useState } from 'react'
import { api } from '../lib/ipc'
import { useStore } from '../store'
import type { Instance } from '../lib/types'
import { formatMemory } from '../lib/format'
import { IconAlert } from './Icons'

/** 6 ГБ — столько предлагаем, если игре не хватило памяти */
const SUGGESTED_MEMORY_MB = 6144

/**
 * Что показать после вылета игры простыми словами: причину (если её узнали),
 * одно действие и кнопку «Открыть журнал». Если причина неизвестна — честно пишем, что журнал сохранён.
 */
export function CrashExplain({ inst, onRepair }: { inst: Instance; onRepair: () => void }) {
  const crashed = useStore((s) => s.crashes[inst.id])
  const hint = useStore((s) => s.hints[inst.id])
  const setInstanceTab = useStore((s) => s.setInstanceTab)
  const system = useStore((s) => s.system)
  const refreshInstances = useStore((s) => s.refreshInstances)
  const toast = useStore((s) => s.toast)
  const [busy, setBusy] = useState(false)
  if (!crashed) return null

  // Память уже подняли — кнопку не предлагаем второй раз
  const raisedAlready = inst.memoryMb >= SUGGESTED_MEMORY_MB
  const isMemory = hint?.action?.kind === 'memory'
  // На компьютере с малым объёмом ОЗУ 6 ГБ выделить нельзя — игра тогда вообще не запустится
  const noRoom = !!system && SUGGESTED_MEMORY_MB > system.totalMemoryMb * 0.8
  const action = hint?.action && !(isMemory && (raisedAlready || noRoom)) ? hint.action : null
  let text = hint?.hint
  // После нажатия кнопки прежний совет «поднимите память» уже неверен
  if (isMemory && raisedAlready) text = `Памяти теперь ${formatMemory(inst.memoryMb)}. Запустите игру снова.`
  else if (isMemory && noRoom) text = 'Игре не хватило памяти. Закройте браузер и другие тяжёлые программы.'

  async function runAction() {
    if (!action) return
    if (action.kind === 'repair') return onRepair()
    if (action.kind === 'mods') return setInstanceTab('mods')
    setBusy(true)
    try {
      await api.instanceUpdate(inst.id, { memoryMb: SUGGESTED_MEMORY_MB })
      await refreshInstances()
      toast('success', 'Память поднята до 6 ГБ. Запустите игру снова.')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="crash-explain" role="status">
      <div className="crash-explain-text">
        <IconAlert size={16} />
        <div>
          {hint ? (
            <>
              <strong>{hint.title}.</strong>
              <p>{text}</p>
            </>
          ) : (
            <strong>Игра упала, журнал сохранён.</strong>
          )}
        </div>
      </div>
      <div className="row">
        {!action && <button className="btn primary sm" onClick={onRepair}>Проверить сборку</button>}
        {action && (
          <button className="btn primary sm" disabled={busy} onClick={() => void runAction()}>
            {action.label}
          </button>
        )}
        <button className="btn ghost sm" onClick={() => void api.openSubfolder(inst.id, 'logs')}>
          Открыть журнал
        </button>
      </div>
    </div>
  )
}
