import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { convertFileSrc } from '@tauri-apps/api/core'
import { Images } from 'lucide-react'
import { api, type GalleryShot } from '../lib/ipc'
import { useStore } from '../store'
import { Modal } from './Modal'

export function Gallery({ onClose }: { onClose: () => void }) {
  const [shots, setShots] = useState<GalleryShot[]>()
  const [filter, setFilter] = useState('')
  const [selected, select] = useState<GalleryShot>()
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  const toast = useStore(s => s.toast)
  useEffect(() => { api.gallery().then(setShots).catch(e => fail(String(e))) }, [])
  async function perform(action: () => Promise<void>) {
    fail('')
    lock(true)
    try { await action() } catch (e) { fail(String(e)) } finally { lock(false) }
  }
  async function background(shot: GalleryShot) {
    const bg = await api.galleryBackground(shot)
    const store = useStore.getState()
    await store.loadBackgrounds()
    store.setAppearance({ background: 'custom:' + bg.id })
    toast('success', 'Общий фон изменён')
  }
  async function remove(shot: GalleryShot) {
    if (!window.confirm('Переместить «' + shot.name + '» в корзину?')) return
    await api.galleryDelete(shot)
    setShots(prev => prev?.filter(s => s.path !== shot.path))
    select(undefined)
    setFilter('')
  }
  const sources = new Map(shots?.map(s => [s.instanceId, s.instanceName]))
  return createPortal(<Modal width={880} title={selected?.name ?? 'Галерея'} subtitle={selected?.instanceName ?? 'Скриншоты из ваших сборок'} onClose={onClose}>
    {error && <p role="alert">{error}</p>}
    {!shots && !error && <p>Ищем снимки…</p>}
    {shots?.length === 0 && <div className="empty-state"><Images/><strong>Пока нет скриншотов</strong><p>Нажмите F2 в Minecraft, чтобы сохранить первый снимок.</p></div>}
    {selected ? <>
      <img className="gallery-full" alt={selected.name} src={convertFileSrc(selected.path)}/>
      <div className="row" style={{flexWrap:'wrap'}}>
        <button className="btn ghost sm" disabled={busy} onClick={() => select(undefined)}>Все снимки</button>
        <button className="btn ghost sm" disabled={busy} onClick={() => perform(() => api.galleryReveal(selected))}>Показать в папке</button>
        <button className="btn primary sm" disabled={busy} onClick={() => perform(() => background(selected))}>Сделать фоном</button>
        <button className="btn ghost sm" disabled={busy} onClick={() => perform(() => remove(selected))}>В корзину</button>
      </div>
    </> : shots && shots.length > 0 && <>
      <select aria-label="Сборка" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">Все сборки · {shots.length}</option>
        {[...sources].map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <div className="gallery-grid">{shots.filter(s => !filter || s.instanceId === filter).map(s =>
        <button key={s.path} onClick={() => select(s)} title={s.name}>
          <img loading="lazy" src={convertFileSrc(s.path)} alt={s.name}/>
          <strong>{s.instanceName}</strong>
          <small>{new Date(s.takenAt).toLocaleString('ru-RU')} · {(s.size / 1048576).toFixed(1)} МБ</small>
        </button>)}</div>
    </>}
  </Modal>,document.body)
}
