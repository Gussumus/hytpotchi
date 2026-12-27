import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { formatMemory } from '../lib/format'
import type { Instance, RepairProblem, RepairReport, RepairResult, SpeedupMode, SpeedupPlan } from '../lib/types'
import { Modal } from './Modal'
import { IconAlert, IconCheck, IconCoffee, IconFolder, IconPuzzle, IconRefresh, IconSliders, IconWrench, IconZap } from './Icons'
import '../styles-tools.css'

/** Режимы ускорения — сверху окна */
const MODES: { id: SpeedupMode; icon: string; title: string; text: string }[] = [
  { id: 'super', icon: '🚀', title: 'Супер', text: 'Максимум FPS: все моды и графика на минимум' },
  { id: 'medium', icon: '⚡', title: 'Среднее', text: 'Все моды и разумная графика — для большинства' },
  { id: 'pretty', icon: '✨', title: 'Красиво', text: 'Графику не трогаем, только незаметные моды' },
]
const MODE_KEY = 'hyt.speedupMode'

/**
 * «Ускорить игру» (ROADMAP 31): какие моды оптимизации поставим и сколько памяти дадим.
 * Режим сверху выбирает набор модов и настройки графики; всё можно поправить галочками,
 * «Вернуть как было» убирает ровно то, что поставили, и возвращает прежние настройки.
 */
