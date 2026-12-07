import { useEffect, useRef, useState } from 'react'
import { AmbientLight, Box3, DirectionalLight, Group, PerspectiveCamera, Scene, WebGLRenderer, type Object3D } from 'three'
import { PlayerObject } from 'skinview3d'
import { attachToSkin } from '../lib/cosmetics3d'
import { motionReduced } from '../lib/appearance'
import type { CosmeticDef } from '../lib/types'

/**
 * Вращающиеся миниатюры предметов в каталоге косметики.
 *
 * WebGL-контекстов браузер даёт мало (около 16), а карточек — десятки. Поэтому рисует один общий
 * невидимый WebGLRenderer: по очереди каждую видимую карточку, и копирует картинку в её обычный
 * 2D-canvas. Предмет надевается на невидимую модель skinview3d тем же кодом, что и на персонажа,
 * и камера подстраивается под его размер.
 */

/** Оборотов в секунду */
const SPIN = 0.12
/** Кадров в секунду для миниатюр — плавно и не грузит видеокарту */
const FPS = 30
const FOV = 30

interface Thumb {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  scene: Scene
  camera: PerspectiveCamera
  spin: Group
  player: PlayerObject
  visible: boolean
  /** Сколько деталей было, когда подбирали камеру; изменилось (модель догрузилась) — подбираем заново */
  framedParts: number
  detach: () => void
}

let renderer: WebGLRenderer | null | undefined
/** Размер общего холста: менять его дорого, поэтому только когда карточки другого размера */
let size = [0, 0]
const thumbs = new Set<Thumb>()
let raf = 0
let last = 0

function sharedRenderer(): WebGLRenderer | null {
  if (renderer === undefined) {
    try {
      renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true })
      renderer.setClearColor(0x000000, 0)
    } catch {
      renderer = null
    }
  }
  return renderer
}

/** Детали предмета: всё под точками опоры, помеченными в attachToSkin */
function cosmeticRoots(player: Object3D): Object3D[] {
  const roots: Object3D[] = []
  player.traverse((o) => {
    if (o.userData.cosmetic) roots.push(o)
  })
  return roots
}

function countParts(roots: Object3D[]): number {
  let n = 0
  for (const r of roots) r.traverse((o) => void ((o as { isMesh?: boolean }).isMesh && n++))
  return n
}

/** Поставить предмет в центр вращения и отодвинуть камеру так, чтобы он целиком влез */
function frame(t: Thumb, roots: Object3D[], parts: number) {
  t.spin.rotation.y = 0
  t.player.position.set(0, 0, 0)
  t.spin.updateMatrixWorld(true)
  const box = new Box3()
  for (const r of roots) box.expandByObject(r)
  if (box.isEmpty()) return
  const center = box.getCenter(box.min.clone())
  const radius = Math.max(box.getSize(box.max.clone()).length() / 2, 1)
  t.player.position.set(-center.x, -center.y, -center.z)
  const dist = (radius / Math.sin(((FOV / 2) * Math.PI) / 180)) * 1.02
  t.camera.position.set(0, dist * 0.28, dist)
  t.camera.lookAt(0, 0, 0)
  t.camera.near = dist / 20
  t.camera.far = dist * 4
  t.camera.updateProjectionMatrix()
  t.framedParts = parts
}

function draw(now: number) {
  const r = sharedRenderer()
  if (!r) return
  const angle = motionReduced() ? -0.6 : ((now / 1000) * SPIN * Math.PI * 2) % (Math.PI * 2)
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  for (const t of thumbs) {
    if (!t.visible) continue
    const roots = cosmeticRoots(t.player)
    const parts = countParts(roots)
    if (parts === 0) continue
    if (parts !== t.framedParts) frame(t, roots, parts)
    const w = Math.round(t.canvas.clientWidth * dpr)
    const h = Math.round(t.canvas.clientHeight * dpr)
    if (!w || !h) continue
    if (t.canvas.width !== w || t.canvas.height !== h) {
      t.canvas.width = w
      t.canvas.height = h
    }
    t.camera.aspect = w / h
    t.camera.updateProjectionMatrix()
    t.spin.rotation.y = angle
    if (size[0] !== w || size[1] !== h) {
      r.setSize(w, h, false)
      size = [w, h]
    }
    r.render(t.scene, t.camera)
    t.ctx.clearRect(0, 0, w, h)
    t.ctx.drawImage(r.domElement, 0, 0, w, h)
  }
}

function loop(now: number) {
  raf = requestAnimationFrame(loop)
  if (document.hidden || now - last < 1000 / FPS) return
  last = now
  draw(now)
}

function addThumb(canvas: HTMLCanvasElement, item: CosmeticDef, onAssetError: () => void): Thumb | null {
  const ctx = canvas.getContext('2d')
  if (!ctx || !sharedRenderer()) return null
  const scene = new Scene()
  scene.add(new AmbientLight(0xffffff, 2.4))
  const sun = new DirectionalLight(0xffffff, 1.6)
  sun.position.set(0.6, 1, 1)
  scene.add(sun)
  const player = new PlayerObject()
  // Сама модель не видна — только надетый на неё предмет
  for (const part of [player.skin.head, player.skin.body, player.skin.leftArm, player.skin.rightArm, player.skin.leftLeg, player.skin.rightLeg]) {
    part.innerLayer.visible = false
    part.outerLayer.visible = false
  }
  player.cape.visible = false
  player.elytra.visible = false
  player.ears.visible = false
  const spin = new Group()
  spin.add(player)
  scene.add(spin)
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 1000)
  const t: Thumb = {
    canvas,
    ctx,
    scene,
    camera,
    spin,
    player,
    visible: false,
    framedParts: -1,
    detach: attachToSkin(player.skin, [item], undefined, onAssetError),
  }
  thumbs.add(t)
  if (!raf) raf = requestAnimationFrame(loop)
  return t
}

function removeThumb(t: Thumb) {
  t.detach()
  thumbs.delete(t)
  if (thumbs.size === 0) {
    cancelAnimationFrame(raf)
    raf = 0
  }
}

/** Миниатюра предмета: крутится, пока карточка на экране. Нет WebGL — остаются цветные полоски */
export function CosmeticThumb({ item, colors }: { item: CosmeticDef; colors: string[] }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [live, setLive] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    setFailed(false)
    const t = addThumb(canvas, item, () => setFailed(true))
    if (!t) {
      setLive(false)
      return
    }
    const io = new IntersectionObserver(([e]) => (t.visible = e.isIntersecting))
    io.observe(canvas)
    return () => {
      io.disconnect()
      removeThumb(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- предмет определяется id
  }, [item.id])

  return (
    <span className="shop-thumb" aria-hidden style={{ ['--thumb-tint' as string]: colors[0] }}>
      {failed ? (
        <span className="shop-swatch">
          {(colors.length ? colors : ['#788397', '#4b5565']).map((col) => (
            <i key={col} style={{ background: col }} />
          ))}
        </span>
      ) : live ? (
        <canvas ref={ref} />
      ) : (
        <span className="shop-swatch">
          {colors.map((col) => (
            <i key={col} style={{ background: col }} />
          ))}
        </span>
      )}
    </span>
  )
}
