/**
 * Сжатие скриншота перед загрузкой в профиль (ROADMAP 28): JPEG через canvas.
 * Картинка до 1280 px по ширине и до ~340 КБ, превью — 320 px и до ~9 КБ (один кусок на сервере).
 */

const FULL = { width: 1280, maxBytes: 340_000 }
const THUMB = { width: 320, maxBytes: 9_000 }
const QUALITIES = [0.82, 0.72, 0.62, 0.52, 0.42, 0.32]

function base64ToBlob(b64: string, type: string) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type })
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось сжать картинку'))), 'image/jpeg', quality),
  )
}

async function encode(bitmap: ImageBitmap, target: { width: number; maxBytes: number }) {
  let scale = Math.min(1, target.width / bitmap.width)
  // Если даже худшее качество не влезает — уменьшаем картинку
  for (let attempt = 0; attempt < 4; attempt++) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(16, Math.round(bitmap.width * scale))
    canvas.height = Math.max(16, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Не удалось сжать картинку')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    for (const q of QUALITIES) {
      const blob = await toBlob(canvas, q)
      if (blob.size <= target.maxBytes) return { data: await blobToBase64(blob), w: canvas.width, h: canvas.height }
    }
    scale *= 0.75
  }
  throw new Error('Картинка слишком большая даже после сжатия')
}

/** PNG (base64) → сжатая картинка и превью (base64 JPEG) */
export async function compressShot(pngBase64: string) {
  const bitmap = await createImageBitmap(base64ToBlob(pngBase64, 'image/png'))
  try {
    const full = await encode(bitmap, FULL)
    const thumb = await encode(bitmap, THUMB)
    return { image: full.data, thumb: thumb.data, w: full.w, h: full.h }
  } finally {
    bitmap.close()
  }
}
