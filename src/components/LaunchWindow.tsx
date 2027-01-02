import { useEffect, useState } from 'react'
import { ArrowDownToLine, Clock3, Check, X } from 'lucide-react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { formatSize, loaderName } from '../lib/format'
import { remaining, rate } from '../lib/launchMeter'
import type { Instance, LaunchProgress } from '../lib/types'
import { InstanceArt } from './InstanceArt'
import { RepairModal } from './InstanceTools'
import { Logo } from './Icons'
import { progressPercent } from './PlayButton'
import './LaunchWindow.css'

const steps=['Подготовка','Файлы','Ресурсы','Запуск']
function Startup({inst,p,ready}:{inst:Instance;p:LaunchProgress;ready:boolean}){
  const [speed,setSpeed]=useState(0)
  const [busy,setBusy]=useState(false)
  const [collapsed,collapse]=useState(false)
  const [stageStart,start]=useState(Date.now)
  const [peak,setPeak]=useState(0)
  const running=p.stage==='running'
  const pct=running?(ready?100:99):Math.min(98,progressPercent(p))
  useEffect(()=>setPeak(old=>Math.max(old,pct)),[pct])
  useEffect(()=>start(Date.now()),[p.stage])
  useEffect(()=>{
    if(running)return
    let active=true,previous=0,time=performance.now(),timer=0
    async function sample(){
      const bytes=await api.launchBytes(inst.id).catch(()=>null)
      if(!active)return
      const now=performance.now()
      if(bytes!==null){
        setSpeed(rate(bytes,previous,now-time))
        previous=bytes
        time=now
      }
      timer=window.setTimeout(sample,900)
    }
    timer=window.setTimeout(sample,750)
    return ()=>{active=false;clearTimeout(timer)}
  },[inst.id,running])
  const percent=Math.max(peak,pct)
  const step=running||['starting','account','worlds','natives'].includes(p.stage)?3:p.stage==='assets'?2:['client','libraries'].includes(p.stage)?1:0
  const eta=remaining(p.done,p.total,(Date.now()-stageStart)/1000)
  async function cancel(){
    setBusy(true)
    try {
      if(!await api.cancelLaunch(inst.id))setBusy(false)
    }catch(e){setBusy(false);useStore.getState().toast('error',String(e))}
  }
  if(collapsed)return <button className="launch-mini" onClick={()=>collapse(false)}><Logo size={24}/>{inst.name} · {percent}%</button>
  return <div className={'launch-shade'+(ready?' leaving':'')}>
    <section className="launch-card" role="dialog" aria-label="Запуск Minecraft">
      <InstanceArt inst={inst}/>
      <header><Logo size={30}/> Hytpotchi <button aria-label="Свернуть запуск" title="Свернуть запуск" onClick={()=>collapse(true)}>−</button></header>
      <div className="launch-copy">
        <small>{loaderName(inst.loader)} · Minecraft {inst.gameVersion}</small>
        <h2 title={inst.name}>{inst.name}</h2>
      </div>
      <div className="launch-panel">
        <div className="launch-phase"><span key={p.stage}>{busy&&!running?'Отменяем запуск…':ready?'Игра открыта':running?'Ждём окно Minecraft':p.label}</span><b>{percent}%</b></div>
        <div className="launch-track" role="progressbar" aria-label="Подготовка игры" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><i style={{width:percent+'%'}}/></div>
        <div className="launch-steps">{steps.map((label,i)=><span key={label} className={i<=step?'reached':''}>{i<step||ready?<Check size={14}/>:<i/>}{label}</span>)}</div>
        <footer>
          {!running&&speed>0&&<span><ArrowDownToLine size={15}/>{formatSize(Math.round(speed))}/с</span>}
          {!running&&eta&&<span title="До конца текущего этапа"><Clock3 size={15}/>{eta} на этап</span>}
          {!running&&!eta&&p.total>1&&p.stage!=='java'&&<span>{p.done} из {p.total}</span>}
          {running?<button onClick={()=>collapse(true)}>Свернуть</button>:<button disabled={busy} onClick={cancel}><X size={15}/>Отменить запуск</button>}
        </footer>
      </div>
    </section>
  </div>
}

export function LaunchWindow(){
  const progress=useStore(s=>s.progress)
  const instances=useStore(s=>s.instances)
  const repair=useStore(s=>s.startupRepair)
  const ready=useStore(s=>s.readyGame)
  const failed=instances.find(i=>i.id===repair)
  if(failed)return <RepairModal key={failed.id} inst={failed} onClose={()=>useStore.setState({startupRepair:undefined})}/>
  const inst=instances.find(i=>progress[i.id])
  return inst?<Startup key={inst.id} inst={inst} p={progress[inst.id]!} ready={ready===inst.id}/>:null
}
