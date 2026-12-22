import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { loaderName } from '../lib/format'
import type { Instance, ShareUpdatePlan } from '../lib/types'
import { Modal } from './Modal'
import { Missing, installPack } from './SharePack'
import { IconDownload, IconRefresh } from './Icons'

/** Сервер спрашиваем не чаще раза в полчаса на сборку */
const EVERY = 30 * 60_000
const checked = new Map<string, { at: number; found: boolean }>()

/** «Автор обновил сборку» на странице сборки, поставленной по коду (ROADMAP 51) */
export function ShareUpdate({ inst }: { inst: Instance }) {
  const [found, setFound] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const last = checked.get(inst.id)
    if (last && Date.now() - last.at < EVERY) {
      setFound(last.found)
      return
    }
    let on = true
    setFound(false)
    api.shareCheck(inst.id).then((yes) => {
      checked.set(inst.id, { at: Date.now(), found: yes })
      if (on) setFound(yes)
    }, () => {})
    return () => {
      on = false
    }
  }, [inst.id])
  if (!found) return null
  return (
    <div className="share-update">
      <IconRefresh size={16} />
      <span>Автор обновил эту сборку</span>
      <button className="btn primary sm" onClick={() => setOpen(true)}>Посмотреть</button>
      {open && (
        <UpdateModal
          inst={inst}
          onClose={() => setOpen(false)}
          onDone={() => {
            checked.set(inst.id, { at: Date.now(), found: false })
            setFound(false)
          }}
        />
      )}
    </div>
  )
}

function Names({ title, names }: { title: string; names: string[] }) {
  if (!names.length) return null
  return (
    <div className="field">
      <span>{title} · {names.length}</span>
      <ul className="share-files">{names.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  )
}

function UpdateModal({ inst, onClose, onDone }: { inst: Instance; onClose: () => void; onDone: () => void }) {
  const toast = useStore((s) => s.toast)
  const setPack = useStore((s) => s.setPack)
  const [plan, setPlan] = useState<ShareUpdatePlan | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let on = true
    api.sharePlan(inst.id).then((p) => on && setPlan(p), (e) => on && setError((e as Error).message))
    return () => {
      on = false
    }
  }, [inst.id])

  async function apply() {
    if (!plan) return
    setBusy(true)
    setError('')
    const job = `share-${Date.now()}`
    try {
      await api.shareApply(inst.id, plan.rev, plan.pack, job)
      useStore.setState((s) => ({ dropTick: s.dropTick + 1 }))
      await useStore.getState().refreshInstances()
      toast('success', 'Сборка обновлена. Вернуть прежние моды можно через «Починить»')
      onDone()
      onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPack(null)
      setBusy(false)
    }
  }

  const same = plan && !plan.separate && !plan.added.length && !plan.updated.length && !plan.removed.length
  return (
    <Modal
      title="Обновление сборки"
      subtitle={inst.name}
      onClose={() => !busy && onClose()}
      footer={
        plan && (
          <>
            <button className="btn ghost" disabled={busy} onClick={onClose}>Не сейчас</button>
            {plan.separate ? (
              <button
                className="btn primary"
                onClick={() => {
                  onClose()
                  void installPack(plan.pack.name, (job) => api.shareInstall(plan.code, plan.from, plan.rev, plan.pack, job))
                }}
              >
                <IconDownload size={15} /> Поставить отдельно
              </button>
            ) : (
              <button className="btn primary" disabled={busy || inst.running} onClick={apply}>
                {busy ? 'Обновляем…' : inst.running ? 'Сначала закройте игру' : 'Обновить'}
              </button>
            )}
          </>
        )
      }
    >
      <div className="share-body">
        {!plan && !error && <p className="muted"><span className="spinner xs" /> Смотрим, что изменилось…</p>}
        {plan?.separate && (
          <p>
            Автор {plan.from} перешёл на Minecraft {plan.pack.mc}, {loaderName(plan.pack.loader)}. Поставим её новой сборкой, а эта останется
            вместе с мирами.
          </p>
        )}
        {plan && !plan.separate && (
          <>
            <p>{same ? 'У вас уже стоят нужные файлы, осталось отметить обновление.' : `Что изменил автор ${plan.from}:`}</p>
            <Names title="Добавятся" names={plan.added} />
            <Names title="Обновятся" names={plan.updated.map(([, name]) => name)} />
            <Names title="Уберутся" names={plan.removed} />
            <Missing names={plan.pack.missing} text="Этих файлов автора нет на Modrinth и CurseForge, попросите их у него" />
            <p className="muted small">Ваши моды, настройки и миры останутся. Моды это программы, обновляйтесь только у тех, кому доверяете.</p>
          </>
        )}
        {error && <p className="warn" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
