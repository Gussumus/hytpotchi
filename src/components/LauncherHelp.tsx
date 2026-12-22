import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {api,isTauri} from '../lib/ipc'
import {helpFor,helpIndex,pcQuestion,personalData,sections,type Section} from '../lib/launcherHelp'
import {useStore} from '../store'
import {useWizard} from '../lib/studioWizard'
import {IconMessage} from './Icons'
import {Modal} from './Modal'
import {HelperMascot} from './HelperMascot'
import {PcCheck} from './PcCheck'
import './LauncherHelp.css'

type Turn={prompt:string;answer:string;target?:Section;source:string;transfer?:boolean;pc?:boolean}
export function LauncherHelp(){
 const wizardOpen=useWizard(s=>s.open)
 const screen=useStore(s=>s.screen)
 const navigate=useStore(s=>s.setScreen)
 const [open,setOpen]=useState(false)
 const [available,enable]=useState(false)
 const [provider,setProvider]=useState('внешнему ИИ')
 const [pending,wait]=useState('')
 const visible = useStore(s => s.appearance.showHelper && !(s.prefs.quietMode && s.instances.some(i=>i.running)))
 const [mascot,showMascot]=useState(false)
 const [success,celebrate]=useState(0)
 const [turns,setTurns]=useState<Turn[]>([])
 const [input,write]=useState('')
 const [consent,agree]=useState(false)
 const [browse,setBrowse]=useState(false)
 const end=useRef<HTMLDivElement>(null)
 const field=useRef<HTMLInputElement>(null)
 useEffect(()=>{
   if(!open)return
   field.current?.focus()
   let active=true
   if(isTauri)void api.creator<{enabled:boolean;workers?:boolean}>({action:'assistantStatus'}).then(r=>{
     if(active){enable(r.enabled);setProvider(r.workers?'Cloudflare Workers AI':'внешнему ИИ')}
   }).catch(()=>{if(active)enable(false)})
   return ()=>{active=false}
 },[open])
 useEffect(()=>{
   if(open)end.current?.scrollIntoView({block:'nearest'})
   if(open&&!pending)field.current?.focus()
 },[turns,pending,open])
 function close(){setOpen(false);agree(false)}
 async function ask(raw:string,external=false){
   const prompt=raw.trim()
   if(!prompt||pending)return
   if(pcQuestion.test(prompt)){
     agree(false);write('');setBrowse(false)
     setTurns(prev=>[...prev,{prompt,answer:'',source:'Проверка на этом компьютере',pc:true}].slice(-12))
     return
   }
   const local=helpFor(prompt,screen)
   let answer=local.answer,source='Справка'
   agree(false);write('');setBrowse(false)
   if(external&&available&&consent&&!local.localOnly&&personalData(prompt)){
     source='Справка · вопрос не отправлен: уберите почту, телефон, номер карты или пароль'
   }else if(external&&available&&consent&&!local.localOnly){
     wait(prompt)
     try{
       const reply=await api.creator<{answer:string;model?:string}>({action:'assistant',task:'launcher',prompt,screen,consent:true})
       if(!reply.answer)throw Error()
       if(reply.model!=='Справка')celebrate(n=>n+1)
       answer=reply.answer;source=reply.model==='Справка'?'Справка':(reply.model||'ИИ')+' · проверьте ответ'
     }catch(e){
       const reason=String(e)
       source=(/лимит|квот/i.test(reason)?'Лимит ИИ исчерпан':/тайм|timeout|timed out|не успел/i.test(reason)?'ИИ не успел ответить':
         /не завершила|неполный/i.test(reason)?'Модель не завершила ответ':'ИИ недоступен')+' · встроенная справка'
     }
     finally{wait('')}
   }
   setTurns(prev=>[...prev,{prompt,answer,source,transfer:local.transfer,target:local.known?local.target:undefined}].slice(-12))
 }
 const prompts=helpFor('',screen).suggestions
 return <>
   {visible && <HelperMascot open={open} pending={!!pending} success={success} onReady={showMascot} onOpen={()=>setOpen(true)}/>}
   {visible&&mascot?<div className="side-search lh-spacer" aria-hidden="true"/>:<button type="button" className="side-search launcher-help-trigger" onClick={()=>setOpen(true)} title="Помощник по лаунчеру" aria-label="Помощник по лаунчеру">
     <IconMessage size={16}/><span>Помощник</span>
   </button>}
   {open&&createPortal(<Modal title="Помощник Hytpotchi" subtitle={'Сейчас открыт раздел «'+sections[screen]+'»'} width={610} onClose={close}>
     <div className="launcher-help">
       <div className="lh-log" role="log" aria-live="polite">
         {!turns.length&&!pending&&<div><strong>Что хотите сделать?</strong><p>Помогу найти нужную кнопку, установить мод или разобраться с запуском игры.</p></div>}
         {turns.map(({prompt,answer,source,target,transfer,pc},i)=><div key={i}>
           <p className="lh-mine">{prompt}</p>
           <small>{source}</small>{pc?<PcCheck/>:<p>{answer}</p>}
           {transfer&&!wizardOpen?<button className="btn primary sm" onClick={()=>{
             if(useWizard.getState().open)return
             useWizard.getState().start()
             const loader=prompt.toLowerCase().match(/\b(neoforge|fabric|forge|quilt)\b/)?.[1]
             const version=prompt.match(/\b1\.\d{1,2}(?:\.\d{1,2})?\b/)?.[0]
             useWizard.setState({assistantPrompt:prompt,version:version??null,
               loader:loader==='forge'||loader==='neoforge'||loader==='quilt'?loader:'fabric'})
             close()
             navigate('studio')
           }}>Перенести запрос в Studio →</button>:target&&target!=='instance'&&target!=='admin'&&target!==screen&&<button className="btn ghost sm" onClick={()=>{close();navigate(target)}}>Открыть «{sections[target]}» →</button>}
         </div>)}
         {pending&&<div><p className="lh-mine">{pending}</p>Подбираю ответ…</div>}
         <div ref={end}/>
       </div>
       <div className="lh-topics">
         <button className="btn ghost sm" aria-expanded={browse} onClick={()=>setBrowse(!browse)}>{browse?'Скрыть темы':'Все темы · '+helpIndex.length}</button>
         {!browse&&<button className="btn ghost sm" disabled={!!pending} onClick={()=>void ask('Проверить мой компьютер')}>Проверить мой компьютер</button>}
         {!browse&&prompts.map(q=><button key={q} className="btn ghost sm" disabled={!!pending} onClick={()=>void ask(q)}>{q}</button>)}
       </div>
       {browse&&<div className="lh-index">
         {(Object.keys(sections) as Section[]).map(section=><details key={section} open={section===screen}>
           <summary>{sections[section]}</summary>
           {helpIndex.filter(row=>row.section===section).map(({question})=>
             <button className="btn ghost sm" key={question} disabled={!!pending} onClick={()=>void ask(question)}>{question}</button>)}
         </details>)}
       </div>}
       <form onSubmit={e=>{e.preventDefault();void ask(input,consent)}}>
         <input ref={field} disabled={!!pending} value={input} onChange={e=>{write(e.target.value);agree(false)}} placeholder="Например, как выделить больше памяти?" aria-label="Вопрос о лаунчере" maxLength={1200}/>
         <button className="btn primary sm" disabled={!!pending||!input.trim()}>{consent?'Спросить ИИ':'Спросить'}</button>
       </form>
       {available?<label><input type="checkbox" checked={consent} disabled={!input.trim()||!!pending} onChange={e=>agree(e.target.checked)}/> Передать вопрос и название раздела {provider}. Не вводите личные данные. До 20 запросов в сутки при наличии общей квоты.</label>:<small>Работает встроенная справка. Внешний ИИ недоступен.</small>}
       <div className="lh-topics"><small>История за сеанс · до 12 вопросов</small>
         {turns.length>0&&<button className="btn ghost sm" disabled={!!pending} onClick={()=>{setTurns([]);agree(false);write('')}}>Очистить чат</button>}
       </div>
     </div>
   </Modal>,document.body)}
 </>
}
