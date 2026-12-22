import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api, copyText } from '../lib/ipc'
import { formatDate, loaderName, plural } from '../lib/format'
import type { ShareCode, SharedPack } from '../lib/types'
import { Modal } from './Modal'
import { IconCheck, IconCopy, IconDownload, IconTrash } from './Icons'

const pretty = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`

/** Что внутри: «12 модов, 1 ресурспак» */
function contents(pack: SharedPack) {
  const count = (kind: string) => pack.files.filter((f) => f.kind === kind).length
  const parts = [
    [count('mod'), 'мод', 'мода', 'модов'],
    [count('resourcepack'), 'ресурспак', 'ресурспака', 'ресурспаков'],
    [count('shader'), 'шейдер', 'шейдера', 'шейдеров'],
  ] as [number, string, string, string][]
  return parts.filter(([n]) => n > 0).map(([n, ...forms]) => `${n} ${plural(n, ...forms)}`).join(', ') || 'без модов'
}

export function Missing({ names, text }: { names: string[]; text: string }) {
  if (!names.length) return null
  return (
    <div className="info-box warn">
      <strong>{text}</strong>
      <span>{names.slice(0, 12).join(', ')}{names.length > 12 ? ` и ещё ${names.length - 12}` : ''}</span>
    </div>
  )
}

/** Поставить сборку с окном прогресса; общее для кода и «Моих сборок» */
export async function installPack(name: string, run: (job: string) => Promise<{ instance: { id: string; name: string }; failed: string[] }>) {
  const { setPack, refreshInstances, openInstance, toast } = useStore.getState()
  const job = `share-${Date.now()}`
  setPack({ label: `Готовим «${name}»`, done: 0, total: 1, job })
  try {
    const { instance, failed } = await run(job)
    await refreshInstances()
    openInstance(instance.id)
    if (failed.length) toast('error', `«${instance.name}» готова, но не скачались: ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ` и ещё ${failed.length - 5}` : ''}`)
    else toast('success', `Сборка «${instance.name}» готова — жмите «Играть»`)
    return true
  } catch (e) {
    toast('error', (e as Error).message)
    return false
  } finally {
    setPack(null)
  }
}

export function ShareModal({ id }: { id: string }) {
  const inst = useStore((s) => s.instances.find((i) => i.id === id))
  const setModal = useStore((s) => s.setModal)
  const toast = useStore((s) => s.toast)
  const [pack, setPack] = useState<SharedPack | null>(null)
  const [error, setError] = useState('')
  const [codes, setCodes] = useState<ShareCode[]>([])
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let on = true
    api.sharePrepare(id).then((p) => on && setPack(p), (e) => on && setError((e as Error).message))
    api.shareMine().then((r) => on && setCodes(r.codes), () => {})
    return () => {
      on = false
    }
  }, [id])

  async function copy(value: string) {
    try {
      await copyText(pretty(value))
      toast('success', 'Код скопирован')
    } catch {
      toast('info', `Код: ${pretty(value)}`)
    }
  }
  async function create() {
    if (!pack) return
    setBusy(true)
    try {
      const r = await api.shareCreate(id, pack)
      setCode(r.code)
      void copy(r.code)
      setCodes((await api.shareMine()).codes)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  /** Код этой сборки уже есть: друзья получат изменения по нему, новый слать не нужно */
  const given = codes.find((c) => c.source === id)
  async function push() {
    if (!pack || !given) return
    setBusy(true)
    try {
      await api.sharePush(given.code, pack)
      setCode(given.code)
      setCodes((await api.shareMine()).codes)
      toast('success', 'Код обновлён. Друзья увидят изменения на странице сборки')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function revoke(value: string) {
    try {
      setCodes((await api.shareRevoke(value)).codes)
      if (value === code) setCode('')
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <Modal
      title="Поделиться сборкой"
      subtitle={inst?.name}
      onClose={() => setModal(null)}
      footer={
        code ? (
          <button className="btn primary" onClick={() => setModal(null)}>Готово</button>
        ) : given ? (
          <>
            <button className="btn ghost" disabled={!pack || busy} onClick={create}>Создать новый код</button>
            <button className="btn primary" disabled={!pack || busy} onClick={push}>
              {busy ? 'Обновляем…' : `Обновить код ${pretty(given.code)}`}
            </button>
          </>
        ) : (
          <button className="btn primary" disabled={!pack || busy} onClick={create}>
            {busy ? 'Создаём…' : 'Создать код'}
          </button>
        )
      }
    >
      <div className="share-body">
      {error && <div className="info-box warn"><strong>Не получилось собрать список</strong><span>{error}</span></div>}
      {!pack && !error && <p className="muted"><span className="spinner xs" /> Смотрим, какие моды друг сможет скачать…</p>}
      {pack && (
        <>
          <p>
            Друг получит новую сборку: Minecraft {pack.mc}, {loaderName(pack.loader)}, {contents(pack)}. Миры и ваши настройки не передаются.
          </p>
          {given && !code && <p className="muted">Вы уже давали код этой сборки. Обновите его, и друзья смогут поставить изменения одной кнопкой.</p>}
          <Missing names={pack.missing} text="Эти файлы друг не получит: их нет на Modrinth и CurseForge" />
        </>
      )}
      {code && (
        <div className="share-code">
          <strong>{pretty(code)}</strong>
          <button className="btn ghost sm" onClick={() => copy(code)}><IconCopy size={14} /> Скопировать</button>
          <span className="muted small">Друг вводит его на «Главной», кнопка «По коду»</span>
        </div>
      )}
      {codes.length > 0 && (
        <div className="field">
          <span>Мои коды</span>
          {codes.map((c) => (
            <div key={c.code} className="pack-row">
              <div>
                <strong>{pretty(c.code)}</strong>
                <span className="muted small">{c.name} · {loaderName(c.loader)} {c.mc} · до {formatDate(new Date(c.expires).toISOString())}</span>
              </div>
              <button className="icon-btn" onClick={() => copy(c.code)} aria-label={`Скопировать код ${pretty(c.code)}`} title="Скопировать"><IconCopy size={15} /></button>
              <button className="icon-btn danger" onClick={() => revoke(c.code)} aria-label={`Удалить код ${pretty(c.code)}`} title="Удалить: код перестанет работать"><IconTrash size={15} /></button>
            </div>
          ))}
        </div>
      )}
      </div>
    </Modal>
  )
}

export function CodeModal() {
  const setModal = useStore((s) => s.setModal)
  const [code, setCode] = useState('')
  const [found, setFound] = useState<{ from: string; rev: number; pack: SharedPack } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '')

  async function open() {
    setBusy(true)
    setError('')
    try {
      setFound(await api.shareOpen(clean))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Сборка по коду"
      subtitle="Поставится отдельной сборкой, ваши сборки не изменятся"
      onClose={() => setModal(null)}
      footer={
        found && (
          <>
            <button className="btn ghost" onClick={() => setFound(null)}>Другой код</button>
            <button
              className="btn primary"
              onClick={() => {
                setModal(null)
                void installPack(found.pack.name, (job) => api.shareInstall(clean, found.from, found.rev, found.pack, job))
              }}
            >
              <IconDownload size={15} /> Поставить
            </button>
          </>
        )
      }
    >
      <div className="share-body">
      {found ? (
        <>
          <h3>{found.pack.name}</h3>
          <p className="muted">От игрока {found.from} · Minecraft {found.pack.mc} · {loaderName(found.pack.loader)} · {contents(found.pack)}</p>
          {found.pack.files.length > 0 && (
            <ul className="share-files">
              {found.pack.files.map((f) => <li key={`${f.kind}/${f.name}`}>{f.name}</li>)}
            </ul>
          )}
          <Missing names={found.pack.missing} text="Этих файлов не будет: их нет на Modrinth и CurseForge" />
          <p className="muted small">Моды — это программы. Ставьте сборки только от тех, кому доверяете.</p>
        </>
      ) : (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void open() }}>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Например, ABCDE-23456" aria-label="Код сборки" maxLength={24} autoFocus />
          <button className="btn primary" disabled={busy || clean.length !== 10}>
            {busy ? <span className="spinner xs dark" /> : <><IconCheck size={15} /> Открыть</>}
          </button>
        </form>
      )}
      {error && <p className="warn" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
