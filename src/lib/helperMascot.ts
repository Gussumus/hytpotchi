import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

const urls = import.meta.glob<string>('../assets/helper/*.glb', { eager: true, query: '?url', import: 'default' })
const url = urls['../assets/helper/helper.glb']
type Mode = 'idle' | 'think' | 'happy' | 'wave' | 'sleep' | 'butterfly'
const once = new Set<Mode>(['happy', 'wave', 'butterfly'])
const fade = 0.25
let cached: ReturnType<typeof load> | undefined
let greeted = false

async function load() {
  const loader = new GLTFLoader()
  // Tauri allows embedded PNGs through img-src. ImageBitmapLoader uses fetch
  // instead, which is blocked by connect-src for the GLB's temporary blob URLs.
  loader.register(parser => ({
    name: 'HytpotchiHelperTextures',
    beforeRoot() {
      parser.textureLoader = new THREE.TextureLoader(loader.manager)
      return null
    },
  }))
  const {scene, animations} = await loader.loadAsync(url)
  const clips = new Map(animations.map(c => [c.name.toLowerCase(), c]))
  const head = scene.getObjectByName('Head')
  const body = head?.parent ?? scene
  const meshList: THREE.Mesh[] = []
  scene.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    meshList.push(o)
    // Both Boot and Sole end at local Y = -0.106 in the GLB. Keep the
    // upper edge fixed and recess the bottom halfway into the 0.024 sole.
    if (o.name === 'Boot' || o.name === 'Boot001') {
      o.scale.y *= .102 / .114
      o.position.y += .006
    }
    const m = o.material
    // GLTFLoader can silently substitute white materials on decode failure.
    if (/^Material_[234]$/.test(m.name) && (!m.map || !m.emissiveMap)) {
      throw new Error('Missing helper head texture')
    }
    if (m.name === 'Material_2') {
      m.transparent = true
      m.depthWrite = false
      m.side = THREE.DoubleSide
      o.renderOrder = 2
    }
    if (m.name === 'Glint') o.renderOrder = 3
  })
  // Sample the supplied actions only once. Zero-scale props must not change the seated height.
  const mixer = new THREE.AnimationMixer(scene)
  const bounds = new THREE.Box3()
  const rest = new THREE.Box3()
  const part = new THREE.Box3()
  function measure(base: boolean) {
    scene.updateMatrixWorld(true)
    for (const mesh of meshList) {
      if (!mesh.visible || Math.abs(mesh.matrixWorld.determinant()) < 1e-12) continue
      part.setFromObject(mesh, true)
      bounds.union(part)
      if (base && (body === scene || body.getObjectById(mesh.id))) rest.union(part)
    }
  }
  const idle = clips.get('idle')
  if (idle) mixer.clipAction(idle).play()
  mixer.update(0)
  measure(true)
  mixer.stopAllAction()
  for (const clip of clips.values()) {
    const action = mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    const steps = Math.max(1, Math.ceil(clip.duration * 15))
    for (let i=0; i<=steps; i++) {
      mixer.setTime(i * clip.duration / steps)
      measure(false)
    }
    action.stop()
  }
  mixer.uncacheRoot(scene)
  const height = rest.max.y - rest.min.y
  if (!(height > 0) || !Number.isFinite(height)) throw Error('Empty model')
  const radius = Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x)) + height * .055
  bounds.expandByScalar(height * .045)
  // Look clips key only the head. Extract relative rotations for composition over the moving idle pose.
  function look(name: string) {
    const track = clips.get('look_' + name)?.tracks.find(t=>t.name==='Head.quaternion')
    const delta = new THREE.Quaternion()
    if (track) {
      delta.fromArray(track.values, track.values.length-4)
      // The visible inset of this GLB moves opposite the exported head rotation.
      // Reverse only the gaze offset, keeping the authored idle and gestures intact.
      delta.multiply(new THREE.Quaternion().fromArray(track.values).invert()).normalize().invert()
    }
    return delta
  }
  return {scene, clips, bounds, height, radius, base:rest.min.y, looks:[look('left'),look('right'),look('up'),look('down')]}
}

export function getHelper() {
  if (!url) return
  return cached ??= load()
}

