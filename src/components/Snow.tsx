import { useEffect, useRef } from 'react'
import { motionReduced } from '../lib/appearance'

interface Flake {
  x: number
  y: number
  r: number
  speed: number
  drift: number
  phase: number
}

/**
 * Снег за панелями лаунчера (праздничное оформление). Анимации выключены — снега нет;
 * «меньше анимаций» — реже и медленнее. Пока идёт игра или окно свёрнуто — стоит на месте.
 */
export function Snow({ paused }: { paused: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const level = document.documentElement.dataset.motion
    if (level === 'off') return
    const calm = motionReduced()
    let flakes: Flake[] = []
    let w = 0
    let h = 0

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      w = el.clientWidth
      h = el.clientHeight
      el.width = Math.round(w * dpr)
      el.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      // Плотность — от площади окна
      const n = Math.round(((w * h) / 9000) * (calm ? 0.4 : 1))
      flakes = Array.from({ length: Math.min(260, n) }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 0.8 + Math.random() * 2.2,
        speed: (calm ? 8 : 14) + Math.random() * 26,
        drift: 6 + Math.random() * 14,
        phase: Math.random() * Math.PI * 2,
      }))
    }
    resize()
    window.addEventListener('resize', resize)

    let raf = 0
    let last = performance.now()
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      ctx.clearRect(0, 0, w, h)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.8)'
      for (const f of flakes) {
        f.y += f.speed * dt
        f.phase += dt
        const x = f.x + Math.sin(f.phase) * f.drift
        if (f.y > h + 4) {
          f.y = -4
          f.x = Math.random() * w
        }
        ctx.globalAlpha = 0.35 + f.r / 5
        ctx.beginPath()
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2)
        ctx.fill()
      }
      if (!paused && !document.hidden) raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    // Вернулись в окно — продолжаем
    const wake = () => {
      if (paused || document.hidden) return
      cancelAnimationFrame(raf)
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }
    document.addEventListener('visibilitychange', wake)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [paused])

  return <canvas ref={canvas} className="snow" aria-hidden="true" />
}
