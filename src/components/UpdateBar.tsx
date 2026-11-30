import { useStore } from '../store'

/** Плашка сверху: вышла новая версия лаунчера — скачать и перезапустить одним нажатием */
export function UpdateBar() {
  const update = useStore((s) => s.update)
  const install = useStore((s) => s.installUpdate)
  const dismiss = useStore((s) => s.dismissUpdate)
  if (!update) return null
  return (
    <div className="update-bar" role="status">
      {update.installing ? (
        <>
          <span className="spinner xs" />
          <span>Скачиваем Hytpotchi {update.version} — лаунчер перезапустится сам</span>
        </>
      ) : (
        <>
          <strong>Вышла новая версия Hytpotchi {update.version}</strong>
          <span className="muted">Обновите лаунчер — в ней исправления и улучшения для лучшей работы.</span>
          <span className="spacer" />
          <button className="btn primary sm" onClick={() => void install()}>
            Обновить сейчас
          </button>
          <button className="btn ghost sm" onClick={dismiss}>
            Позже
          </button>
        </>
      )}
    </div>
  )
}