export function SpeedupModal({ inst, onClose }: { inst: Instance; onClose: () => void }) {
  const toast = useStore((s) => s.toast)
  const refreshInstances = useStore((s) => s.refreshInstances)
  const [plan, setPlan] = useState<SpeedupPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [memory, setMemory] = useState(true)
  const [busy, setBusy] = useState<'apply' | 'undo' | null>(null)
  const [mode, setModeState] = useState<SpeedupMode>(() => {
    const saved = localStorage.getItem(MODE_KEY)
    return saved === 'super' || saved === 'pretty' ? saved : 'medium'
  })
  const [graphics, setGraphics] = useState(true)

  /** Сменить режим: галочки модов — заново под режим */
  function setMode(m: SpeedupMode, p = plan) {
    setModeState(m)
    localStorage.setItem(MODE_KEY, m)
    setGraphics(true)
    if (p) setPicked(new Set(p.mods.filter((x) => x.status === 'add' && x.modes.includes(m)).map((x) => x.projectId)))
  }

  async function load() {
    setPlan(null)
    setError(null)
    try {
      const p = await api.speedupPlan(inst.id)
      setPlan(p)
      setMode(mode, p)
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
  const settings = plan?.settings[mode] ?? []
  const nothing = picked.size === 0 && !(memory && memoryChange) && !(graphics && settings.length > 0)
  const mods = plan?.mods.filter((m) => m.modes.includes(mode)) ?? []

  async function apply() {
    if (!plan) return
    setBusy('apply')
    try {
      const ids = [...picked].filter((id) => mods.some((m) => m.projectId === id))
      const res = await api.speedupApply(inst.id, ids, memory && memoryChange ? plan.memory.suggestedMb : null, mode, graphics && settings.length > 0)
      await refreshInstances()
      if (res.failed.length) toast('error', `Не всё поставилось: ${res.failed.join('; ')}`)
      const parts = [
        res.installed.length ? res.installed.join(', ') : '',
        res.settingsChanged ? `настроек графики — ${res.settingsChanged}` : '',
        `память — ${formatMemory(res.memoryMb)}`,
      ].filter(Boolean)
      toast('success', `Готово: ${parts.join('. ')}`)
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
      toast('success', n ? `Вернули как было: убрано файлов — ${n}, настройки игры — прежние` : 'Вернули как было')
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
          <div className="speedup-modes" role="radiogroup" aria-label="Режим ускорения">
            {MODES.map((m) => (
              <button key={m.id} role="radio" aria-checked={mode === m.id} className={`speedup-mode ${mode === m.id ? 'on' : ''}`} onClick={() => setMode(m.id)}>
                <span className="speedup-mode-icon" aria-hidden>
                  {m.icon}
                </span>
                <strong>{m.title}</strong>
                <span className="muted small">{m.text}</span>
              </button>
            ))}
          </div>
          {plan.unsupported && <div className="tool-note">{plan.unsupported}</div>}
          {mods.map((m) => {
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
          {mode !== 'pretty' && (
            <label className={`tool-row ${settings.length ? '' : 'off'}`}>
              <input type="checkbox" disabled={!settings.length} checked={settings.length ? graphics : !plan.noOptions} onChange={() => setGraphics((v) => !v)} />
              <span className="tool-icon">
                <IconZap size={16} />
              </span>
              <span className="tool-text">
                <strong>
                  Настройки графики
                  {!settings.length && !plan.noOptions && <span className="tag">уже настроено</span>}
                </strong>
                {plan.noOptions ? (
                  <span className="muted small">В эту сборку ещё не играли — запустите её один раз, и здесь можно будет настроить графику.</span>
                ) : settings.length ? (
                  <span className="speedup-settings small">
                    {settings.map((s) => (
                      <span key={s.key}>
                        {s.label}: <span className="muted">{s.from}</span> → {s.to}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="muted small">Графика уже не выше, чем нужно для этого режима.</span>
                )}
              </span>
            </label>
          )}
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
          {plan.canUndo && <div className="muted small">Ускорение здесь уже включали. «Вернуть как было» уберёт поставленные моды, вернёт память и прежние настройки игры.</div>}
        </div>
      )}
    </Modal>
  )
}

import { HealerIcon, HealerStatus, levels, severity } from './HealerStatus'

const groups = {files:'Файлы игры', java:'Java', mods:'Моды', config:'Настройки'}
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
  const [checkpoint, setCheckpoint] = useState<[boolean,boolean]|null>(null)
  const historyKey = 'hyt.repairs.' + inst.id
  type RecordEntry = {date:string; done:string[]; failed:string[]}
  const [history, record] = useState<RecordEntry[]>(() => {
    try {
      const entries = JSON.parse(localStorage.getItem(historyKey) || '[]')
      return Array.isArray(entries) ? entries.filter(e => typeof e?.date === 'string' && Array.isArray(e.done) && Array.isArray(e.failed)) : []
    } catch { return [] }
  })
  const [group, setGroup] = useState<RepairProblem['group'] | null>(null)
  const [before, setBefore] = useState<RepairReport | null>(null)
  const [report, setReport] = useState<RepairReport | null>(null)
  const [result, setResult] = useState<RepairResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  async function check() {
    setGroup(null)
    setBefore(null)
    setReport(null)
    setResult(null)
    setError(null)
    try {
      setCheckpoint(await api.repairCheckpoint(inst.id))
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
      const res = await api.repairApply(inst.id, selected)
      setCheckpoint(await api.repairCheckpoint(inst.id))
      const next = [{date:new Date().toLocaleString('ru-RU'),done:res.done,failed:res.failed}, ...history].slice(0,10)
      record(next)
      try { localStorage.setItem(historyKey,JSON.stringify(next)) } catch { /* История доступна до закрытия окна. */ }
      setGroup(null)
      setBefore(report)
      setResult(res)
      setReport(res.after)
      setPicked(new Set(res.after.problems.filter((p) => p.recommended).map((p) => p.id)))
      if (res.failed.length) toast('error', 'Не всё получилось исправить — подробности в окне')
      else if (res.after.problems.length) toast('info', 'Остались проблемы · ' + res.after.problems.length)
      else toast('success', 'Повторная проверка не нашла проблем')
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
  const visible = problems.filter(p=>!group || group===p.group)
  const selected = visible.filter(p=>picked.has(p.id)).map(p=>p.id)
  function selectVisible(recommend:boolean) {
    setPicked(old=>{
      const next=new Set(old)
      for(const p of visible){
        if(recommend && p.recommended) next.add(p.id)
        else next.delete(p.id)
      }
      return next
    })
  }
  const partial = report?.checked.some(s=>s.includes('не проверены'))


  return (
    <Modal
      title="Хиллер · Починка сборки"
      subtitle={`${inst.name}  ·  Minecraft ${inst.gameVersion}  ·  ${inst.loader || 'Vanilla'}`}
      onClose={busy?()=>{}:onClose}
      width={780}
      footer={
        <>
          <button className="btn ghost" disabled={busy || (!report && !error)} onClick={() => void check()}>
            <IconRefresh size={15} /> Проверить ещё раз
          </button>
          <span className="spacer" />
          <button className="btn ghost" disabled={busy} onClick={onClose}>
            Закрыть
          </button>
          {!!result?.done.length && !result.failed.length && !problems.length && <button className="btn primary" disabled={busy || inst.running} onClick={()=>{
            onClose()
            void useStore.getState().launch(inst.id)
          }}>Запустить игру</button>}
          {problems.length > 0 && (
            <button className="btn primary" disabled={busy || inst.running || selected.length === 0} onClick={() => void fix()}>
              <HealerIcon size={18} /> {busy ? 'Чиним…' : `Исправить отмеченное (${selected.length})`}
            </button>
          )}
        </>
      }
    >
      <div className="healer">
        <HealerStatus report={report} before={before} busy={busy} error={!!error} running={!!inst.running}/>
        {report&&<>
          <div className="heal-groups">{(Object.keys(groups) as RepairProblem['group'][]).map(key=>{
            const Icon = GROUP_ICON[key]
            const count = problems.filter(p=>p.group===key).length
            return <button key={key} aria-pressed={group===key} disabled={!count||busy} onClick={()=>setGroup(group===key?null:key)}>
              <Icon size={18}/>{groups[key]}{count>0&&<b>{count}</b>}
            </button>
          })}</div>
          {partial&&<div className="tool-note">Не удалось сверить версии с Modrinth. Повторите проверку при наличии связи.</div>}
          {report.crash&&<details className="heal-crash" open={!problems.length}>
            <summary>Недавний журнал · {report.crash.title}</summary>
            <p>{report.crash.hint}</p><small>Запись за последние 7 дней. Причина уже могла быть устранена.</small>
          </details>}
          <details className="restore-list"><summary>Что проверено · {report.checked.length}</summary>{report.checked.map(s=><p key={s}>{s}</p>)}</details>
        </>}
      </div>
      {checkpoint && <details className="restore-list">
        <summary>Откат ремонта</summary>
        <p>Одна точка возврата. Будут заменены {[
          checkpoint[0] && 'папка модов и список установленного контента',
          checkpoint[1] && 'папка config и options.txt'
        ].filter(Boolean).join(', ')}. Текущие файлы станут новой точкой возврата. Миры, Java и файлы игры останутся без изменений.</p>
        <button className="btn ghost sm" disabled={busy || (!report && !error) || inst.running} onClick={async()=>{
          if (!window.confirm('Восстановить указанные файлы, включая изменения после ремонта?')) return
          setBusy(true)
          try {
            await api.repairUndo(inst.id)
            toast('success','Файлы восстановлены')
            await check()
          } catch(e) { toast('error', String(e)) } finally { setBusy(false) }
        }}>Восстановить предыдущие файлы</button>
      </details>}
      {history.length > 0 && <details className="restore-list">
        <summary>История ремонта · {history.length}</summary>
        {history.map((entry,i)=><div key={i}><strong>{entry.date}</strong>
          {entry.done.map((d,j)=><p key={j}>✓ {d}</p>)}
          {entry.failed.map((d,j)=><p key={j}>Не удалось · {d}</p>)}
        </div>)}
      </details>}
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
        <div className="tool-empty muted"><span className="spinner"/> Проверяем файлы, моды и настройки…</div>
      ) : problems.length === 0 ? (
        <div className="tool-empty">
          <span className="tool-ok">
            <IconCheck size={22} />
          </span>
          <p>
            <strong>{partial?'В проверенной части проблем не найдено':'Проверка завершена'}</strong>
          </p>
          <p className="muted small">{report.checked.join(' · ')}</p>
          <p className="muted small">Если игра всё равно вылетает — отправьте отчёт о вылете, мы посмотрим.</p>
        </div>
      ) : (
        <div className="tool-list heal-list">
          <div className="heal-select">
            <button disabled={busy} className="btn ghost sm" onClick={()=>selectVisible(true)}>Рекомендованные</button>
            <button disabled={busy} className="btn ghost sm" onClick={()=>selectVisible(false)}>Снять выбор</button>
            {group&&<button disabled={busy} className="btn ghost sm" onClick={()=>setGroup(null)}>Все категории</button>}
            <span>{group?'Только в категории':'Выбрано всего'} · {selected.length}</span>
          </div>
          <small className="muted">Перед изменением модов и настроек создадим точку отката. Она заменит предыдущую.</small>
          {visible.map((p) => {
            const Icon = GROUP_ICON[p.group] ?? IconWrench
            return (
              <label key={p.id} className="tool-row" data-severity={severity(p)} data-picked={picked.has(p.id)}>
                <input type="checkbox" disabled={busy} checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                <span className={`tool-icon ${p.recommended ? 'warn' : ''}`}>
                  <Icon size={16} />
                </span>
                <span className="tool-text">
                  <small><b>{levels[severity(p)]}</b> · {groups[p.group]} · {p.recommended?'Рекомендуется':'На ваш выбор'}</small>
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
