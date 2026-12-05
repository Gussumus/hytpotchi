import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { formatMemory } from '../lib/format'
import type { Instance, RepairProblem, RepairReport, RepairResult, SpeedupPlan } from '../lib/types'
import { Modal } from './Modal'
import { IconAlert, IconCheck, IconCoffee, IconFolder, IconPuzzle, IconRefresh, IconSliders, IconWrench, IconZap } from './Icons'
import '../styles-tools.css'

/**
 * «Ускорить игру» (ROADMAP 31): какие моды оптимизации поставим и сколько памяти дадим.
 * Всё ставится галочками, «Вернуть как было» убирает ровно то, что поставили.
 */
export function SpeedupModal({ inst, onClose }: { inst: Instance; onClose: () => void }) {
  const toast = useStore((s) => s.toast)
  const refreshInstances = useStore((s) => s.refreshInstances)
  const [plan, setPlan] = useState<SpeedupPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [memory, setMemory] = useState(true)
  const [busy, setBusy] = useState<'apply' | 'undo' | null>(null)

  async function load() {
    setPlan(null)
    setError(null)
    try {
      const p = await api.speedupPlan(inst.id)
      setPlan(p)
      setPicked(new Set(p.mods.filter((m) => m.status === 'add').map((m) => m.projectId)))
      setMemory(p.memory.suggestedMb !== p.memory.currentMb)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [inst.id])

  const memoryChange = plan && plan.memory.suggestedMb !== plan.memory.currentMb
  const nothing = picked.size === 0 && !(memory && memoryChange)

  async function apply() {
    if (!plan) return
    setBusy('apply')
    try {
      const res = await api.speedupApply(inst.id, [...picked], memory && memoryChange ? plan.memory.suggestedMb : null)
      await refreshInstances()
      if (res.failed.length) toast('error', `Не всё поставилось: ${res.failed.join('; ')}`)
      toast(
        'success',
        res.installed.length
          ? `Готово: ${res.installed.join(', ')}. Память — ${formatMemory(res.memoryMb)}`
          : `Готово: память — ${formatMemory(res.memoryMb)}`,
      )
      onClose()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function undo() {
    setBusy('undo')
    try {
      const n = await api.speedupUndo(inst.id)
      await refreshInstances()
      toast('success', n ? `Вернули как было: убрано файлов — ${n}` : 'Вернули как было')
      onClose()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  function toggle(id: string) {
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <Modal
      title="Ускорить игру"
      subtitle={`Проверенные моды оптимизации для ${inst.name} и подходящая память`}
      onClose={onClose}
      width={600}
      footer={
        <>
          {plan?.canUndo && (
            <button className="btn ghost" disabled={busy !== null} onClick={() => void undo()}>
              <IconRefresh size={15} /> {busy === 'undo' ? 'Возвращаем…' : 'Вернуть как было'}
            </button>
          )}
          <span className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            Закрыть
          </button>
          <button className="btn primary" disabled={!plan || nothing || busy !== null} onClick={() => void apply()}>
            <IconZap size={15} /> {busy === 'apply' ? 'Ставим…' : 'Ускорить'}
          </button>
        </>
      }
    >
      {error ? (
        <div className="tool-empty">
          <IconAlert size={22} />
          <p>{error}</p>
          <button className="btn ghost sm" onClick={() => void load()}>
            Попробовать снова
          </button>
        </div>
      ) : !plan ? (
        <div className="tool-empty muted">Подбираем моды под Minecraft {inst.gameVersion}…</div>
      ) : (
        <div className="tool-list">
          {plan.unsupported && <div className="tool-note">{plan.unsupported}</div>}
          {plan.mods.map((m) => {
            const can = m.status === 'add'
            return (
              <label key={m.projectId} className={`tool-row ${can ? '' : 'off'}`}>
                <input type="checkbox" disabled={!can} checked={can ? picked.has(m.projectId) : m.status === 'have'} onChange={() => toggle(m.projectId)} />
                {m.iconUrl ? <img className="tool-icon" src={m.iconUrl} alt="" /> : <span className="tool-icon"><IconPuzzle size={16} /></span>}
                <span className="tool-text">
                  <strong>
                    {m.title}
                    {m.status === 'have' && <span className="tag">уже стоит</span>}
                  </strong>
                  <span className="muted small">{m.note ?? m.about}</span>
                </span>
              </label>
            )
          })}
          <label className={`tool-row ${memoryChange ? '' : 'off'}`}>
            <input type="checkbox" disabled={!memoryChange} checked={memoryChange ? memory : true} onChange={() => setMemory((v) => !v)} />
            <span className="tool-icon">
              <IconSliders size={16} />
            </span>
            <span className="tool-text">
              <strong>
                Память: {memoryChange ? `${formatMemory(plan.memory.currentMb)} → ${formatMemory(plan.memory.suggestedMb)}` : formatMemory(plan.memory.currentMb)}
                {!memoryChange && <span className="tag">в самый раз</span>}
              </strong>
              <span className="muted small">
                Модов в сборке: {plan.modCount}, в компьютере {formatMemory(Math.round(plan.memory.totalMb / 1024) * 1024)}. Больше половины не даём — иначе тормозит
                всё остальное.
              </span>
            </span>
          </label>
          {plan.canUndo && <div className="muted small">Ускорение здесь уже включали. «Вернуть как было» уберёт поставленные моды и вернёт память.</div>}
        </div>
      )}
    </Modal>
  )
}

const GROUP_ICON: Record<RepairProblem['group'], typeof IconWrench> = {
  files: IconFolder,
  java: IconCoffee,
  mods: IconPuzzle,
  config: IconSliders,
}

/**
 * «Починить сборку» (ROADMAP 35): проверка файлов игры, Java, модов и настроек.
 * Игрок отмечает, что исправить; моды и настройки не удаляются, а уезжают в резервную папку.
 */
export function RepairModal({ inst, onClose }: { inst: Instance; onClose: () => void }) {
  const toast = useStore((s) => s.toast)
  const [report, setReport] = useState<RepairReport | null>(null)
  const [result, setResult] = useState<RepairResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  async function check() {
    setReport(null)
    setResult(null)
    setError(null)
    try {
      const r = await api.repairCheck(inst.id)
      setReport(r)
      setPicked(new Set(r.problems.filter((p) => p.recommended).map((p) => p.id)))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  useEffect(() => {
    void check()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [inst.id])

  async function fix() {
    setBusy(true)
    try {
      const res = await api.repairApply(inst.id, [...picked])
      setResult(res)
      setReport(res.after)
      setPicked(new Set(res.after.problems.filter((p) => p.recommended).map((p) => p.id)))
      if (res.failed.length) toast('error', 'Не всё получилось исправить — подробности в окне')
      else toast('success', 'Сборка починена')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function toggle(id: string) {
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const problems = report?.problems ?? []

  return (
    <Modal
      title="Починить сборку"
      subtitle={`Проверяем ${inst.name}: файлы игры, Java, моды и настройки`}
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="btn ghost" disabled={busy || !report} onClick={() => void check()}>
            <IconRefresh size={15} /> Проверить ещё раз
          </button>
          <span className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            Закрыть
          </button>
          {problems.length > 0 && (
            <button className="btn primary" disabled={busy || picked.size === 0} onClick={() => void fix()}>
              <IconWrench size={15} /> {busy ? 'Чиним…' : `Исправить отмеченное (${picked.size})`}
            </button>
          )}
        </>
      }
    >
      {result && (
        <div className="tool-result">
          {result.done.map((d) => (
            <div key={d} className="ok">
              <IconCheck size={14} /> {d}
            </div>
          ))}
          {result.failed.map((d) => (
            <div key={d} className="bad">
              <IconAlert size={14} /> {d}
            </div>
          ))}
          {result.backupDir && (
            <button className="btn ghost sm" onClick={() => void api.openFile(result.backupDir!)}>
              <IconFolder size={14} /> Открыть папку с убранными файлами
            </button>
          )}
        </div>
      )}
      {error ? (
        <div className="tool-empty">
          <IconAlert size={22} />
          <p>{error}</p>
          <button className="btn ghost sm" onClick={() => void check()}>
            Попробовать снова
          </button>
        </div>
      ) : !report ? (
        <div className="tool-empty muted">Проверяем сборку — это может занять до минуты…</div>
      ) : problems.length === 0 ? (
        <div className="tool-empty">
          <span className="tool-ok">
            <IconCheck size={22} />
          </span>
          <p>
            <strong>Всё в порядке</strong>
          </p>
          <p className="muted small">{report.checked.join(' · ')}</p>
          <p className="muted small">Если игра всё равно вылетает — отправьте отчёт о вылете, мы посмотрим.</p>
        </div>
      ) : (
        <div className="tool-list">
          <div className="muted small">Нашли: {problems.length}. Отметьте, что исправить. Моды и настройки не удаляются — уезжают в резервную папку.</div>
          {problems.map((p) => {
            const Icon = GROUP_ICON[p.group] ?? IconWrench
            return (
              <label key={p.id} className="tool-row">
                <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                <span className={`tool-icon ${p.recommended ? 'warn' : ''}`}>
                  <Icon size={16} />
                </span>
                <span className="tool-text">
                  <strong>{p.title}</strong>
                  {p.detail && <span className="muted small">{p.detail}</span>}
                  <span className="tool-fix small">→ {p.fix}</span>
                </span>
              </label>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
