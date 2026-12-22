import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { Instance, ShaderPlan } from '../lib/types'
import { Modal } from './Modal'
import { IconSun } from './Icons'

/** «Шейдеры» в один клик (ROADMAP 16) */
export function ShadersModal({ inst, onClose }: { inst: Instance; onClose: () => void }) {
  const toast = useStore((s) => s.toast)
  const setPack = useStore((s) => s.setPack)
  const [plan, setPlan] = useState<ShaderPlan | null>(null)
  const [picked, setPicked] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let on = true
    api.shadersPlan(inst.id).then((p) => {
      if (!on) return
      setPlan(p)
      setPicked(p.active ?? p.options.filter((o) => o.available)[1]?.slug ?? p.options.find((o) => o.available)?.slug ?? '')
    }, (e) => on && setError((e as Error).message))
    return () => {
      on = false
    }
  }, [inst.id])

  async function run(work: () => Promise<void>, done: string) {
    setBusy(true)
    setError('')
    try {
      await work()
      useStore.setState((s) => ({ dropTick: s.dropTick + 1 }))
      toast('success', done)
      onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPack(null)
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Шейдеры"
      subtitle="Красивый свет, тени и вода. Моды для них лаунчер поставит сам"
      onClose={() => !busy && onClose()}
      width={560}
      footer={
        <>
          {plan?.active && (
            <button className="btn ghost" disabled={busy || inst.running} onClick={() => void run(() => api.shadersUndo(inst.id), 'Шейдеры убраны, сборка как раньше')}>
              Убрать шейдеры
            </button>
          )}
          <span className="spacer" />
          <button className="btn ghost" disabled={busy} onClick={onClose}>Закрыть</button>
          <button
            className="btn primary"
            disabled={!plan || !!plan.unsupported || !picked || picked === plan.active || busy || inst.running}
            onClick={() => void run(() => api.shadersApply(inst.id, picked, `shaders-${Date.now()}`), 'Шейдеры включены. В игре их можно настроить: Настройки → Графика')}
          >
            <IconSun size={15} /> {busy ? 'Ставим…' : plan?.active ? 'Сменить' : 'Включить'}
          </button>
        </>
      }
    >
      <div className="share-body">
        {!plan && !error && <p className="muted"><span className="spinner xs" /> Смотрим, что подойдёт этой сборке…</p>}
        {plan?.unsupported && <div className="info-box warn"><strong>Здесь не получится</strong><span>{plan.unsupported}</span></div>}
        {!!plan?.options.length && (
          <div className="tool-list" role="radiogroup" aria-label="Шейдер">
            {plan.options.map((o) => (
              <label key={o.slug} className={`tool-row ${o.available ? '' : 'off'}`}>
                <input type="radio" name="shader" checked={picked === o.slug} disabled={!o.available || busy} onChange={() => setPicked(o.slug)} />
                <div>
                  <strong>{o.level}{plan.active === o.slug ? ' · включён' : ''}</strong>
                  <p className="muted small">{o.title}. {o.available ? o.about : `Нет для Minecraft ${inst.gameVersion}`}</p>
                </div>
              </label>
            ))}
          </div>
        )}
        {plan && !plan.unsupported && <p className="muted small">Шейдеры сильно снижают FPS. Если игра тормозит, выберите вариант полегче или уберите их здесь же.</p>}
        {inst.running && <p className="warn">Сначала закройте игру</p>}
        {error && <p className="warn" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
