import { useRef, useState, type PointerEvent } from 'react'
import { Move, RotateCw, Crosshair, RotateCcw, Minus, Plus } from 'lucide-react'
import type { ImportSettings } from '../lib/meshImport'

const modes = [
  { key: 'rotate', label: 'Поворот', icon: RotateCw, min: -360, max: 360, unit: '°' },
  { key: 'at', label: 'Сдвиг', icon: Move, min: -32, max: 32, unit: ' px' },
  { key: 'anchor', label: 'Опора', icon: Crosshair, min: 0, max: 1, unit: '' },
] as const
const axes = ['X', 'Y', 'Z']
const colors = ['#ff888d', '#59e39a', '#76b4ff']
const tenth = (v: number) => Math.round(v * 10) / 10

export function ModelTransform({ settings, update }: {
  settings: ImportSettings
  update: (patch: Partial<ImportSettings>) => void
}) {
  const [mode, switchMode] = useState<(typeof modes)[number]>(modes[0])
  const [axis, setAxis] = useState(0)
  const [depth, setDepth] = useState(false)
  const { key, min, max, unit } = mode
  const values = settings[key]
  const angular = key === 'rotate'
  const vertical = depth ? 2 : 1
  const clamp = (v: number) => Math.max(min, Math.min(max, tenth(v)))
  function change(k: number, value: number) {
    const next = [...values] as typeof values
    next[k] = clamp(value)
    update({ [key]: next })
  }
  const previous = useRef(0)
  function drag(e: PointerEvent<SVGSVGElement>) {
    const target = e.currentTarget
    if (e.type === 'pointerdown') {
      if (e.button !== 0) return
      target.setPointerCapture(e.pointerId)
      previous.current = values[axis]
    } else if (!target.hasPointerCapture(e.pointerId)) return
    const rect = target.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width * 120 - 60
    const y = (e.clientY - rect.top) / rect.height * 120 - 60
    if (angular) {
      if (Math.hypot(x, y) < 6) return
      const degrees = Math.atan2(x, -y) * 180 / Math.PI
      const turn = Math.round((previous.current - degrees) / 360)
      previous.current = clamp(degrees + turn * 360)
      change(axis, previous.current)
    } else {
      const next = [...values] as typeof values
      next[0] = clamp(min + (x + 50) * (max - min) / 100)
      next[vertical] = clamp(min + (y + 50) * (max - min) / 100)
      update({ [key]: next })
    }
  }
  const coord = (k: number) => 10 + 100 * (values[k] - min) / (max - min)
  return <div className="placement">
    <div className="placement-tabs">
      {modes.map(m => <button type="button" key={m.key} aria-pressed={key === m.key} onClick={() => switchMode(m)}>
        <m.icon size={14} />{m.label}
      </button>)}
    </div>
    <div className="placement-body">
      <div className="placement-graph">
        <svg viewBox="0 0 120 120" onPointerDown={drag} onPointerMove={drag} aria-hidden="true">
          {angular ? <>
            <circle cx="60" cy="60" r="48" stroke="#ffffff26" fill="#06091166" />
            {Array.from({ length: 36 }, (_, i) => <path key={i} d={i%3 ? 'M60 7v4' : 'M60 5v8'} transform={`rotate(${i*10} 60 60)`} stroke={i%3 ? '#ffffff55' : '#ffffffaa'} />)}
            <g transform={`rotate(${values[axis]} 60 60)`} fill={colors[axis]}>
              <circle cx="60" cy="12" r="6"/><path d="M56 23L60 16L64 23Z"/>
            </g>
            <text x="60" y="52" textAnchor="middle" fill={colors[axis]} fontWeight="800">{axes[axis]}</text>
            <text x="60" y="72" textAnchor="middle" fill="currentColor" fontSize="16">{values[axis].toFixed(1)}°</text>
          </> : <>
            {Array.from({length:11}, (_,i) => <path key={i} d={`M10 ${10+i*10}h100 M${10+i*10} 10v100`} stroke={i===5?'#ffffff66':'#ffffff1c'}/>)}
            <path d={`M10 ${coord(vertical)}h100 M${coord(0)} 10v100`} stroke="var(--mint)"/>
            <circle cx={coord(0)} cy={coord(vertical)} r="5" fill="var(--mint)" stroke="#fff"/>
          </>}
        </svg>
        {angular ? <button type="button" onClick={()=>update({rotate:[0,0,0]})}><RotateCcw size={12}/> Обнулить</button>
          : <button type="button" onClick={()=>setDepth(!depth)}>Плоскость X{axes[vertical]} ⇄</button>}
      </div>
      <div className="placement-axes">
        {axes.map((name,k)=>{
          const label=mode.label+' '+name
          const val=values[k]
          return <div key={label} className="placement-axis" style={{color:colors[k]}} onFocus={()=>setAxis(k)}>
            <div>
              <button type="button" aria-label={'Ось '+name} aria-pressed={axis===k} onClick={()=>setAxis(k)}>{name}</button>
              <button type="button" aria-label={label+' минус 0,1'} disabled={val<=min} onClick={()=>change(k,val-.1)}><Minus size={13}/></button>
              <input aria-label={label} type="number" step="0.1" min={min} max={max} value={val}
                onChange={e=>{if(Number.isFinite(e.target.valueAsNumber))change(k,e.target.valueAsNumber)}}
                onBlur={e=>{e.target.value=String(val)}}/>
              <button type="button" aria-label={label+' плюс 0,1'} disabled={val>=max} onClick={()=>change(k,val+.1)}><Plus size={13}/></button>
            </div>
            <input type="range" min={min} max={max} step="0.1" value={val} aria-label={label+' ползунок'}
              aria-valuetext={val+unit} onChange={e=>change(k,e.target.valueAsNumber)}/>
          </div>
        })}
      </div>
    </div>
    <div className="placement-caption">{angular?'Выбери ось и поверни круг. Кнопки ± меняют угол на 0,1°.':key==='at'?'Сдвиг в пикселях. +Y вниз, +Z назад.':'Точка посадки внутри модели. 0,5 — середина оси.'}</div>
  </div>
}
