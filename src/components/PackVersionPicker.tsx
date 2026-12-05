import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { formatDate, loaderName } from '../lib/format'
import { compareVersions } from '../lib/whatsnew'
import type { PackVersion, SearchHit } from '../lib/types'
import { Modal } from './Modal'
import { IconPackage } from './Icons'

const TYPE_LABEL: Record<string, string> = { release: 'Релиз', beta: 'Бета', alpha: 'Альфа' }
const LOADERS = ['fabric', 'forge', 'neoforge', 'quilt']

/** Только релизы игры (1.20.1, 26.1), без снимков вроде 24w10a */
const isRelease = (v: string) => /^\d+(\.\d+)+$/.test(v)

/**
 * Перед установкой модпака: версия игры (если модпак есть под несколько — 1.20.1, 1.21.1…)
 * и версия самого модпака под неё. По умолчанию — самая новая версия игры и самый новый релиз модпака.
 */
export function PackVersionPicker({
  hit,
  preferGame,
  onClose,
  onPick,
}: {
  hit: SearchHit
  /** Версия игры из фильтра поиска — выбрать её сразу */
  preferGame?: string
  onClose: () => void
  onPick: (versionId: string) => void
}) {
  const toast = useStore((s) => s.toast)
  const [versions, setVersions] = useState<PackVersion[] | null>(null)
  const [game, setGame] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)

  useEffect(() => {
    api
      .modpackVersions(hit.project_id)
      .then(setVersions)
      .catch((e) => {
        toast('error', (e as Error).message)
        setVersions([])
      })
  }, [hit.project_id, toast])

  // Версии игры, под которые есть модпак: новые первыми
  const games = useMemo(() => {
    const all = new Set((versions ?? []).flatMap((v) => v.gameVersions).filter(isRelease))
    return [...all].sort((a, b) => compareVersions(b, a))
  }, [versions])

  // Выбрать версию игры по умолчанию, когда список пришёл
  useEffect(() => {
    if (!games.length || game) return
    setGame(preferGame && games.includes(preferGame) ? preferGame : games[0])
  }, [games, game, preferGame])

  const forGame = useMemo(() => (versions ?? []).filter((v) => game && v.gameVersions.includes(game)), [versions, game])

  // Версия модпака по умолчанию: самый новый релиз (или самая новая, если релизов нет)
  useEffect(() => {
    if (!forGame.length) return setPicked(null)
    setPicked((forGame.find((v) => v.versionType === 'release') ?? forGame[0]).id)
  }, [forGame])

  const chosen = forGame.find((v) => v.id === picked)

  return (
    <Modal
      title={`Модпак «${hit.title}»`}
      subtitle="Выберите версию игры и версию модпака"
      onClose={onClose}
      width={560}
      footer={
        <>
          <span className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            Отмена
          </button>
          <button className="btn primary" disabled={!chosen} onClick={() => chosen && onPick(chosen.id)}>
            <IconPackage size={15} /> Создать сборку
          </button>
        </>
      }
    >
      {!versions ? (
        <div className="version-loading">
          <span className="spinner" /> Загружаем версии…
        </div>
      ) : versions.length === 0 ? (
        <p className="muted pad">У модпака нет версий для установки</p>
      ) : (
        <>
          <div className="field">
            <span>Версия Minecraft</span>
            <div className="pack-games">
              {games.map((g) => (
                <button key={g} className={`chip ${g === game ? 'on' : ''}`} aria-pressed={g === game} onClick={() => setGame(g)}>
                  {g}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span>Версия модпака</span>
            <div className="version-choices">
              {forGame.map((v) => {
                const loaders = v.loaders.filter((l) => LOADERS.includes(l))
                return (
                  <label key={v.id} className={`version-choice ${v.id === picked ? 'current' : ''}`}>
                    <input type="radio" name="pack-version" checked={v.id === picked} onChange={() => setPicked(v.id)} />
                    <div className="project-text">
                      <div className="project-title">
                        <strong>{v.number || v.name}</strong>
                        <span className={`type-badge ${v.versionType}`}>{TYPE_LABEL[v.versionType] ?? v.versionType}</span>
                        {loaders.map((l) => (
                          <span key={l} className="mini-tag">
                            {loaderName(l)}
                          </span>
                        ))}
                      </div>
                      <span className="muted small">{formatDate(v.date)}</span>
                    </div>
                  </label>
                )
              })}
            </div>
          </div>
        </>
      )}
    </Modal>
  )
}
