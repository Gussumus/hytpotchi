import { avatarSize, decodeAvatar, encodeAvatar } from '../lib/avatarImage'
import { profileNick, updatePhoto } from './PublicAvatar'
import { api, isTauri } from '../lib/ipc'
import { useEffect, useRef, useState } from 'react'
import { Camera } from 'lucide-react'
import type { Account } from '../lib/types'
import { useLocalArt } from '../lib/localArt'
import { Avatar } from './Avatar'
import { Modal } from './Modal'

export function AvatarEditor({ account }: { account: Account }) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="avatar-edit" title="Изменить аватарку" aria-label={`Изменить аватарку ${account.username}`} onClick={() => setOpen(true)}>
      <Avatar account={account} size={48} /><Camera size={19} />
    </button>
    {open && <PhotoDialog account={account} close={() => setOpen(false)} />}
  </>
}

function PhotoDialog({ account, close }: { account: Account; close: () => void }) {
  const nick = isTauri && profileNick(account)
  const [photo, save] = useLocalArt('avatar', account.id)
  const [image, setImage] = useState<ImageBitmap | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [x, setX] = useState(50)
  const [y, setY] = useState(50)
  const canvas = useRef<HTMLCanvasElement>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => () => image?.close(), [image])
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx || !image) return
    const side = Math.min(image.width, image.height) / zoom
    ctx.clearRect(0, 0, avatarSize, avatarSize)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, (image.width - side) * x / 100, (image.height - side) * y / 100, side, side, 0, 0, avatarSize, avatarSize)
  }, [image, zoom, x, y])

  async function load(selected: File) {
    if (!selected.size || selected.size > 30 * 1024 * 1024) {
      setError('Выберите изображение до 30 МБ.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const bitmap = await decodeAvatar(selected)
      setZoom(1)
      setX(50)
      setY(50)
      setImage(bitmap)
    } catch { setError('Картинку не удалось открыть. Попробуйте другой файл.') }
    finally { setBusy(false) }
  }
  async function apply(reset = false) {
    setBusy(true)
    setError('')
    try {
      let value: string | null = null
      if (!reset) {
        if (image && canvas.current) value = encodeAvatar(canvas.current)
        else if (photo) {
          const old = new Image()
          old.src = photo
          await old.decode()
          value = encodeAvatar(old)
        } else return
      }
      if (nick) {
        await api.referral(account.id,'plus/avatar',{photo:value?.split(',')[1] ?? null})
        updatePhoto(nick,value)
      }
      save(nick ? null : value)
      close()
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось сохранить аватарку. Попробуйте ещё раз.') }
    finally { setBusy(false) }
  }
  return <Modal title={`Аватарка · ${account.username}`} width={440} onClose={()=>{if(!busy)close()}}
    subtitle={nick ? 'Фото будет видно всем в лаунчере и на сайте. Скин в игре не изменится.' : 'Видна только в лаунчере на этом компьютере. Скин в игре не изменится.'}
    footer={<>
      {(photo || nick) && <button disabled={busy} className="btn ghost" onClick={() => apply(true)}>Сбросить</button>}
      <button className="btn ghost" disabled={busy} onClick={close}>Отмена</button>
      <button className="btn primary" disabled={(!image && !(nick && photo)) || busy} onClick={() => apply()}>{busy ? 'Загрузка…' : nick ? 'Опубликовать' : 'Сохранить'}</button>
    </>}>
    <div className="photo-editor">
      {image ? <canvas width={avatarSize} height={avatarSize} ref={canvas} /> : <Avatar account={account} size={160} />}
      <input hidden ref={file} type="file" accept="image/*,.heic,.heif,.avif,.tif,.tiff,.ico,.jfif,.svg,.apng,.bmp" onChange={event => {
        const selected = event.target.files?.[0]
        event.target.value = ''
        if (selected) void load(selected)
      }} />
      <button className="btn ghost" disabled={busy} onClick={() => file.current?.click()}><Camera size={16}/> Выбрать фото</button>
      <small className="muted">До 30 МБ · JPG, PNG, GIF, WebP, HEIC, AVIF, TIFF, SVG и другие. Аватарка 1024 × 1024, без анимации.</small>
      {error && <p role="alert">{error}</p>}
      {image && <>
        <label>Масштаб<input type="range" min="1" max="3" step=".01" value={zoom} onChange={e => setZoom(+e.target.value)} /></label>
        <label>По горизонтали<input type="range" value={x} onChange={e => setX(+e.target.value)} /></label>
        <label>По вертикали<input type="range" value={y} onChange={e => setY(+e.target.value)} /></label>
      </>}
    </div>
  </Modal>
}
