import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { loaderName, plural, timeAgo } from '../lib/format'
import type { LibraryView } from '../lib/types'
import { IconDownload, IconTrash } from './Icons'
import { installPack } from './SharePack'

/** «Мои сборки на любом компьютере» (ROADMAP 17): списки модов в аккаунте, миры и файлы не хранятся */
export function MyPacks() {
  const toast = useStore((s) => s.toast)
  const accounts = useStore((s) => s.accounts)
  const has = accounts.some((a) => a.kind === 'hytpotchi' || (a.kind === 'microsoft' && a.hytpotchi))
  const active = accounts.find((a) => a.active)?.id
  const [view, setView] = useState<LibraryView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setView(await api.libraryList())
      setError('')
    } catch (e) {
      setView(null)
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    if (has) void load()
  }, [has, active, load])

  if (!has) return null

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      toast('error', (e as Error).message)
    }
    await load()
    setBusy(false)
  }
  const toggle = (on: boolean) =>
    run(async () => {
      await api.librarySet(on)
      if (on) await api.librarySync()
    })
  const away = view?.packs.filter((p) => !p.local) ?? []

  async function restore(list: typeof away) {
    setBusy(true)
    // По одной: качать несколько сборок сразу тяжело для слабого интернета
    for (const p of list) if (!(await installPack(p.name, (job) => api.libraryRestore(p.id, job)))) break
    await load()
    setBusy(false)
  }

  return (
    <section className="panel my-packs">
      <div className="pack-row">
        <div>
          <h3>Мои сборки на любом компьютере</h3>
          <span className="muted small">
            Аккаунт помнит версию игры, загрузчик и список модов. Миры, настройки и ваши собственные файлы не сохраняются.
          </span>
        </div>
        <label className="switch">
          <input type="checkbox" checked={!!view?.enabled} disabled={!view || busy} onChange={(e) => void toggle(e.target.checked)} aria-label="Сохранять список моих сборок в аккаунте" />
          <span />
        </label>
      </div>
      {error && <p className="muted small">{error} <button className="link" onClick={() => void load()}>Повторить</button></p>}
      {busy && <p className="muted small"><span className="spinner xs" /> Подождите…</p>}
      {view && view.packs.length > 0 && (
        <>
          {away.length > 1 && (
            <button className="btn primary sm" disabled={busy} onClick={() => void restore(away)}>
              <IconDownload size={14} /> Восстановить мои сборки ({away.length})
            </button>
          )}
          {view.packs.map((p) => (
            <div key={p.id} className="pack-row">
              <div>
                <strong>{p.name}</strong>
                <span className="muted small">
                  {loaderName(p.loader)} {p.mc} · {p.files} {plural(p.files, 'файл', 'файла', 'файлов')}
                  {p.missing > 0 && `, ещё ${p.missing} восстановить нельзя`} · {timeAgo(new Date(p.at).toISOString())}
                </span>
              </div>
              {p.local ? (
                <span className="tag">На этом компьютере</span>
              ) : (
                <button className="btn ghost sm" disabled={busy} onClick={() => void restore([p])}><IconDownload size={14} /> Восстановить</button>
              )}
              {confirm === p.id ? (
                <>
                  <button className="btn danger sm" disabled={busy} onClick={() => { setConfirm(null); void run(() => api.libraryRemove(p.id)) }}>Убрать</button>
                  <button className="btn ghost sm" onClick={() => setConfirm(null)}>Нет</button>
                </>
              ) : (
                <button className="icon-btn danger" disabled={busy} onClick={() => setConfirm(p.id)} aria-label={`Убрать «${p.name}» из аккаунта`} title="Убрать из аккаунта (сборка на компьютере останется)"><IconTrash size={15} /></button>
              )}
            </div>
          ))}
        </>
      )}
      {view?.enabled && view.packs.length === 0 && !busy && <p className="muted small">Здесь появятся ваши сборки.</p>}
    </section>
  )
}
