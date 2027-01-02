import { useEffect, useRef, useState } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { api,isTauri } from '../lib/ipc'
import { instanceScenes } from '../lib/instanceScenes'
import wordmark from '../assets/hyt-wordmark.png'
import './GameIntro.css'

const stages=['Запуск Minecraft','Подготовка графики','Загрузка ресурсов','Настройка звука']
export function GameIntro({params,close}:{params:URLSearchParams;close?:()=>void}){
  const scene=instanceScenes.find(s=>s.id===params.get('scene'))??instanceScenes[0]
  const [failed,fail]=useState(false)
  const path=params.get('cover')
  const name=params.get('gameIntro')
  const preview=!!close
  const closeRef=useRef(close)
  useEffect(()=>{closeRef.current=close},[close])
  useEffect(()=>{
    if(!preview)return
    let stage=0
    const root=document.documentElement
    const timer=setInterval(()=>{root.dataset.phase=String(++stage%4)},2200)
    const esc=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.stopPropagation();closeRef.current?.()}
    }
    window.addEventListener('keydown',esc,true)
    return ()=>{clearInterval(timer);delete root.dataset.phase;window.removeEventListener('keydown',esc,true)}
  },[preview])
  return <main className="hyt-intro" aria-label="Загрузка Minecraft" onClick={e=>e.stopPropagation()}>
    <img className="hi-land" alt="" src={path&&!failed?convertFileSrc(path):scene.url} onError={()=>fail(true)}/>
    <div className="hi-sky"/>
    <div className="hi-sparks" aria-hidden>{Array.from({length:36},(_,i)=>
      <i key={i} style={{left:(i*37%101)+'%',animationDelay:-(i*7%13)+'s',animationDuration:(8+i%7)+'s'}}/>)}</div>
    <div className="hi-logo" aria-label="Hytpotchi">
      <img src={wordmark} className="hi-mark" alt=""/>
      <img src={wordmark} className="hi-lettering" alt="HYTPOTCHI"/>
    </div>
    <div className="hi-readout">
      <div className="hi-instance"><strong>{name}</strong><span>Minecraft {params.get('version')}</span></div>
      <div className="hi-meter" role="progressbar" aria-label="Подготовка Minecraft"><i/></div>
      <div className="hi-status">{stages.map((s,i)=><span key={s} data-step={i}>{s}</span>)}<i/><i/><i/></div>
    </div>
    {close&&<button type="button" className="btn ghost sm hi-close" onClick={close}>Закрыть предпросмотр</button>}
    {!close&&isTauri&&<button type="button" className="btn ghost sm hi-close" onClick={()=>{
      document.documentElement.classList.add('intro-done')
      setTimeout(()=>void api.overlayClose().catch(()=>document.documentElement.classList.remove('intro-done')),410)
    }}>Пропустить заставку</button>}
  </main>
}
