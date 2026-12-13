import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api, type PackPick } from '../lib/ipc'
import { ACCENTS } from '../lib/format'
import { IconDownload, IconPackage } from './Icons'

/**
 * «Главная» → «Рекомендуем» (ROADMAP 12): модпаки, которые выбрали владелец и админы. Ставится всегда
 * последняя версия. Пропавшие с Modrinth не показываем; если Modrinth не отвечает — показываем все.
 */
export function Picks() {
  const [picks, setPicks] = useState<PackPick[]>([])
  const [installing, setInstalling] = useState<string | null>(null)
  const busy = useStore((s) => s.pack !== null)
  const toast = useStore((s) => s.toast)
  const setPack = useStore((s) => s.setPack)
  const system = useStore((s) => s.system)
  const refresh = useStore((s) => s.refreshInstances)
  const openInstance = useStore((s) => s.openInstance)

  useEffect(() => {
    let alive = true
    void (async () => {
      const { picks } = await api.picks()
      if (!picks.length) return
      const found = await api.modpackInfos(picks.map((p) => p.projectId)).catch(() => null)
      const ids = found && new Set(found.map((f) => f.projectId))
      if (alive) setPicks(ids ? picks.filter((p) => ids.has(p.projectId)) : picks)
    })().catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  async function install(p: PackPick) {
    setInstalling(p.projectId)
    try {
      setPack({ label: `Готовим «${p.title}»`, done: 0, total: 1 })
      const accent = ACCENTS[Math.floor(Math.random() * ACCENTS.length)]
      const created = await api.modpackInstall(p.projectId, accent, system?.recommendedMemoryMb ?? 6144)
      await refresh()
      toast('success', `Модпак «${created.name}» установлен — можно играть`)
      openInstance(created.id, 'mods')
    } catch (e) {
      toast('error', `${p.title}: ${(e as Error).message}`)
    } finally {
      setPack(null)
      setInstalling(null)
    }
  }

  if (!picks.length) return null
  return (
    <>
      <div className="section-head">
        <h2>Рекомендуем</h2>
        <span className="muted">{picks.length}</span>
      </div>
      <div className="picks-grid">
        {picks.map((p) => (
          <div key={p.projectId} className="card pick-card">
            <div className="pick-icon">{p.icon ? <img src={p.icon} alt="" /> : <IconPackage size={24} />}</div>
            <div className="pick-body">
              <strong>{p.title}</strong>
              <p className="muted small pick-desc">{p.description}</p>
              <button className="btn primary sm" disabled={busy || installing !== null} onClick={() => void install(p)}>
                <IconDownload size={14} /> {installing === p.projectId ? 'Устанавливаем…' : 'Установить'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
