import { createPortal } from 'react-dom'
import { avatarSize, decodeAvatar, encodeAvatar } from '../lib/avatarImage'
import { profileNick, refreshPhoto, updatePhoto } from './PublicAvatar'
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
    {open && createPortal(<PhotoDialog account={account} close={() => setOpen(false)} />,document.querySelector('.app')??document.body)}
  </>
}

function PhotoDialog({ account, close }: { account: Account; close: () => void }) {
  const nick = isTauri && profileNick(account)
  const [photo, save] = useLocalArt('avatar', account.id)
  const [image, setImage] = useState<ImageBitmap | null>(null)
  const [gif,setGif] = useState('')
  const [animate,setAnimate] = useState(false)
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
      const animated = (selected.type==='image/gif'||/\.gif$/i.test(selected.name)) && selected.size<=524288 && Math.max(bitmap.width,bitmap.height)<=1024
      const original = animated ? await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader()
        reader.onload=()=>resolve('data:image/gif;base64,'+String(reader.result).split(',')[1])
        reader.onerror=reject
        reader.readAsDataURL(selected)
      }) : ''
      setGif(original)
      setAnimate(!!original)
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
        if (animate && gif) value=gif
        else if (image && canvas.current) value = encodeAvatar(canvas.current)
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
    subtitle={nick ? 'Видимость меняется в разделе «Мой профиль». По умолчанию фото видят все.' : 'Видна только в лаунчере на этом компьютере. Скин в игре не изменится.'}
    footer={<>
      {(photo || nick) && <button disabled={busy} className="btn ghost" onClick={() => apply(true)}>Сбросить</button>}
      <button className="btn ghost" disabled={busy} onClick={close}>Отмена</button>
      <button className="btn primary" disabled={(!image && !(nick && photo)) || busy} onClick={() => apply()}>{busy ? 'Загрузка…' : nick ? 'Опубликовать' : 'Сохранить'}</button>
    </>}>
    <div className="photo-editor">
      {image ? <canvas hidden={animate} width={avatarSize} height={avatarSize} ref={canvas} /> : <Avatar account={account} size={160} />}
      {animate && <img className="avatar" style={{objectFit:'cover'}} alt="Анимация" src={gif}/>}
      {gif && <label><input type="checkbox" checked={animate} onChange={e=>setAnimate(e.target.checked)}/> Сохранить GIF целиком с анимацией</label>}
      <input hidden ref={file} type="file" accept="image/*,.heic,.heif,.avif,.tif,.tiff,.ico,.jfif,.svg,.apng,.bmp" onChange={event => {
        const selected = event.target.files?.[0]
        event.target.value = ''
        if (selected) void load(selected)
      }} />
      <div className="row wrap">
        <button className="btn ghost" disabled={busy} onClick={() => file.current?.click()}><Camera size={16}/> Выбрать фото</button>
        {nick && !image && !photo && <button className="btn ghost" disabled={busy} onClick={()=>refreshPhoto(nick)}>Обновить фото</button>}
      </div>
      <small className="muted">Фото до 30 МБ. Для анимации выберите GIF до 512 КБ и 1024 × 1024. Из больших GIF сохранится один кадр.</small>
      {error && <p role="alert">{error}</p>}
      {image && !animate && <>
        <label>Масштаб<input type="range" min="1" max="3" step=".01" value={zoom} onChange={e => setZoom(+e.target.value)} /></label>
        <label>По горизонтали<input type="range" value={x} onChange={e => setX(+e.target.value)} /></label>
        <label>По вертикали<input type="range" value={y} onChange={e => setY(+e.target.value)} /></label>
      </>}
    </div>
  </Modal>
}
