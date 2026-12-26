import { useEffect, useState } from 'react'
import { api, isTauri,marketDemo } from '../lib/ipc'
import type { Instance, LocalContent, StudioProject } from '../lib/types'
import { newChapter, questPath, readBook, type QuestBook } from '../lib/studioQuests'
import { useStore } from '../store'
import { InstalledList } from '../screens/Content'
import { RepairModal } from './InstanceTools'
import { ConfirmDelete } from './ConfirmDelete'
import { QuestEditor } from './QuestEditor'
import { Modal } from './Modal'
import { StudioOnline } from './StudioOnline'
import { StudioAssistant } from './StudioAssistant'
import './StudioAdvanced.css'

const tabs = ['Моды','Файлы','Квесты','История','Creator Market','Помощник'] as const
type Tab = typeof tabs[number]
type Document = {path:string; original:string|null; text:string; book?:QuestBook}
type Versions = Awaited<ReturnType<typeof api.studioVersions>>
type Props = {inst:Instance;project:StudioProject;onClose:()=>void}

// Оставляем черновик в памяти при переходе через боковое меню.
const drafts = new Map<string,Document>()

export function StudioAdvanced({inst,project,onClose}:Props) {
  const {id}=inst
  const toast=useStore(s=>s.toast)
  const refresh=useStore(s=>s.refreshInstances)
  const launch=useStore(s=>s.launch)
  const openInstance=useStore(s=>s.openInstance)
  const accounts=useStore(s=>s.accounts)
  const [audit,setAudit]=useState<Awaited<ReturnType<typeof api.studioAudit>>>()
  const [doc, setDoc]=useState<Document|undefined>(()=>drafts.get(id))
  const [tab, select]=useState<Tab>(marketDemo?'Creator Market':doc?.book?'Квесты':doc?'Файлы':'Моды')
  const [mods,setMods]=useState<LocalContent[]>([])
  const [files,setFiles]=useState<Awaited<ReturnType<typeof api.studioFiles>>>([])
  const [versions,setVersions]=useState<Versions>([])
  const [version,setVersion]=useState(project.version)
  const [notes,setNotes]=useState(project.changelog)
  const [description,describe]=useState(project.description)
  const [initialChapter,focusChapter]=useState<string>()
  const [busy,lock]=useState(false)
  const [repair,check]=useState(false)
  const [folder,choose]=useState('config')
  const [query,filter]=useState('')
  const [restore,ask]=useState<Versions[number]>()
  const [undo,setUndo]=useState<QuestBook[]>([])
  const [redo,setRedo]=useState<QuestBook[]>([])
  const dirty=!!doc && doc.text!==doc.original && !(doc.book && doc.original===null && !doc.text)

  function open(document?:Document) {
    setDoc(document)
    if (document && document.text!==document.original) drafts.set(id,document)
    else drafts.delete(id)
  }
  async function run(action:()=>Promise<void>) {
    lock(true)
    try { await action() }
    catch (e) { toast('error',(e as Error).message) }
    finally { lock(false) }
  }
  async function reload(t:Tab) {
    if (t==='Моды') {
      setAudit(undefined)
      setMods((await api.localContent(id)).filter(m=>m.kind==='mod'))
    }
    if (t==='История') setVersions(await api.studioVersions(id))
    if (t==='Файлы' || t==='Квесты') {
      const entries=await api.studioFiles(id)
      setFiles(entries)
      if(t==='Квесты' && !drafts.has(id)) {
        const original=entries.some(f=>f.path===questPath)?await api.studioRead(id,questPath):null
        const book:QuestBook=original===null?{format:1,chapters:[newChapter(1)]}:readBook(original)
        setDoc({path:questPath,original,text:original??'',book})
      }
    }
  }
  useEffect(()=>{void run(()=>reload(tab))},[tab,id])
  function switchTab(t:Tab) {
    if(t===tab) return
    open(); setUndo([]); setRedo([]); select(t)
  }
  function change(book:QuestBook,record=true) {
    if(!doc?.book) return
    if(record){ setUndo(prev=>[...prev.slice(-49),doc.book!]);setRedo([]) }
    open({...doc,book,text:JSON.stringify(book,null,2)})
  }
  function save() {
    if(!doc) return
    void run(async()=>{
      if(doc.path===questPath) readBook(doc.text)
      else if(doc.path.endsWith('.json')) JSON.parse(doc.text)
      await api.studioWrite(id,doc.path,doc.text,doc.original)
      open({...doc,original:doc.text})
      toast('success','Сохранено в проекте')
      if(tab==='Файлы') await reload(tab)
    })
  }
  function add(where:string) {
    void run(async()=>{
      const report=await api.studioAdd(id,where)
      if(report.added.length) toast('success','Добавлено файлов: '+report.added.length)
      if(report.failed.length) toast('error',report.failed.map(f=>f.name+' — '+f.reason).join('\n'))
      await reload(tab)
    })
  }
  async function trial(){
    if(!accounts.some(a=>a.active)) throw Error('Для запуска нужен активный аккаунт')
    const copy=await api.studioTrial(id)
    await refresh()
    openInstance(copy.id,'mods')
    await launch(copy.id)
  }
  const unknown=mods.filter(m=>!m.projectId)
  return <div className="screen sa">
    <div className="sa-line">
      <button disabled={busy||dirty} className="btn ghost sm" onClick={onClose}>← Проекты</button>
      <h2>{inst.name}</h2><span className="tag strong">Продвинутый режим</span>
      <span className="muted">{inst.gameVersion} · {inst.loader??'Vanilla'}</span>
    </div>
    <div className="sa-line studio-tabs">
      {tabs.map(t=><button key={t} disabled={busy||dirty} className={'btn sm '+(tab===t?'primary':'ghost')} onClick={()=>switchTab(t)}>{t}</button>)}
      {busy && <span role="status">Работаем…</span>}
      {doc && <>
        {doc.book && <>
          <button className="btn ghost sm" disabled={busy||!undo.length} title="Отменить" onClick={()=>{
            setRedo([...redo,doc.book!]);change(undo.at(-1)!,false);setUndo(undo.slice(0,-1))
          }}>↶</button>
          <button className="btn ghost sm" disabled={busy||!redo.length} title="Повторить" onClick={()=>{
            setUndo([...undo,doc.book!]);change(redo.at(-1)!,false);setRedo(redo.slice(0,-1))
          }}>↷</button>
        </>}
        {dirty && <button className="btn ghost sm" disabled={busy} onClick={()=>{
          open();setUndo([]);setRedo([])
          if(tab==='Квесты') {
            if(doc.original===null) select('Моды')
            else void run(()=>reload(tab))
          }
        }}>Сбросить</button>}
        <button className="btn primary sm" disabled={busy||!dirty} onClick={save}>{dirty?'Сохранить •':'Сохранено'}</button>
      </>}
    </div>
    {!isTauri && tab!=='Creator Market' && <small>Демо в браузере · данные хранятся до перезагрузки страницы</small>}
    <fieldset disabled={busy}>
      {tab==='Creator Market' && <StudioOnline key={inst.id} inst={inst} project={{...project,description}}/>}
      {tab==='Помощник'&&<StudioAssistant key={id} inst={inst}
        onDescription={text=>void run(async()=>{
          await api.studioSave(id,{description:text})
          describe(text);toast('success','Описание сохранено. Для публикации пересоберите архив.')
        })}
        onChapter={chapters=>void run(async()=>{
          const entries=await api.studioFiles(id)
          const original=entries.some(f=>f.path===questPath)?await api.studioRead(id,questPath):null
          const previous=original===null?[]:readBook(original).chapters
          const text=JSON.stringify({format:1,chapters:[...previous,...chapters]},null,2)
          const book=readBook(text)
          focusChapter(chapters[0].id)
          open({path:questPath,original,text,book})
          select('Квесты')
          toast('info','Добавлено глав: '+chapters.length+'. Проверьте их и нажмите «Сохранить».')
        })}/>}
      {tab==='Моды' && <>
        <div className="sa-line">
          <button className="btn primary sm" disabled={!isTauri} onClick={()=>add('mods')}>+ Свои .jar</button>
          <button className="btn ghost sm" onClick={()=>check(true)}>Проверить сборку</button>
          <button className="btn ghost sm" disabled={!isTauri} onClick={()=>void run(async()=>setAudit(await api.studioAudit(id)))}>Отчёт о конфликтах</button>
          <button className="btn ghost sm" disabled={!isTauri} onClick={()=>void run(trial)}>Пробный запуск</button>
          <span className="muted">Установлено модов · {mods.length}</span>
        </div>
        <small>Пробный запуск создаст отдельную сборку «Тест» без миров. Она останется в библиотеке. Запускайте только доверенные моды.</small>
        {audit && <section className="sa-panel">
          <strong>Зависимости и конфликты · {audit.issues.length}</strong>
          {audit.issues.map((line,i)=><div key={i}>{line}</div>)}
          <details><summary>Лицензии из метаданных · {audit.licenses.length}</summary>
            {audit.licenses.map((line,i)=><div key={i}>{line}</div>)}</details>
          <small>Учитываются метаданные модов и объявленные вложенные JAR. Условия распространения проверяйте у авторов.</small>
          <button className="btn ghost sm" onClick={()=>void run(()=>navigator.clipboard.writeText([...audit.issues,...audit.licenses].join('\n')))}>Скопировать отчёт</button>
        </section>}
        {!audit && !!unknown.length && <details><summary>Лицензия неизвестна · {unknown.length}</summary>
          {unknown.map(m=><div key={m.filename}>{m.filename}</div>)}</details>}
        <InstalledList inst={inst} items={mods} reload={()=>void run(()=>reload(tab))}/>
        {repair && <RepairModal inst={inst} onClose={()=>{check(false);void run(()=>reload(tab))}}/>}
      </>}
      {tab==='Квесты' && <>
        <small>Сохранение меняет проект Hytpotchi. Для игры с установленным FTB Quests экспортируйте главу в SNBT.</small>
        {doc?.book ? <QuestEditor initialChapter={initialChapter} instanceId={id} files={files} book={doc.book} change={change} refresh={()=>reload('Файлы')}/> : !busy && <p>Проверьте {questPath} на вкладке «Файлы».</p>}
      </>}
      {tab==='Файлы' && <>
        <div className="sa-line">
          <input placeholder="Поиск по пути" value={query} onChange={e=>filter(e.target.value)}/>
          <select aria-label="Папка" value={folder} onChange={e=>choose(e.target.value)}>
            {['config','defaultconfigs','kubejs'].map(d=><option key={d}>{d}</option>)}
          </select>
          <button className="btn ghost sm" disabled={dirty||!isTauri} onClick={()=>add(folder)}>Импорт</button>
          <button className="btn ghost sm" disabled={dirty} onClick={()=>open({path:folder+'/new.json',original:null,text:'{}'})}>+ Файл</button>
        </div>
        <div className="sa-grid files">
          <aside className="sa-panel">
            {!files.length && <small>Файлов пока нет</small>}
            {files.filter(f=>f.path.toLowerCase().includes(query.toLowerCase())).map(f=><div className="sa-file" key={f.path}>
              <button disabled={!f.editable||dirty} className={doc?.path===f.path?'active':''} title={f.editable?f.path:'Только текст до 512 КБ'}
                onClick={()=>void run(async()=>{
                  const text=await api.studioRead(id,f.path)
                  open({path:f.path,original:text,text})
                })}>{f.path}<small>{Math.ceil(f.size/1024)} КБ</small></button>
              <ConfirmDelete label={f.path} disabled={dirty} onConfirm={()=>void run(async()=>{
                await api.studioDelete(id,f.path)
                if(doc?.path===f.path) open()
                await reload(tab)
              })}/>
            </div>)}
          </aside>
          <div className="sa-panel">
            {doc ? <>
              <input aria-label="Путь" readOnly={doc.original!==null} value={doc.path} onChange={e=>open({...doc,path:e.target.value})}/>
              <textarea aria-label="Текст файла" className="sa-code" spellCheck={false} value={doc.text} onChange={e=>open({...doc,text:e.target.value})}/>
            </> : <p>Выберите текстовый файл до 512 КБ или создайте новый в папке проекта.</p>}
          </div>
        </div>
      </>}
      {tab==='История' && <>
        <p>Хранятся три снимка модов, конфигов, квестов и настроек сборки. Каждый занимает место на диске. Миры и скриншоты остаются без изменений.</p>
        <div className="sa-line">
          <input aria-label="Версия" value={version} onChange={e=>setVersion(e.target.value)} placeholder="1.0.0"/>
          <input aria-label="Изменения" value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Что изменилось"/>
          <button className="btn primary sm" disabled={!version.trim()} onClick={()=>void run(async()=>{
            await api.studioSnapshot(id,version,notes)
            await reload(tab);toast('success','Версия сохранена')
          })}>Сохранить версию</button>
        </div>
        {!versions.length && !busy && <small>Здесь появятся сохранённые версии.</small>}
        {versions.map(v=><div className="sa-panel" key={v.id}>
          <div className="sa-line"><strong>v{v.version}</strong>{v.auto && <span className="tag">Автокопия</span>}
            <span>{new Date(v.createdAt).toLocaleString('ru-RU')} · Модов {v.mods} · Своих {v.own}</span>
            <button className="btn ghost sm" onClick={()=>ask(v)}>Восстановить</button>
          </div>{v.changelog}
        </div>)}
      </>}
    </fieldset>
    {restore && <Modal title={'Вернуть версию '+restore.version+'?'} onClose={()=>ask(undefined)}>
      <p>Моды и настройки будут заменены. Перед восстановлением сохраним текущее состояние в один из трёх слотов.</p>
      <button className="btn primary" onClick={()=>void run(async()=>{
        ask(undefined)
        try {
          await api.studioRestore(id,restore.id)
          const updated=(await api.studioList()).find(p=>p.instanceId===id)
          if(updated){setVersion(updated.version);setNotes(updated.changelog)}
          toast('success','Проект восстановлен')
        } finally {await reload(tab);await refresh()}
      })}>Восстановить</button>
    </Modal>}
  </div>
}
