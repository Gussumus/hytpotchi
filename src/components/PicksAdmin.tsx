import { useEffect, useState, type FormEvent } from 'react'
import { useStore } from '../store'
import { api, type PackPick } from '../lib/ipc'
import { ConfirmButton, Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { IconAlert, IconPackage, IconPlus, IconStar } from './Icons'

const MAX = 6

/** Ссылка на модпак или его короткое имя → то, что понимает Modrinth */
function packRef(input: string): string | null {
  const text = input.trim()
  const link = /modrinth\.com\/(?:modpack|project)\/([\w-]+)/i.exec(text)
  if (link) return link[1]
  return /^[\w-]{3,64}$/.test(text) ? text : null
}

/** «Админ» → «Рекомендуем» (ROADMAP 12): до 6 модпаков на «Главной» */
export function PicksAdmin({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [picks, setPicks] = useState<PackPick[] | null>(null)
  /** Id, которых на Modrinth сейчас нет; null — проверить не удалось */
  const [missing, setMissing] = useState<Set<string> | null>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState('')

  async function load() {
    setLoading(true)
    try {
      const { picks } = await api.adminCall<{ picks: PackPick[] }>(accountId, 'picks')
      setPicks(picks)
      setError(null)
      const found = picks.length ? await api.modpackInfos(picks.map((p) => p.projectId)).catch(() => null) : []
      const ids = found && new Set(found.map((f) => f.projectId))
      setMissing(ids ? new Set(picks.filter((p) => !ids.has(p.projectId)).map((p) => p.projectId)) : null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  async function save(next: PackPick[], done: string) {
    setBusy(true)
    try {
      setPicks((await api.adminCall<{ picks: PackPick[] }>(accountId, 'picks/save', { picks: next })).picks)
      toast('success', done)
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!picks) return
    const ref = packRef(link)
    if (!ref) return toast('error', 'Вставьте ссылку вида modrinth.com/modpack/…')
    setBusy(true)
    try {
      const [info] = await api.modpackInfos([ref])
      if (!info) return toast('error', 'На Modrinth нет такого модпака')
      if (picks.some((p) => p.projectId === info.projectId)) return toast('error', 'Эта сборка уже в подборке')
      if (await save([...picks, info], `«${info.title}» добавлена`)) setLink('')
    } catch (err) {
      toast('error', (err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function move(i: number, by: -1 | 1) {
    if (!picks) return
    const next = [...picks]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    void save(next, 'Порядок изменён')
  }

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconStar size={18} />}
        title="Рекомендуем"
        hint={`До ${MAX} модпаков Modrinth на «Главной». Игрок ставит последнюю версию в один клик. Изменения видны в течение пяти минут, без выпуска лаунчера.`}
      >
        <RefreshButton busy={loading} onClick={() => void load()} />
      </PanelHead>
      {!picks ? (
        error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />
      ) : (
        <>
          {picks.length < MAX ? (
            <form className="row pick-add" onSubmit={(e) => void add(e)}>
              <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://modrinth.com/modpack/…" />
              <button className="btn primary sm" type="submit" disabled={busy || !link.trim()}>
                <IconPlus size={14} /> Добавить
              </button>
            </form>
          ) : (
            <p className="muted small">В подборке уже {MAX} сборок — уберите одну, чтобы добавить другую.</p>
          )}
          {missing === null && <p className="muted small">Modrinth не ответил — не проверили, все ли сборки на месте.</p>}
          {picks.length === 0 ? (
            <Empty icon={<IconPackage size={20} />} title="Подборка пуста" text="Пока пусто — раздела на «Главной» у игроков нет." />
          ) : (
            <div className="admin-list">
              {picks.map((p, i) => (
                <div key={p.projectId} className="pick-row">
                  <div className="pick-icon">{p.icon ? <img src={p.icon} alt="" /> : <IconPackage size={20} />}</div>
                  <div className="pick-body">
                    <strong>{p.title}</strong>
                    <span className="muted small pick-desc">{p.description}</span>
                    {missing?.has(p.projectId) && (
                      <span className="small pick-gone">
                        <IconAlert size={12} /> Нет на Modrinth — игрокам не показывается
                      </span>
                    )}
                  </div>
                  <button className="btn ghost sm" disabled={busy || i === 0} title="Выше" aria-label="Выше" onClick={() => move(i, -1)}>
                    ↑
                  </button>
                  <button className="btn ghost sm" disabled={busy || i === picks.length - 1} title="Ниже" aria-label="Ниже" onClick={() => move(i, 1)}>
                    ↓
                  </button>
                  <ConfirmButton
                    question={`Убрать «${p.title}» из подборки?`}
                    yes="Убрать"
                    disabled={busy}
                    onConfirm={() => void save(picks.filter((x) => x.projectId !== p.projectId), 'Убрано из подборки')}
                  >
                    Убрать
                  </ConfirmButton>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
