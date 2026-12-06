import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import type { ProfileShot } from '../lib/types'
import { Empty } from './AdminUi'
import { IconImage } from './Icons'
import { ConfirmDelete } from './ConfirmDelete'
import { ShotImage } from './ProfileShots'

/** Собрать картинку из кусков (каждый ответ сервера меньше 16 КБ — см. shots.ts) */
async function loadPicture(accountId: string, userId: string, shot: ProfileShot, kind: 't' | 'f') {
  let bin = ''
  const parts = kind === 't' ? shot.thumbParts : shot.parts
  for (let n = 0; n < parts; n++) {
    const r = await api.adminCall<{ data: string }>(accountId, 'shots/get', { userId, id: shot.id, kind, n })
    bin += atob(r.data)
  }
  // Сервер хранит JPEG; демо-режим присылает SVG
  const mime = bin.startsWith('<svg') ? 'image/svg+xml' : 'image/jpeg'
  return `data:${mime};base64,${btoa(bin)}`
}

/**
 * Скриншоты в профиле игрока (ROADMAP 28). Жалобы друзей приходят в «Поддержку» с id скриншота;
 * убирать может только админ (readOnly — роль «Поддержка», только смотрит).
 */
export function ShotsAdmin({ accountId, nick, readOnly }: { accountId: string; nick: string; readOnly: boolean }) {
  const toast = useStore((s) => s.toast)
  const [data, setData] = useState<{ userId: string; shots: ProfileShot[] } | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    api.adminCall<{ userId: string; shots: ProfileShot[] }>(accountId, 'shots', { nick }).then(setData, () => setData({ userId: '', shots: [] }))
  }, [accountId, nick])

  const remove = async (id: string) => {
    if (!data) return
    try {
      const r = await api.adminCall<{ shots: ProfileShot[] }>(accountId, 'shots/delete', { userId: data.userId, id })
      setData({ ...data, shots: r.shots })
      setOpen(null)
      toast('success', 'Скриншот убран, игроку пришло уведомление')
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  return (
    <div>
      <div className="admin-subhead">Скриншоты в профиле{data ? ` · ${data.shots.length}` : ''}</div>
      {!data ? (
        <div className="shot-ph" style={{ height: 60, borderRadius: 10 }} />
      ) : data.shots.length === 0 ? (
        <Empty icon={<IconImage size={20} />} title="Скриншотов нет" />
      ) : (
        <div className="pshot-grid">
          {data.shots.map((s) => (
            <div key={s.id} className={`admin-shot ${open === s.id ? 'open' : ''}`}>
              <button className="shot" onClick={() => setOpen(open === s.id ? null : s.id)} title={`Скриншот ${s.id}`}>
                <ShotImage
                  alt={`${s.id}-${open === s.id ? 'f' : 't'}`}
                  load={() => loadPicture(accountId, data.userId, s, open === s.id ? 'f' : 't')}
                />
              </button>
              <div className="admin-shot-bar">
                <span className="admin-mono small">{s.id}</span>
                {!readOnly && <ConfirmDelete label="Убрать скриншот" question="Убрать?" onConfirm={() => remove(s.id)} size={13} />}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
