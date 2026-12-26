export const avatarSize = 1024
const maxBytes = 512 * 1024

export async function decodeAvatar(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file)
  } catch {
    const header = new Uint8Array(await file.slice(0, 16).arrayBuffer())
    const head = String.fromCharCode(...header)
    if (head.startsWith('II*\0') || head.startsWith('MM\0*')) {
      const tiff = await import('utif')
      const bytes = await file.arrayBuffer()
      const page = tiff.decode(bytes)[0]
      const width = Number(page.t256), height = Number(page.t257)
      if (!(width > 0 && height > 0 && width * height <= 64000000)) throw Error('Размер TIFF')
      tiff.decodeImage(bytes, page)
      const rgba = new Uint8ClampedArray(tiff.toRGBA8(page))
      return createImageBitmap(new ImageData(rgba, width, height))
    }
    if (head.slice(4,8) === 'ftyp' || /\.hei[cf]$/i.test(file.name)) {
      const { heicTo } = await import('heic-to/csp')
      return heicTo({blob:file, type:'bitmap'})
    }
    // Load vector images as isolated images, never insert their markup into the page.
    const svg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)
    const url = URL.createObjectURL(svg ? new Blob([file],{type:'image/svg+xml'}) : file)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      const canvas = document.createElement('canvas')
      const scale = (svg ? 2048 : Math.min(8192, Math.max(img.naturalWidth,img.naturalHeight))) / Math.max(img.naturalWidth,img.naturalHeight)
      canvas.width = Math.max(1,Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1,Math.round(img.naturalHeight * scale))
      canvas.getContext('2d')!.drawImage(img,0,0,canvas.width,canvas.height)
      return await createImageBitmap(canvas)
    } finally { URL.revokeObjectURL(url) }
  }
}

export function encodeAvatar(source: CanvasImageSource) {
  const out = document.createElement('canvas')
  out.width = out.height = avatarSize
  const ctx = out.getContext('2d', {alpha:false})!
  ctx.fillStyle = '#17222b'
  ctx.fillRect(0,0,avatarSize,avatarSize)
  ctx.drawImage(source,0,0,avatarSize,avatarSize)
  for (const quality of [0.94,0.87,0.77,0.64,0.48,0.3,0.12]) {
    const url = out.toDataURL('image/webp',quality)
    if (url.startsWith('data:image/webp;base64,') && atob(url.split(',')[1]).length <= maxBytes) return url
  }
  throw Error('Не удалось сжать аватарку до 512 КБ.')
}
