import type { RepairProblem, RepairReport } from '../lib/types'
import './Healer.css'

export function HealerIcon({size=20}:{size?:number}) {
  return <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <path d="M32 2 59 17v30L32 62 5 47V17Z" fill="currentColor" opacity=".14"/>
    <path d="M7 25v-7L32 4l25 14v7M7 39v7l25 14 25-14v-7" stroke="currentColor" strokeWidth="4" strokeLinejoin="round"/>
    <path d="M17 17v30l7 4V13zm23-4v38l7-4V17z" fill="currentColor"/>
    <path d="M3 32h24l4-9 4 18 4-9h22" stroke="currentColor" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round"/>
  </svg>
}

export const levels={critical:'Критично',warning:'Предупреждение',review:'Проверить вручную'}
export function severity(p:RepairProblem):keyof typeof levels {
  const type=p.id.split(':')[0]
  if(['files','java','corrupt','reinstall','dependency','dup','conflict'].includes(type))return 'critical'
  return ['syntax','version'].includes(type)&&!p.recommended?'review':'warning'
}
const keys=Object.keys(levels) as (keyof typeof levels)[]
function counts(items:RepairProblem[]){
  return keys.map(level=>({level,count:items.filter(p=>severity(p)===level).length}))
}

export function HealerStatus({report,before,busy,error,running}:{
  report:RepairReport|null;before:RepairReport|null;busy:boolean;error:boolean;running:boolean
}){
  const issues=report?.problems??[]
  const totals=counts(issues)
  const scanning=busy||(!report&&!error)
  const partial=report?.checked.some(s=>s.includes('не проверены'))
  const tone=scanning?'scan':error?'critical':totals.find(t=>t.count)?.level??(partial?'warning':'clean')
  const title=busy?'Применяем изменения…':error?'Проверка прервана':!report?'Сканируем сборку…':
    issues.length?'Найдено проблем · '+issues.length:partial?'Проверка частичная':'Проблем не найдено'
  const max=Math.max(1,before?.problems.length??0,issues.length)
  return <>
    <div className="heal-head" data-tone={tone} role="status">
      <div className="heal-emblem"><HealerIcon size={48}/></div>
      <div><small>СОСТОЯНИЕ СБОРКИ</small><strong>{title}</strong>
        {report&&!busy&&issues.length>0&&<div className="heal-legend">{totals.map(({level,count})=>count>0&&
          <span key={level} data-severity={level}>{levels[level]} · {count}</span>)}</div>}
        {running&&<span>Закройте игру перед ремонтом</span>}
        {scanning&&<span>Миры и сохранения не затрагиваются</span>}
      </div>
      <svg className="heal-wave" viewBox="0 0 144 54" fill="none" aria-hidden="true">
        <path d="M0 29h32l7-10 9 20 12-36 13 48 10-29 6 7h55" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/>
      </svg>
    </div>
    {before&&report&&!busy&&<div className="heal-compare">
      <strong>Проблемы до и после ремонта</strong>
      {[before,report].map((r,i)=><div className="heal-bar" key={i}>
        <span>{i?'После':'До'}</span>
        <div>{counts(r.problems).map(({level,count})=>count>0&&<i key={level} data-severity={level}
          title={levels[level]+' · '+count} style={{width:100*count/max+'%'}}/>)}</div>
        <b>{r.problems.length}</b>
      </div>)}
      {(partial||before.checked.some(s=>s.includes('не проверены')))&&<small>Часть проверок недоступна. Итоги могут отличаться из-за неполных данных.</small>}
    </div>}
  </>
}
