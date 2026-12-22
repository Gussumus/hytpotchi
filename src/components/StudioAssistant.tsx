import {useEffect,useRef,useState} from 'react'
import {api,isTauri} from '../lib/ipc'
import {useStore} from '../store'
import {PRESETS,useWizard} from '../lib/studioWizard'
import {buildPack,normalizeAdvice,questDraft,refines,tasks,wishes,type Task,type Advice,type Pick} from '../lib/studioAssistant'
import type {Chapter} from '../lib/studioQuests'
import {campaign,questCount} from '../lib/questCampaign'
import type {Instance,StudioPlan} from '../lib/types'
import './StudioAssistant.css'

type Props={inst?:Instance;onChapter?:(chapters:Chapter[])=>void;onDescription?:(text:string)=>void}
type Turn={task:Task;prompt:string;answer:string;context?:string}
const history=new Map<string,Turn[]>()
const examples:Record<Task,string>={
 'Сборка':'Сборка под названием «Эхо миров» с новыми биомами, подземельями, боссами, обновлённым Адом и Эндом. 112 квестов в 8 главах, карта и оптимизация.',
 'Вылеты':'Почему игра закрывается при запуске?',
 'Оптимизация':'Как повысить FPS и сколько памяти выделить?',
 'Квесты':'112 квестов в 8 главах про исследование биомов, подземелья, боссов, Незер и Энд',
 'Маркет':'Приключения с друзьями, исследование подземелий'
}
export function StudioAssistant({inst,onChapter,onDescription}:Props){
 const user=useStore(s=>s.accounts.find(a=>a.active)?.id)
 return <Session key={user} inst={inst} onChapter={onChapter} onDescription={onDescription}/>
}
function Session({inst,onChapter,onDescription}:Props){
 const wizard=useWizard()
 const version=inst?.gameVersion??wizard.version??''
 const loader=inst?(inst.loader??'vanilla'):wizard.loader
 const hint=useStore(s=>inst?s.hints[inst.id]?.hint:undefined)
 const user=useStore(s=>s.accounts.find(a=>a.active)?.id)
 const scope=JSON.stringify([user,inst?.id,version,loader])
 const [turns,remember]=useState<Turn[]>(()=>history.get(scope)??[])
 const [task,choose]=useState<Task>('Сборка')
 const [input,write]=useState(()=>inst?'':wizard.assistantPrompt)
 const [online,connect]=useState(false)
 const [enabled,enable]=useState(false)
 const [provider,setProvider]=useState('внешнему ИИ')
 const [busy,lock]=useState(false)
 const [answer,show]=useState('')
 const [warning,warn]=useState('')
 const [plan,preview]=useState<StudioPlan>()
 const [chapters,draft]=useState<Chapter[]>([])
 const [name,title]=useState('')
 const [description,describe]=useState('')
 const [skip,omit]=useState<string[]>([])
 const [reasons,explain]=useState<Pick[]>([])
 // Для «Других вариантов»: тот же запрос, но без уже показанных модов.
 const last=useRef<{context:string;ai?:Advice;round:number;shown:Set<string>}|undefined>(undefined)
 useEffect(()=>{
   let active=true
   if(isTauri)void api.creator<{enabled:boolean;workers?:boolean}>({action:'assistantStatus'}).then(r=>{
     if(active){enable(r.enabled);setProvider(r.workers?'Cloudflare Workers AI':'внешнему ИИ')}
   }).catch(()=>{})
   return ()=>{active=false}
 },[])
 function reset(){
   show('');warn('');preview(undefined);draft([]);describe('');title('');omit([]);explain([])
 }
 function saveTurns(next:Turn[]){history.set(scope,next);remember(next)}
 async function generate(again=false){
   if(busy||again&&!last.current)return
   const prompt=again?'':input.trim()||examples[task]
   lock(true);reset()
   try{
     let ai:Advice|undefined=again?last.current!.ai:undefined
     if(!again&&online&&enabled){
       try{
         const reply=await api.creator<Advice&{model?:string}>({action:'assistant',task,prompt,version,loader,consent:true})
         if(reply.model==='Справка')warn('Ответ модели не прошёл проверку. Использую подбор по правилам.')
         else ai=normalizeAdvice(reply)
       }
       catch(e){warn(String((e as Error).message||e)+' · Использую бесплатный режим.')}
     }
     // Уточнение («без шейдеров», «добавь магию») продолжает прошлый запрос; новый текст начинает сборку с нуля.
     const previous=turns.filter(t=>t.task===task).at(-1)
     const context=again?last.current!.context:refines(prompt)&&previous?.context?previous.context+', '+prompt:prompt
     const round=again?last.current!.round+1:0
     const shown=again?last.current!.shown:new Set<string>()
     const fps=PRESETS.find(p=>p.id==='fps')!.mods(loader).map(m=>m.key)
     const lines:string[]=[]
     if(ai&&!again)lines.push('ИИ · '+ai.answer)
     if(task==='Сборка'){
       if(loader==='vanilla')lines.push('Для модов выберите загрузчик при создании проекта.')
       else{
         const w=wishes(context)
         const search=(query:string,limit:number)=>api.search({query,projectType:'mod',gameVersion:version||undefined,loader,limit}).then(r=>r.hits)
         const pack=await buildPack(w,{loader,performance:fps,ai:ai&&{queries:ai.queries,mods:ai.mods,name:ai.name},shown,round,search})
         title(context.match(/(?:названием|назови|название)\s*:?\s*[«"]([^»"\n]{1,48})[»"]/i)?.[1]||pack.name||'Моя сборка')
         describe(ai?.description||pack.description)
         last.current={context,ai,round,shown}
         if(pack.picks.length){
           pack.picks.forEach(p=>shown.add(p.key))
           explain(pack.picks)
           const keys=pack.picks.map(p=>p.key).filter(key=>key!=='ftb-quests')
           const result=keys.length?await api.studioPlan(version,loader,keys):{mods:[],rejected:[]}
           preview(result)
           if(pack.description)lines.push('Темы · '+pack.description)
           lines.push((isTauri?'Поиск и проверка Modrinth':'Демо проверки')+' · Подобрано '+result.mods.filter(m=>!m.dependency).length+' · Зависимостей '+result.mods.filter(m=>m.dependency).length+' · Отклонено '+result.rejected.length)
           if(w.quests)draft(campaign(context,ai?.quests))
         }else lines.push(round?'Других модов по этим темам не нашлось.':pack.known?'Modrinth ничего не нашёл под эту версию и загрузчик. Попробуйте другие слова или ручной поиск.':'Не понял тему. Опишите, во что хотите играть: «магия и драконы», «техника и космос», «ферма и уют» — или впишите название мода латиницей.')
       }
     }else if(task==='Оптимизация'&&inst){
       const speed=await api.speedupPlan(inst.id)
       lines.push('Память · сейчас '+speed.memory.currentMb+' МиБ, рекомендация '+speed.memory.suggestedMb+' МиБ из '+speed.memory.totalMb+' МиБ.')
       if(speed.unsupported)lines.push(speed.unsupported)
       for(const mod of speed.mods.filter(m=>m.status==='add'||m.status==='conflict'))
         lines.push((mod.status==='add'?'Можно добавить · ':'Конфликт · ')+mod.title+' — '+(mod.note||mod.about))
       lines.push('Проверьте изменения через инструмент ускорения сборки.')
     }else if(task==='Вылеты'&&inst){
       lines.push(hint||'Нет распознанной причины последнего вылета. Проверьте журнал запуска.')
       if(isTauri){
         const audit=await api.studioAudit(inst.id)
         lines.push(...(audit.issues.length?audit.issues.slice(0,10):['Аудит не выявил проблем. Это не гарантирует запуск.']))
       }
     }else if(task==='Квесты'){
       draft(/глав|\d+\s*\+?\s*(?:квест|задани)|сюжет|кампани/i.test(context)?campaign(context,ai?.quests):[questDraft(context,ai?.quests)])
       lines.push('Проверьте задания и награды перед сохранением.')
     }else if(task==='Маркет'&&inst){
       const mods=(await api.localContent(inst.id)).filter(m=>m.kind==='mod'&&m.enabled)
       describe(ai?.description||[inst.name+' · Minecraft '+version+' · '+loader,prompt,mods.length?'В сборке '+mods.length+' модов, среди них '+mods.slice(0,5).map(m=>m.title).join(', ')+'.':''].filter(Boolean).join('\n').slice(0,1000))
       lines.push('Черновик описания. Сохранение в проекте ничего не публикует.')
     }
     const result=lines.join('\n')
     show(result)
     if(!again)saveTurns([...turns,{task,prompt,answer:result,context}].slice(-12))
   }catch(e){warn(String((e as Error).message||e))}
   finally{lock(false);connect(false)}
 }
 async function apply(){
   if(!plan)return
   const picked=plan.mods.filter(m=>!m.dependency&&!skip.includes(m.projectId)).map(m=>({key:m.projectId,title:m.title}))
   if(!picked.length&&!chapters.length)return
   if(inst)wizard.start()
   const existing=inst?[]:wizard.picked
   useWizard.setState({name:!inst&&wizard.name?wizard.name:name,version,loader,description,chapters,
     picked:[...existing,...picked.filter(m=>!existing.some(p=>p.key===m.key))],plan:null,step:'mods'})
   await useWizard.getState().check()
 }
 return <section className="studio-assist">
   <div className="assist-row"><strong>Помощник Studio</strong><small>{version} · {loader}</small>
     <small>{enabled?'Внешний ИИ доступен':'Бесплатный подбор · внешний ИИ отключён'}</small></div>
   {inst&&<div className="assist-row">{tasks.map(t=><button key={t} disabled={busy} className={'btn sm '+(task===t?'primary':'ghost')} onClick={()=>{choose(t);write('');reset();connect(false)}}>{t}</button>)}</div>}
   {turns.length>0&&<details><summary>История за сеанс · {turns.length}</summary>
     {turns.map((t,i)=><div className="assist-turn" key={i}><strong>{t.task} · {t.prompt}</strong><p>{t.answer}</p></div>)}
     <button className="btn ghost sm" disabled={busy} onClick={()=>{saveTurns([]);reset();write('')}}>Начать заново</button>
   </details>}
   <textarea aria-label="Запрос помощнику" disabled={busy} maxLength={1200} rows={2} placeholder={examples[task]} value={input} onChange={e=>{write(e.target.value);connect(false)}}/>
   {enabled&&<label><input disabled={busy} type="checkbox" checked={online} onChange={e=>connect(e.target.checked)}/> Передать запрос, раздел, версию игры и загрузчик {provider}. История и файлы останутся на ПК.</label>}
   <div className="assist-row">
     <button disabled={busy} className="btn primary sm" onClick={()=>void generate()}>{busy?'Проверяю…':online?(input.trim()?'Спросить ИИ':'Отправить пример ИИ'):input.trim()?'Подобрать по правилам':'Использовать пример'}</button>
     <small>{task==='Сборка'?'Уточняйте пожелания или очистите историю, чтобы начать заново.':'Можно изменить текст примера перед отправкой.'}</small>
     <button disabled={busy} className="btn ghost sm" onClick={()=>{write(examples[task]);connect(false)}}>Вставить пример</button>
   </div>
   {warning&&<p role="alert">{warning}</p>}
   {answer&&<p role="status">{answer}</p>}
   {!!chapters.length&&<>
     <strong>Книга квестов · {chapters.length} глав · {questCount(chapters)} заданий</strong>
     <small>Цели и награды из Minecraft. До 128 заданий в 8 главах. Проверьте доступность предметов для своей версии.</small>
     {chapters.map((c,i)=><details key={c.id}><summary>{i+1}. {c.title} · {c.quests.length}</summary>
       {c.quests.map(q=><div key={q.id}><small>{q.title} · {q.tasks[0].item} × {q.tasks[0].count} → {q.rewards.map(r=>r.count+' '+r.item).join(', ')}</small></div>)}
     </details>)}
     {task==='Квесты'&&<button className="btn primary sm" onClick={()=>onChapter?.(chapters)}>Открыть черновик в редакторе</button>}
   </>}
   {plan&&<>
     <div className="sa-line">
       <strong>Выбрано модов · {plan.mods.filter(m=>!m.dependency&&!skip.includes(m.projectId)).length}</strong>
       <button className="btn ghost sm" onClick={()=>omit([])}>Выбрать все</button>
       <button className="btn ghost sm" onClick={()=>omit(plan.mods.filter(m=>!m.dependency).map(m=>m.projectId))}>Снять выбор</button>
     </div>
     <small>Зависимости пересчитаются при проверке выбранных модов.</small>
     {plan.mods.map(m=><label key={m.projectId}><input type="checkbox" disabled={m.dependency} checked={!skip.includes(m.projectId)} onChange={()=>omit(skip.includes(m.projectId)?skip.filter(id=>id!==m.projectId):[...skip,m.projectId])}/> {m.title} · {m.versionNumber}{m.dependency?' · нужен для '+m.requiredBy.join(', '):(()=>{const why=reasons.find(p=>p.key===m.projectId||p.title===m.title)?.reason;return why?' · '+why:''})()}</label>)}
     {plan.rejected.map(r=><small key={r.key}>Пропущен {r.title} · {r.reason}</small>)}
     <input aria-label="Название сборки" value={!inst&&wizard.name?wizard.name:name} disabled={!inst&&!!wizard.name} maxLength={48} onChange={e=>title(e.target.value)}/>
   </>}
   {(plan||task==='Маркет'&&answer)&&<textarea aria-label="Описание проекта" maxLength={1000} value={description} onChange={e=>describe(e.target.value)}/>}
   {task==='Маркет'&&answer&&<button className="btn primary sm" disabled={!description.trim()} onClick={()=>onDescription?.(description)}>Заменить описание проекта</button>}
   {plan&&task==='Сборка'&&<button className="btn ghost sm" disabled={busy} onClick={()=>void generate(true)}>Другие варианты</button>}
   {plan&&<button className="btn primary sm" disabled={!chapters.length&&!plan.mods.some(m=>!m.dependency&&!skip.includes(m.projectId))} onClick={()=>void apply()}>{inst?'Проверить как новую сборку':'Добавить к выбору и проверить'}</button>}
 </section>
}
