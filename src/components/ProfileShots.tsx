import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { ProfileShot } from '../lib/types'
import { Modal } from './Modal'
import { ConfirmDelete } from './ConfirmDelete'
import { EmptyState } from './PageHead'
import { IconFlag, IconImage } from './Icons'

/** Картинка скриншота: превью или целиком, лаунчер кэширует её на диске */
export function ShotImage({ load, alt }: { load: () => Promise<string>; alt: string }) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    load().then(
      (s) => alive && setSrc(s),
      () => alive && setFailed(true),
    )
    return () => {
      alive = false
    }
    // load пересоздаётся на каждом рендере: грузим один раз на картинку
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alt])
  if (failed) return <div className="shot-ph failed" title="Не загрузилась" />
  return src ? <img src={src} alt={alt} /> : <div className="shot-ph" />
}

/**
 * Скриншоты в профиле (ROADMAP 28). owner нет — свои (можно убрать), есть — друга (можно пожаловаться).
 * Видны только друзьям и только в лаунчере.
 */
export function ProfileShots({
  owner,
  nick,
  initial,
  onClose,
}: {
  owner?: { id: string }
  nick: string
  /** Сразу открыть этот скриншот (из профиля друга); «← Все скриншоты» вернёт к списку */
  initial?: ProfileShot
  onClose: () => void
}) {
  const toast = useStore((s) => s.toast)
  const myId = useStore((s) => s.friends?.snapshot?.me.id ?? '')
  const [shots, setShots] = useState<ProfileShot[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<ProfileShot | null>(initial ?? null)
  const [reporting, setReporting] = useState(false)
  const [reason, setReason] = useState('')
  const ownerId = owner?.id ?? myId

  useEffect(() => {
    api.profileShots(owner?.id).then(setShots, (e) => setError((e as Error).message))
  }, [owner?.id])

  const remove = async (id: string) => {
    try {
      setShots(await api.profileShotRemove(id))
      setOpen(null)
      toast('success', 'Скриншот убран из профиля')
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  const report = async () => {
    if (!open || !owner) return
    try {
      await api.profileShotReport(owner.id, open.id, reason.trim())
      toast('success', 'Жалоба отправлена модераторам — спасибо')
      setReporting(false)
      setReason('')
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  const title = owner ? `Скриншоты ${nick}` : 'Мои скриншоты'
  const subtitle = owner
    ? 'Видны только друзьям'
    : 'Видны только друзьям в лаунчере. Добавить — «Сборка» → «Скриншоты» → «В профиль» (до 12)'

  return (
    <Modal title={title} subtitle={subtitle} onClose={open ? () => setOpen(null) : onClose} width={open ? 760 : 640}>
      {open ? (
        <div className="pshot-view">
          <ShotImage alt={`${open.id}-f`} load={() => api.profileShotImage(ownerId, open, 'f')} />
          <div className="pshot-view-bar">
            <button className="btn ghost sm" onClick={() => setOpen(null)}>
              ← Все скриншоты
            </button>
            <span className="muted small">{new Date(open.at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}</span>
            {owner ? (
              reporting ? (
                <div className="pshot-report">
                  <input
                    autoFocus
                    maxLength={300}
                    placeholder="Что не так? (необязательно)"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && report()}
                  />
                  <button className="btn danger sm" onClick={report}>
                    Отправить
                  </button>
                  <button className="btn ghost sm" onClick={() => setReporting(false)}>
                    Отмена
                  </button>
                </div>
              ) : (
                <button className="btn ghost sm" onClick={() => setReporting(true)} title="Жалоба уйдёт модераторам">
                  <IconFlag size={13} /> Пожаловаться
                </button>
              )
            ) : (
              <ConfirmDelete label="Убрать из профиля" question="Убрать?" onConfirm={() => remove(open.id)} />
            )}
          </div>
        </div>
      ) : error ? (
        <p className="danger-text">{error}</p>
      ) : shots === null ? (
        <div className="pshot-grid">
          {[0, 1, 2].map((i) => (
            <div key={i} className="shot-ph" />
          ))}
        </div>
      ) : shots.length === 0 ? (
        <EmptyState icon={<IconImage size={26} />} title={owner ? 'Пока пусто' : 'В профиле нет скриншотов'} small>
          {owner ? `${nick} ещё не добавил(а) скриншоты` : 'Откройте сборку → «Скриншоты» и нажмите «В профиль» на любом'}
        </EmptyState>
      ) : (
        <>
          {!owner && <p className="muted small">{shots.length} из 12</p>}
          <div className="pshot-grid">
            {shots.map((s) => (
              <button key={s.id} className="shot" onClick={() => setOpen(s)}>
                <ShotImage alt={`${s.id}-t`} load={() => api.profileShotImage(ownerId, s, 't')} />
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  )
}
