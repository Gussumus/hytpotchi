import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { arrangeQuests, link, newChapter, newQuest, shapes, readBook, type Chapter, type Quest, type QuestBook } from '../lib/studioQuests'
import {api,isTauri} from '../lib/ipc'
import {writeCampaign} from '../lib/studioWizard'
import {chapterDir,chapterPath,importChapter,exportChapter,taskKinds,rewardKinds} from '../lib/ftbQuests'
import {LiveQuests} from './LiveQuests'
import { ConfirmDelete } from './ConfirmDelete'
import { useStore } from '../store'

type Drag = { id:string; dx:number; dy:number; wire:boolean; moved:boolean }

export function QuestEditor({instanceId,files,refresh,book,change,initialChapter}: {initialChapter?:string;instanceId:string;files:{path:string;editable:boolean}[];refresh:()=>Promise<void>;book:QuestBook;change:(b:QuestBook,record?:boolean)=>void}) {
  const toast = useStore(s => s.toast)
  const [chapterId, select] = useState(initialChapter??book.chapters[0].id)
  const [selected, pick] = useState('')
  const [preview, show] = useState(false)
  const [zoom, scale] = useState(1)
  const drag = useRef<Drag|null>(null)
  const questMod = useRef(false)
  const [wire, setWire] = useState<{x:number;y:number}|null>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const chapter = book.chapters.find(c => c.id === chapterId) ?? book.chapters[0]
  const { quests } = chapter
  const campaign=chapter.campaignId?book.chapters.filter(c=>c.campaignId===chapter.campaignId):[]
  async function exportCampaign(){
    lock(true)
    try{
      const error=await writeCampaign(instanceId,campaign,book.chapters.indexOf(campaign[0]))
      await refresh()
      if(error)toast('error',error)
      else toast('success','FTB Quests · экспортировано глав: '+campaign.length)
    }catch(e){toast('error',(e as Error).message)}
    finally{lock(false)}
  }
  const byId = new Map(quests.map(q => [q.id,q]))
  const active = byId.get(selected)
  const [icons,setIcons]=useState<Record<string,string>>({})
  const [source,setSource]=useState('')
  const [writing,lock]=useState(false)
  const [confirm,ask]=useState(false)
  const iconFor=(q:Quest)=>q.icon||q.tasks.find(g=>!g.kind||g.kind==='item')?.item||''
  const items=JSON.stringify([...new Set(quests.map(iconFor).filter(Boolean))].slice(0,128))
  useEffect(()=>{
    if(!isTauri||items==='[]')return
    let active=true
    const timer=setTimeout(()=>void api.studioIcons(instanceId,JSON.parse(items)).then(data=>{if(active)setIcons(data)}).catch(()=>{}),350)
    return ()=>{active=false;clearTimeout(timer)}
  },[instanceId,items])
  const sources=files.filter(f=>f.path.startsWith(chapterDir)&&f.path.endsWith('.snbt')&&f.editable)
  async function transfer(importing:boolean){
    lock(true)
    try {
      if(importing){
        const c=importChapter(await api.studioRead(instanceId,source),source)
        if(book.chapters.some(a=>a.id===c.id))throw Error('Эта глава уже в проекте')
        const updated=readBook(JSON.stringify({...book,chapters:[...book.chapters,c]}))
        change(updated);select(c.id);pick('')
        toast('success','Глава импортирована. Сохраните проект.')
      }else{
        readBook(JSON.stringify(book))
        const path=chapterPath(chapter)
        const exists=files.some(f=>f.path===path)
        if(exists&&!confirm){ask(true);return}
        const old=exists?await api.studioRead(instanceId,path):null
        if(chapter.source&&!exists) throw Error('Исходная глава не найдена. Повторите импорт.')
        const text=exportChapter(chapter,old)
        importChapter(text,path)
        if(old!==null)await api.studioWrite(instanceId,'config/hytpotchi/backups/'+Date.now()+'.snbt',old,null)
        await api.studioWrite(instanceId,path,text,old)
        await refresh()
        toast('success','Глава записана в '+path)
      }
    }catch(e){toast('error',(e as Error).message)}
    finally{lock(false)}
  }
  useEffect(()=>{ask(false)},[chapter])
  const width = Math.max(1400,...quests.map(q => q.x+180))
  const height = Math.max(900,...quests.map(q => q.y+120))
  const update = (patch:Partial<Chapter>,record=true) =>
    change({...book,chapters:book.chapters.map(c => c === chapter ? {...c,...patch} : c)},record)
  const edit = (patch:Partial<Quest>, id = selected,record=true) =>
    update({quests:quests.map(q => q.id === id ? {...q,...patch} : q)},record)
  function add() {
    const view = area.current!
    const x = view.scrollLeft/zoom + 88
    let y = view.scrollTop/zoom + 70
    while (quests.some(q => Math.abs(q.x-x)<72 && Math.abs(q.y-y)<80)) y+=108
    if (y>10000 || x>10000) return toast('error','Нет места в этой части главы')
    const q = newQuest(x,y)
    const first = book.chapters.every(c => c.quests.length === 0)
    update({quests:[...quests,q]})
    if (first) void addQuestMod()
    pick(q.id)
    requestAnimationFrame(() => {view.scrollTop=Math.max(0,y*zoom-view.clientHeight/2)})
  }
  // Первый квест в проекте: сразу ставим FTB Quests, без него глава в игре не откроется
  async function addQuestMod() {
    if (questMod.current) return
    questMod.current = true
    try {
      const r = await api.studioAddPreset(instanceId,'ftb-quests')
      if (r.added.length) toast('success','В сборку добавлены '+r.added.join(', ')+' — без них квесты не откроются в игре')
    } catch (e) {
      questMod.current = false
      toast('error','FTB Quests не добавлен: '+(e as Error).message)
    }
  }
  function point(e:PointerEvent) {
    const box=canvas.current!.getBoundingClientRect()
    return {x:(e.clientX-box.left)/zoom,y:(e.clientY-box.top)/zoom}
  }
  function start(e:PointerEvent,q:Quest,wire=false) {
    e.stopPropagation()
    pick(q.id)
    if (preview || e.button !== 0) return
    const p=point(e)
    drag.current={id:q.id,dx:p.x-q.x,dy:p.y-q.y,wire,moved:false}
    canvas.current!.setPointerCapture(e.pointerId)
    if (wire) setWire(p)
  }
  function move(e:PointerEvent) {
    const d=drag.current
    if (!d) return
    const p=point(e)
    if (d.wire) setWire(p)
    else edit({x:Math.min(10000,Math.max(72,Math.round((p.x-d.dx)/8)*8)),
      y:Math.min(10000,Math.max(48,Math.round((p.y-d.dy)/8)*8))},d.id,!d.moved)
    d.moved=true
  }
  function stop(e?:PointerEvent) {
    const d=drag.current
    drag.current=null
    setWire(null)
    if (!e || !d?.wire) return
    const id=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-quest]')?.dataset.quest
    if (id) {
      try {update({quests:link(quests,d.id,id)})}
      catch (err) {toast('error',(err as Error).message)}
    }
  }
  function goals(q:Quest,key:'tasks'|'rewards') {
    const list=q[key]
    return <section>
      <strong>{key==='tasks'?'Задания':'Награды'}</strong>
      {list.map((g,i) => <div className="sa-line" key={i}>
        {preview ? <span>{g.item==='xp'?'Опыт':g.item} × {g.count}</span> : <>
          <select aria-label="Тип" value={g.kind??(g.item==='xp'?'xp':'item')} onChange={e=>{
            const kind=e.target.value
            const item=({item:'minecraft:stone',kill:'minecraft:zombie',advancement:'minecraft:story/root',dimension:'minecraft:overworld'} as Record<string,string>)[kind]??kind
            edit({[key]:list.map(a=>a===g?{...a,item,kind,count:1}:a)})
          }}>
            {Object.entries(key==='tasks'?taskKinds:rewardKinds).map(([v,name])=><option key={v} value={v}>{name}</option>)}
            {g.kind&&!Object.hasOwn(key==='tasks'?taskKinds:rewardKinds,g.kind)&&<option value={g.kind}>{g.kind} · исходный</option>}
          </select>
          {['item','kill','advancement','dimension'].includes(g.kind??(g.item==='xp'?'xp':'item'))&&<input aria-label="ID" value={g.item} onChange={e=>edit({[key]:list.map(a=>a===g?{...a,item:e.target.value}:a)})}/>}
          {['item','kill','xp','xp_levels'].includes(g.kind??'item')&&<input aria-label="Количество" type="number" min={1} value={g.count||''} onChange={e=>edit({[key]:list.map(a=>a===g?{...a,count:Number(e.target.value)}:a)})}/>}
          <button className="btn ghost sm" title="Убрать" onClick={()=>edit({[key]:list.filter(a=>a!==g)})}>×</button>
        </>}
      </div>)}
      {!preview && <button className="btn ghost sm" onClick={()=>edit({[key]:[...list,{item:key==='tasks'?'minecraft:stone':'xp',count:1}]})}>+ Добавить</button>}
    </section>
  }
  return <>
    <details className="sa-panel"><summary>FTB Quests · импорт, экспорт и совместная правка</summary>
      <div className="sa-line">
        <select aria-label="Файл главы" value={source} onChange={e=>setSource(e.target.value)}>
          <option value="">Выберите главу SNBT</option>
          {sources.map(f=><option key={f.path} value={f.path}>{f.path.slice(chapterDir.length)}</option>)}
        </select>
        <button className="btn ghost sm" disabled={writing||!source} onClick={()=>void transfer(true)}>Импорт</button>
        <button className="btn primary sm" disabled={writing} onClick={()=>{void transfer(false);if(confirm)ask(false)}}>{confirm?'Заменить с копией':'Экспорт главы'}</button>
        {!!campaign.length&&<button className="btn primary sm" disabled={writing} onClick={()=>void exportCampaign()}>Экспорт кампании · {campaign.length} глав + FTB Quests</button>}
      </div>
      <small>{chapterPath(chapter)} · Резервные копии в config/hytpotchi/backups. Изменения появятся при следующей загрузке квестов модом.</small>
      <LiveQuests book={book} change={change}/>
    </details>
    <div className="sa-line">
      <select aria-label="Глава" value={chapter.id} onChange={e=>{select(e.target.value);pick('')}}>
        {book.chapters.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
      </select>
      {!preview && <>
        <button className="btn ghost sm" onClick={()=>{
          const c=newChapter(book.chapters.length+1)
          change({...book,chapters:[...book.chapters,c]}); select(c.id); pick('')
        }}>+ Глава</button>
        <button className="btn ghost sm" disabled={quests.length < 2} onClick={()=>{
          try { update({quests:arrangeQuests(quests)}) } catch(e) { toast('error',(e as Error).message) }
        }}>Выровнять по связям</button>
        <button className="btn primary sm" onClick={add}>+ Квест</button>
      </>}
      <button className="btn ghost sm" onClick={()=>show(!preview)}>{preview?'К правке':'Предпросмотр'}</button>
      <select aria-label="Масштаб" value={zoom} onChange={e=>scale(Number(e.target.value))}>
        {[0.5,0.75,1,1.25,1.5].map(n=><option value={n} key={n}>{n*100}%</option>)}
      </select>
    </div>
    <div className="sa-grid">
      <div className="q-scroll" ref={area}>
        <div style={{width:width*zoom,height:height*zoom,overflow:'hidden'}}>
          <div className="q-board" ref={canvas} style={{width,height,transform:'scale('+zoom+')',color:chapter.color}}
            onPointerMove={move} onPointerUp={e=>stop(e)} onPointerCancel={()=>stop()} onPointerDown={()=>pick('')}>
            <svg width={width} height={height}>
              <defs><marker id="q-tip" orient="auto" markerWidth="7" markerHeight="7" refX="6" refY="3">
                <path d="M0,0 L6,3 L0,6 Z" fill="currentColor"/></marker></defs>
              {quests.map(q=>q.requires.map(id=>{
                const pre=byId.get(id)!
                const factor=(q.size*.67+5)/Math.max(1,Math.hypot(q.x-pre.x,q.y-pre.y))
                return <line key={id+':'+q.id} x1={pre.x} y1={pre.y} x2={q.x+(pre.x-q.x)*factor} y2={q.y+(pre.y-q.y)*factor}
                  stroke="currentColor" strokeWidth="2" markerEnd="url(#q-tip)"/>
              }))}
              {wire && active && <line x1={active.x} y1={active.y} x2={wire.x} y2={wire.y} stroke="currentColor" strokeWidth="2" strokeDasharray="5 5"/>}
            </svg>
            {quests.map((q,i)=><div key={q.id} data-quest={q.id} style={{left:q.x,top:q.y,width:q.size,height:q.size}}
              className={'q-node '+(active===q?'chosen':'')} onPointerDown={e=>start(e,q)}>
              <button className={'q-shape '+q.shape} onClick={()=>pick(q.id)} aria-label={q.title}><b>{icons[iconFor(q)]?<img style={{imageRendering:'pixelated',width:q.size*.55}} src={icons[iconFor(q)]} alt=""/>:i+1}</b></button>
              <span>{q.title}</span>
              {!preview && <button className="q-pin" title="Протяните к следующему квесту" onPointerDown={e=>start(e,q,true)}>+</button>}
            </div>)}
          </div>
        </div>
        {!quests.length && <div className="q-empty">В главе пока нет квестов</div>}
      </div>
      <aside className="sa-panel">
        {active ? <>
          {preview ? <><h3>{active.title}</h3><p>{active.description}</p></> : <>
            <label>Название<input value={active.title} onChange={e=>edit({title:e.target.value})}/></label>
            <label>Иконка предмета<input value={active.icon??''} placeholder="minecraft:apple" onChange={e=>edit({icon:e.target.value})}/></label>
            <label>Описание<textarea value={active.description} onChange={e=>edit({description:e.target.value})}/></label>
            <div className="sa-line">
              <select aria-label="Форма" value={active.shape} onChange={e=>edit({shape:e.target.value as Quest['shape']})}>
                {shapes.map((s,i)=><option key={s} value={s}>{['Круг','Ромб','Квадрат'][i]}</option>)}
              </select>
              <select aria-label="Размер" value={active.size} onChange={e=>edit({size:Number(e.target.value)})}>
                {[36,48,64].map(n=><option key={n}>{n}</option>)}
              </select>
            </div>
          </>}
          {goals(active,'tasks')}{goals(active,'rewards')}
          {!!active.requires.length && <strong>Сначала выполнить</strong>}
          {active.requires.map(id=><button key={id} disabled={preview} className="btn ghost sm"
            onClick={()=>edit({requires:active.requires.filter(r=>r!==id)})}>{byId.get(id)?.title} {preview?'':'×'}</button>)}
          {!preview && <div className="sa-line">Удалить квест <ConfirmDelete key={active.id} label={active.title} onConfirm={()=>{
            update({quests:quests.filter(q=>q!==active).map(q=>({...q,requires:q.requires.filter(r=>r!==selected)}))}); pick('')
          }}/></div>}
        </> : preview ? <h3>{chapter.title}</h3> : <>
          <label>Название главы<input value={chapter.title} onChange={e=>update({title:e.target.value})}/></label>
          <label>Цвет связей и квестов<input type="color" value={chapter.color} onChange={e=>update({color:e.target.value})}/></label>
          <p>Перетащите квест по сетке. Потяните за «+» к следующему квесту, чтобы задать порядок.</p>
          <p>Щёлкните по фону, чтобы вернуться к главе. Для предметов укажите полный ID, например minecraft:stone.</p>
          {book.chapters.length>1 && <div className="sa-line">Удалить главу <ConfirmDelete label={chapter.title} question="Со всеми квестами?" onConfirm={()=>{
            change({...book,chapters:book.chapters.filter(c=>c!==chapter)});pick('')
          }}/></div>}
        </>}
      </aside>
    </div>
  </>
}
