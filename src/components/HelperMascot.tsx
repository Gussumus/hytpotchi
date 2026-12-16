import {useEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {motionReduced} from '../lib/appearance'
import type {createHelper} from '../lib/helperMascot'

type Props = {
  onReady: (value:boolean)=>void
  onOpen: ()=>void
  pending:boolean
  success:number
  open:boolean
}
type Player = ReturnType<typeof createHelper>

export function HelperMascot(props:Props) {
  const [host,setHost]=useState<Element|null>(null)
  useEffect(()=>{setHost(document.querySelector('.app'))},[])
  return host && createPortal(<MascotButton {...props}/>,host)
}

function MascotButton({pending,open,success,onReady,onOpen}:Props) {
  const button = useRef<HTMLButtonElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const hit = useRef<SVGPathElement>(null)
  const player = useRef<Player | undefined>(undefined)
  const previous = useRef({pending,open,success})
  const cursor = useRef({x:0,y:0})
  const [ready,setReady]=useState(false)

  useEffect(()=>{
    const fresh=previous.current.success!==success
    previous.current={pending,open,success}
    player.current?.state(pending,open,fresh,motionReduced())
  },[pending,open,success])

  useEffect(()=>{
    const anchor=document.querySelector<HTMLElement>('.support-fab')
    const panel=document.querySelector<HTMLElement>('.side-panel')
    const el=button.current, surface=canvas.current, path=hit.current
    if(!anchor||!panel||!el||!surface||!path)return
    let disposed=false, visible=true, reduced=motionReduced()
    let raf=0, last=0, center=0, top=0, size=0, ratio=0, seat=0
    const media=window.matchMedia('(prefers-reduced-motion: reduce)')
    const events=new AbortController()
    const {signal}=events
    const obs=new ResizeObserver(layout)
    const io=new IntersectionObserver(entries=>{
      visible=entries[0].isIntersecting
      sync()
    })
    const changes=new MutationObserver(()=>{
      if(reduced!==motionReduced())motion()
      layout()
    })
    function dispose(){
      disposed=true
      events.abort()
      obs.disconnect()
      io.disconnect()
      changes.disconnect()
      cancelAnimationFrame(raf)
      player.current?.dispose()
      player.current=undefined
    }
    function fail(){
      if(disposed)return
      dispose()
      setReady(false)
      onReady(false)
    }
    function layout(){
      if(!player.current||!el||!anchor||!panel||disposed)return
      const rect=anchor.getBoundingClientRect()
      const px=panel.getBoundingClientRect().width<120?54:100
      const changed=size!==px||ratio!==window.devicePixelRatio
      if(changed){
        size=px
        ratio=window.devicePixelRatio
        const dims=player.current.resize(px)
        el.style.width=dims.width+'px'
        el.style.height=dims.height+'px'
        seat=dims.seat
        el.style.setProperty('--seat',seat+'px')
      }
      center=rect.left+rect.width/2
      top=rect.top-seat
      el.style.left=center+'px'
      el.style.top=top+'px'
      el.hidden=anchor.getAttribute('aria-expanded')==='true'||!rect.width
      if(changed&&reduced&&!document.hidden)player.current.start(performance.now(),true)
    }
    function frame(now:number){
      raf=0
      if(disposed||document.hidden||reduced||!visible)return
      if(now-last>=1000/30-.2){
        try {
          player.current?.frame(now,Math.min(.08,(now-last)/1000))
          last=now
        } catch {fail();return}
      }
      raf=requestAnimationFrame(frame)
    }
    function sync(){
      cancelAnimationFrame(raf)
      last=performance.now()
      if(!document.hidden&&!reduced&&visible&&!disposed)raf=requestAnimationFrame(frame)
    }
    function motion(){
      reduced=motionReduced()
      if(!document.hidden)player.current?.start(performance.now(),reduced)
      sync()
    }
    function activity(e:Event){
      if(reduced||document.hidden)return
      const now=performance.now()
      player.current?.input(now)
      if(e instanceof PointerEvent&&e.type==='pointermove'){
        cursor.current.x=e.clientX
        cursor.current.y=e.clientY
        player.current?.point(now,cursor.current.x-center,cursor.current.y-top)
      }
    }
    async function init(){
      const {getHelper,createHelper:make}=await import('../lib/helperMascot')
      if(disposed||!surface||!path||!el||!anchor||!panel)return
      const model=await getHelper()
      if(!model||disposed)return
      const gl=surface.getContext('webgl2',{alpha:true,antialias:true,powerPreference:'low-power'})
        ?? surface.getContext('webgl',{alpha:true,antialias:true,powerPreference:'low-power'})
      if(!gl)return
      surface.addEventListener('webglcontextlost',fail,{signal})
      player.current=make(model,surface,path,gl)
      const current=previous.current
      reduced=motionReduced()
      player.current.state(current.pending,current.open,false,true)
      layout()
      if(!reduced&&!document.hidden)player.current.start(performance.now(),false)
      for(const type of ['pointermove','pointerdown','keydown','wheel','scroll','click']){
        window.addEventListener(type,activity,{capture:true,passive:true,signal})
      }
      document.documentElement.addEventListener('pointerleave',()=>player.current?.leave(),{signal})
      window.addEventListener('blur',()=>player.current?.leave(),{signal})
      window.addEventListener('resize',layout,{signal})
      document.addEventListener('visibilitychange',()=>{
        if(!document.hidden && (reduced||!surface.dataset.animation))motion()
        else sync()
      },{signal})
      media.addEventListener('change',motion,{signal})
      changes.observe(document.documentElement,{attributes:true,attributeFilter:['data-motion','data-quiet']})
      changes.observe(anchor,{attributes:true,attributeFilter:['aria-expanded']})
      obs.observe(anchor)
      obs.observe(panel)
      io.observe(el)
      sync()
      setReady(true)
      onReady(true)
    }
    void init().catch(fail)
    return dispose
  },[onReady])
  function greet(){
    if(!motionReduced())player.current?.greet(performance.now())
  }
  return (
    <button ref={button} type="button" className="lh-mascot" data-ready={ready}
      title="Помощник по лаунчеру" aria-label="Помощник по лаунчеру"
      tabIndex={ready?0:-1} aria-hidden={!ready} onClick={onOpen} onPointerEnter={greet} onFocus={greet}>
      <canvas ref={canvas} aria-hidden="true"/>
      <svg aria-hidden="true"><path ref={hit} fill="transparent"/></svg>
    </button>)
}
