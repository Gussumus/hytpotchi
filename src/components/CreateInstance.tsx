import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { ACCENTS, guessJava, loaderName } from '../lib/format'
import { Modal } from './Modal'
import { MemoryField } from './MemorySlider'
import { IconCoffee } from './Icons'
import { Cover } from './Cover'
import { LoaderPicker, VersionSelect, type LoaderChoice } from './GamePicker'
import { LoaderVersionPicker } from './LoaderVersionPicker'

export function CreateInstance() {
  const setModal = useStore((s) => s.setModal)
  const system = useStore((s) => s.system)
  const refresh = useStore((s) => s.refreshInstances)
  const select = useStore((s) => s.select)
  const toast = useStore((s) => s.toast)

  const [name, setName] = useState('')
  const [version, setVersion] = useState<string | null>(null)
  const [loader, setLoader] = useState<LoaderChoice>('fabric')
  /** "" — рекомендуемая */
  const [loaderVersion, setLoaderVersion] = useState('')
  const [loaderOk, setLoaderOk] = useState(true)
  const [memory, setMemory] = useState(system?.recommendedMemoryMb ?? 4096)
  const [auto, setAuto] = useState(true)
  const [accent, setAccent] = useState(() => ACCENTS[Math.floor(Math.random() * ACCENTS.length)])
  const [busy, setBusy] = useState(false)
  const [seed] = useState(() => Math.random().toString(36).slice(2))

  // Другая версия игры или загрузчик — версия загрузчика снова «рекомендуемая»
  useEffect(() => {
    setLoaderVersion('')
    setLoaderOk(true)
  }, [loader, version])

  const java = version ? guessJava(version) : null
  const finalName = name.trim() || (version ? `${loader === 'vanilla' ? 'Minecraft' : loaderName(loader)} ${version}` : '')

  async function submit() {
    if (!version) return
    setBusy(true)
    try {
      const inst = await api.instanceCreate({
        name: finalName,
        gameVersion: version,
        loader: loader === 'vanilla' ? null : loader,
        loaderVersion: loader === 'vanilla' || !loaderVersion ? null : loaderVersion,
        memoryMb: memory,
        memoryAuto: auto,
        accent,
      })
      await refresh()
      select(inst.id)
      setModal(null)
      toast('success', `Сборка «${inst.name}» создана — жмите «Играть»`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Новая сборка"
      subtitle="Игра, загрузчик и Java скачаются автоматически при первом запуске"
      onClose={() => setModal(null)}
      width={760}
      footer={
        <>
          <div className="foot-note">
            <IconCoffee size={16} />
            {java ? `Java ${java} скачается автоматически` : 'Нужная Java подберётся автоматически'}
            {(loader === 'forge' || loader === 'neoforge') && ' · первая установка займёт пару минут'}
          </div>
          <button className="btn ghost" onClick={() => setModal(null)}>
            Отмена
          </button>
          <button className="btn primary" disabled={!version || busy || (loader !== 'vanilla' && !loaderOk)} onClick={submit}>
            {busy ? 'Создаём…' : 'Создать сборку'}
          </button>
        </>
      }
    >
      <div className="create-grid">
        <div className="create-left">
          <div className="create-preview" style={{ ['--accent' as string]: accent }}>
            <Cover seed={seed} accent={accent} />
            <div className="create-preview-text">
              <strong>{finalName || 'Новая сборка'}</strong>
              <span>
                {loader === 'vanilla' ? 'Vanilla' : loaderName(loader)}
                {loader !== 'vanilla' && loaderVersion ? ` ${loaderVersion}` : ''} · {version ?? '—'}
              </span>
            </div>
          </div>

          <label className="field">
            <span>Название</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={finalName || 'Моя сборка'} maxLength={48} />
          </label>

          <LoaderPicker value={loader} onChange={setLoader} />

          {loader !== 'vanilla' && version && (
            <LoaderVersionPicker
              loader={loader}
              gameVersion={version}
              value={loaderVersion}
              onChange={setLoaderVersion}
              onAvailable={setLoaderOk}
            />
          )}

          <div className="field">
            <span>Цвет</span>
            <div className="swatches">
              {ACCENTS.map((c) => (
                <button
                  key={c}
                  className={`swatch ${accent === c ? 'on' : ''}`}
                  style={{ background: c }}
                  onClick={() => setAccent(c)}
                  aria-label={`Цвет ${c}`}
                />
              ))}
            </div>
          </div>

          <div className="field">
            <span>Оперативная память</span>
            <MemoryField value={memory} onChange={setMemory} auto={auto} onAuto={setAuto} />
          </div>
        </div>

        <VersionSelect value={version} onChange={setVersion} />
      </div>
    </Modal>
  )
}