type Model = Awaited<ReturnType<typeof load>>
export function createHelper(model: Model, canvas: HTMLCanvasElement, hit: SVGPathElement, context:WebGLRenderingContext) {
  const {bounds,height,radius,clips,looks} = model
  const root = model.scene.clone(true)
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-radius,radius,bounds.max.y,bounds.min.y,.01,20)
  camera.position.z = 5
  const key = new THREE.DirectionalLight(0xfff8ec,1.35)
  key.position.set(3,5,4)
  scene.add(root,key,new THREE.HemisphereLight(0xf4fbff,0xbfdfed,1.6))
  const head = root.getObjectByName('Head')
  const mixer = new THREE.AnimationMixer(root)
  const actions = new Map<string,THREE.AnimationAction>()
  for (const [name,clip] of clips) actions.set(name,mixer.clipAction(clip))
  let active: THREE.AnimationAction | undefined
  let mode: Mode = 'idle'
  let finished = false
  let fading: THREE.AnimationAction | undefined
  let remaining = 0
  function done(event: {action:THREE.AnimationAction}) {
    if (event.action===active) finished=true
  }
  mixer.addEventListener('finished',done)
  function change(to: Mode, immediate=false) {
    if (!actions.has(to)) to='idle'
    const next = actions.get(to)
    if (!immediate && active===next) return
    if (immediate) mixer.stopAllAction()
    fading?.stop()
    fading=undefined
    const old = immediate ? undefined : active
    active=next
    mode=to
    finished=false
    if (next) {
      next.reset().setEffectiveWeight(1).setLoop(once.has(to)?THREE.LoopOnce:THREE.LoopRepeat,once.has(to)?1:Infinity)
      next.clampWhenFinished=once.has(to)
      next.play()
    }
    if (old) {
      old.stopFading().setEffectiveWeight(1)
      if (next) old.crossFadeTo(next,fade,false)
      else old.fadeOut(fade)
      fading=old
      remaining=fade
    }
    canvas.dataset.animation=mode
  }

  // A single SVG hit path follows the visible meshes. The canvas itself never receives clicks.
  const meshes: THREE.Mesh[]=[]
  root.traverse(o=>{if(o instanceof THREE.Mesh) meshes.push(o)})
  const box = new THREE.Box3()
  const point = new THREE.Vector3()
  const pose = head?.quaternion.clone()
  const origin = head?.position.clone()
  const identity = new THREE.Quaternion()
  const delta = new THREE.Quaternion()
  let gazeX=0, gazeY=0
  let headX=0, headY=0
  const width=radius*2, depth=bounds.max.y-bounds.min.y
  const renderer = new THREE.WebGLRenderer({canvas,context,alpha:true,antialias:true,powerPreference:'low-power'})
  renderer.outputColorSpace=THREE.SRGBColorSpace
  renderer.setClearColor(0,0)
  let scale=1
  function resize(px:number) {
    scale=px/height
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,2))
    renderer.setSize(Math.ceil(width*scale),Math.ceil(depth*scale),false)
    return {width:width*scale,height:depth*scale,seat:(bounds.max.y-model.base)*scale-px*.065}
  }
  function draw(dt:number, x:number, y:number) {
    if(head && pose) head.quaternion.copy(pose)
    if(head && origin) head.position.copy(origin)
    mixer.update(dt)
    if(fading && (remaining-=dt)<=0){ fading.stop();fading=undefined }
    const ease=dt===0?1:1-Math.exp(-dt*9)
    gazeX+=((mode==='idle'?x:0)-gazeX)*ease
    gazeY+=((mode==='idle'?y:0)-gazeY)*ease
    if(head && pose && origin){
      pose.copy(head.quaternion)
      origin.copy(head.position)
      // A small lean makes the direction legible even at sidebar scale.
      head.position.x += gazeX * height * .045
      head.position.y -= gazeY * height * .022
      head.quaternion.premultiply(delta.copy(identity).slerp(looks[gazeX<0?0:1],Math.abs(gazeX)))
      head.quaternion.premultiply(delta.copy(identity).slerp(looks[gazeY<0?2:3],Math.abs(gazeY)))
      head.getWorldPosition(point)
      headX=point.x*scale
      headY=(bounds.max.y-point.y)*scale
    }
    renderer.render(scene,camera)
    let path=''
    for (const mesh of meshes) {
      if(!mesh.visible || Math.abs(mesh.matrixWorld.determinant())<1e-12) continue
      box.setFromObject(mesh,true)
      const left=Math.round((box.min.x+radius)*scale), right=Math.round((box.max.x+radius)*scale)
      const top=Math.round((bounds.max.y-box.max.y)*scale), bottom=Math.round((bounds.max.y-box.min.y)*scale)
      if(right>left && bottom>top) path+='M'+left+' '+top+'H'+right+'V'+bottom+'H'+left+'Z'
    }
    if(hit.getAttribute('d')!==path)hit.setAttribute('d',path)
  }
  let greeting=0
  let lastActivity=0, nextFlight=0, lastLook=-Infinity
  let aimX=0, aimY=0
  let thinking=false, chat=false
  const schedule=(now:number)=>{nextFlight=now+30000+Math.random()*30000}
  return {
    resize,
    start(now:number,reduced:boolean) {
      lastActivity=now
      schedule(now)
      lastLook=-Infinity
      change(reduced?'idle':thinking?'think':greeted?'idle':'wave',true)
      greeted=true
      greeting=now+6500
      draw(0,0,0)
    },
    input(now:number) {
      lastActivity=now
      if (mode==='sleep'||mode==='butterfly') { change('idle'); schedule(now) }
    },
    point(now:number,x:number,y:number) {
      lastLook=now
      aimX=THREE.MathUtils.clamp((x-headX)/130,-1,1)
      aimY=THREE.MathUtils.clamp((y-headY)/105,-1,1)
    },
    leave(){lastLook=-Infinity},
    greet(now:number) {
      if(!thinking && mode!=='happy' && now>=greeting){
        change('wave')
        greeting=now+6500
      }
    },
    state(pending:boolean,open:boolean,success:boolean,reduced:boolean) {
      thinking=pending
      chat=open
      if(reduced)return
      if(pending) change('think')
      else if(success) change('happy')
      else if(mode==='think'||(chat&&mode==='butterfly')) change('idle')
    },
    frame(now:number,dt:number) {
      if(finished) change('idle')
      if(!thinking && mode!=='happy' && mode!=='wave'){
        if(now-lastActivity>=120000)change('sleep')
        else if(!chat && mode==='idle' && now>=nextFlight){change('butterfly');schedule(now)}
      }
      const looking=now-lastLook<2500
      draw(dt,looking?aimX:0,looking?aimY:0)
    },
    dispose(){
      mixer.removeEventListener('finished',done)
      mixer.stopAllAction()
      mixer.uncacheRoot(root)
      // clone(true) shares the GLB's immutable geometry, materials and textures with the session cache.
      scene.clear()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
