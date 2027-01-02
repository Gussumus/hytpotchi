import { useCallback, useEffect, useState } from 'react'
import { selectedInstance, useStore } from '../store'
import { api, fileSrc, isTauri } from '../lib/ipc'
import { formatMemory, formatPlaytime, formatSize, guessJava, loaderName, timeAgo } from '../lib/format'
import type { Instance as InstanceT, Screenshot, WorldInfo } from '../lib/types'
import { InstanceArt } from '../components/InstanceArt'
import { PlayButton } from '../components/PlayButton'
import { ShadersModal } from '../components/Shaders'
import { ShareUpdate } from '../components/ShareUpdate'
import { CrashReport } from '../components/CrashReport'
import { CrashExplain } from '../components/CrashExplain'
import { HealerIcon } from '../components/HealerStatus'
import { RepairModal, SpeedupModal } from '../components/InstanceTools'
import { Console } from '../components/Console'
import { InstalledList } from './Content'
import { ServersTab, UpdatesPanel } from '../components/InstanceExtras'
import { compressShot } from '../lib/shotcompress'
import {
  IconArchive,
  IconClock,
  IconCoffee,
  IconFolder,
  IconGlobe,
  IconImage,
  IconPin,
  IconPuzzle,
  IconSearch,
  IconServer,
  IconShare,
  IconSliders,
  IconSun,
  IconTerminal,
  IconToProfile,
  IconTrash,
  IconZap,
} from '../components/Icons'

function Hero({ inst }: { inst: InstanceT }) {
  const setModal = useStore((s) => s.setModal)
  const error = useStore((s) => s.errors[inst.id])
  const crashed = useStore((s) => s.crashes[inst.id])
  const accent = inst.accent ?? '#3ddc84'
  const java = guessJava(inst.gameVersion)
  let times:number[] = []
  try {
    times = JSON.parse(localStorage.getItem('hyt.preparation.'+inst.id) ?? '[]').filter(Number.isFinite)
  } catch { /* первое открытие */ }
  const toast = useStore((s) => s.toast)
  const refresh = useStore((s) => s.refreshInstances)
  const [tool, setTool] = useState<'speed' | 'repair' | 'shaders' | null>(null)

  return (
    <section className="hero" style={{ ['--accent' as string]: accent }}>
      <div className="hero-art">
        <InstanceArt inst={inst} cols={60} rows={22} />
      </div>
      <div className="hero-shade" />
      <div className="hero-content">
        <div className="hero-tags">
          <span className="tag strong">
            {loaderName(inst.loader)}
            {inst.loaderVersion ? ` ${inst.loaderVersion}` : ''}
          </span>
          <span className="tag">Minecraft {inst.gameVersion}</span>
          <span className="tag">
            <IconCoffee size={13} /> Java {java ?? 'авто'}
          </span>
          <span className="tag">{formatMemory(inst.memoryMb)}</span>
        </div>
        <h1>{inst.name}</h1>
        <div className="hero-meta">
          <span>
            <IconClock size={14} /> {formatPlaytime(inst.playtimeSecs)}
          </span>
          <span>Последний запуск: {timeAgo(inst.lastPlayed)}</span>
          {!!times.length && <span title="До старта процесса Java, включая загрузку файлов">
            Подготовка {times[0]} с{times.length>1 ? ' · в среднем '+(times.reduce((a,b)=>a+b,0)/times.length).toFixed(1)+' с' : ''}
          </span>}
        </div>
        {crashed ? (
          <CrashExplain inst={inst} onRepair={() => setTool('repair')} />
        ) : (
          error && <div className="hero-error">{error}</div>
        )}
        <CrashReport instanceId={inst.id} />
        <ShareUpdate inst={inst} />
        <div className="hero-actions">
          <PlayButton inst={inst} />
          <button className="glass-btn" onClick={() => setModal({ type: 'edit', id: inst.id })} title="Настройки сборки">
            <IconSliders size={18} />
          </button>
          <button className="glass-btn" onClick={() => api.instanceOpenFolder(inst.id)} title="Открыть папку игры">
            <IconFolder size={18} />
          </button>
          <button
            className={`glass-btn ${inst.pinned ? 'on' : ''}`}
            aria-pressed={!!inst.pinned}
            title={inst.pinned ? 'Открепить' : 'Закрепить наверху списка'}
            aria-label={inst.pinned ? 'Открепить сборку' : 'Закрепить сборку наверху списка'}
            onClick={() => api.instanceUpdate(inst.id, { pinned: !inst.pinned }).then(refresh).catch((e) => toast('error', (e as Error).message))}
          >
            <IconPin size={18} />
          </button>
          <button className="glass-btn wide" onClick={() => setModal({ type: 'share', id: inst.id })} title="Дать другу код этой сборки">
            <IconShare size={17} /> Поделиться
          </button>
          <button className="glass-btn wide" onClick={() => setTool('speed')} title="Поставить моды оптимизации и подобрать память">
            <IconZap size={17} /> Ускорить
          </button>
          <button className="glass-btn wide" onClick={() => setTool('shaders')} title="Поставить и включить шейдеры одной кнопкой">
            <IconSun size={17} /> Шейдеры
          </button>
          <button className="glass-btn wide" onClick={() => setTool('repair')} title="Проверить файлы игры, Java, моды и настройки">
            <HealerIcon size={20} /> Починить
          </button>
        </div>
      </div>
      {tool === 'speed' && <SpeedupModal inst={inst} onClose={() => setTool(null)} />}
      {tool === 'shaders' && <ShadersModal inst={inst} onClose={() => setTool(null)} />}
      {tool === 'repair' && <RepairModal inst={inst} onClose={() => setTool(null)} />}
    </section>
  )
}

import { useLocalContent } from '../lib/useLocalContent'

function ModWarnings({id}:{id:string}) {
  const [issues,setIssues]=useState<string[]|null>([])
  const [retry,setRetry]=useState(0)
  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>{
      api.modConflicts(id).then(list=>{if(active)setIssues(list)})
        .catch(()=>{if(active)setIssues(null)})
    },350)
    return ()=>{active=false;clearTimeout(timer)}
  },[id,retry])
  if(issues===null)return <button className="btn ghost sm" onClick={()=>{setIssues([]);setRetry(v=>v+1)}}>Повторить проверку модов</button>
  if(!issues.length)return null
  return <details className="mod-warnings">
    <summary>Возможные конфликты модов · {issues.length}</summary>
    <ul>{issues.map((message,i)=><li key={i}>{message}</li>)}</ul>
  </details>
}

function ModsTab({ inst }: { inst: InstanceT }) {
  const setScreen = useStore((s) => s.setScreen)
  const {items,reload,key}=useLocalContent(inst.id)

  return (
    <>
      <div className="tab-toolbar">
        <span className="muted">
          {items ? `${items.filter((i) => i.enabled).length} включено из ${items.length}` : 'Загрузка…'}
        </span>
        <div className="row">
          <button className="btn ghost sm" onClick={() => api.openSubfolder(inst.id, 'mods')}>
            <IconFolder size={14} /> Папка
          </button>
          <button className="btn primary sm" onClick={() => setScreen('content')}>
            <IconSearch size={14} /> Найти моды
          </button>
        </div>
      </div>
      {items?.some(item=>item.enabled)&&<ModWarnings key={'warnings-'+key} id={inst.id}/>}
      <UpdatesPanel key={key} inst={inst} onUpdated={reload} />
      {items && <InstalledList key={inst.id} inst={inst} items={items} reload={reload} />}
    </>
  )
}

import { archiveTitle, supportsWorldLaunch } from '../lib/worlds'

function WorldsTab({ inst }: { inst: InstanceT }) {
  const toast = useStore((s) => s.toast)
  const launch = useStore(s => s.launch)
  const preparing = useStore(s => !!s.progress[inst.id])
  const [archives, setArchives] = useState<string[]>([])
  const [worlds, setWorlds] = useState<WorldInfo[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const locked = !!inst.running || preparing || busy !== null
  const reload = useCallback(() => {
    api.worldArchives(inst.id).then(setArchives).catch(e => toast('error', String(e)))
    api.worlds(inst.id).then(setWorlds).catch(() => setWorlds([]))
  }, [inst.id])
  useEffect(() => reload(), [reload])

  async function backup(folder: string) {
    setBusy(folder)
    try {
      await api.worldBackup(inst.id, folder)
      reload()
      toast('success', `Копия мира «${folder}» сохранена`, {
        label: 'Открыть',
        run: () => api.openSubfolder(inst.id, 'backups'),
      })
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  async function remove(folder: string) {
    setBusy('delete:'+folder)
    try {
      await api.worldDelete(inst.id, folder)
      setConfirm(null)
      reload()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {setBusy(null)}
  }

  return (
    <>
      <div className="tab-toolbar">
        <span className="muted">{worlds ? `${worlds.length} миров` : 'Загрузка…'}</span>
        <div className="row">
          <button className="btn ghost sm" onClick={() => api.openSubfolder(inst.id, 'backups')}>
            <IconArchive size={14} /> Резервные копии
          </button>
          <button className="btn ghost sm" onClick={() => api.openSubfolder(inst.id, 'saves')}>
            <IconFolder size={14} /> Папка миров
          </button>
        </div>
      </div>
      {archives.length > 0 && <details className="restore-list">
        <summary>Восстановить мир из копии · {archives.length}</summary>
        <p>Появится отдельный мир в папке Recovered. Оригинал сохранится. Название в игре может совпадать.</p>
        {archives.map(file => <div key={file} className="world">
          <span style={{flex:1,overflowWrap:'anywhere'}} title={file}>{archiveTitle(file)}</span>
          <button className="btn ghost sm" disabled={locked} onClick={async () => {
            if (!window.confirm('Восстановить ' + archiveTitle(file) + ' в отдельную папку?')) return
            setBusy('restore:' + file)
            try {
              const name = await api.worldRestore(inst.id, file)
              toast('success', 'Мир восстановлен в ' + name)
              reload()
            } catch (e) { toast('error', String(e)) } finally { setBusy(null) }
          }}>{busy === 'restore:' + file ? 'Распаковка…' : 'Восстановить копию'}</button>
        </div>)}
      </details>}
      {worlds?.length === 0 && (
        <div className="empty-state small">
          <IconGlobe size={30} />
          <p className="muted">Миров пока нет — создайте его в игре</p>
        </div>
      )}
      <div className="world-list">
        {worlds?.map((w) => (
          <div key={w.folder} className="world">
            {w.icon ? <img className="world-icon" src={w.icon} alt="" /> : <div className="world-icon placeholder"><IconGlobe size={20} /></div>}
            <div className="project-text">
              <strong>{w.folder}</strong>
              <span className="muted small">
                {timeAgo(w.lastPlayed)} · {formatSize(w.size)}
              </span>
            </div>
            {confirm !== w.folder && supportsWorldLaunch(inst.gameVersion) && <button className="btn primary sm" disabled={inst.running || preparing || !!busy} onClick={() => launch(inst.id, undefined, w.folder)}>Играть</button>}
            {confirm === w.folder ? (
              <>
                <span className="danger-text small">Удалить навсегда?</span>
                <button className="btn danger sm" disabled={locked} onClick={() => remove(w.folder)}>
                  Удалить
                </button>
                <button className="btn ghost sm" onClick={() => setConfirm(null)}>
                  Нет
                </button>
              </>
            ) : (
              <>
                <button className="btn ghost sm" disabled={locked} onClick={() => backup(w.folder)}>
                  {busy === w.folder ? <span className="spinner xs" /> : <IconArchive size={14} />} Копия
                </button>
                <button
                  className="icon-btn danger"
                  disabled={locked}
                  onClick={() => setConfirm(w.folder)}
                  aria-label={`Удалить ${w.folder}`}
                >
                  <IconTrash size={15} />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </>
  )
}

function Shot({ shot, onOpen, onProfile, sending }: { shot: Screenshot; onOpen: () => void; onProfile: () => void; sending: boolean }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    fileSrc(shot.path).then(setSrc)
  }, [shot.path])
  return (
    <div className="shot-wrap">
      <button className="shot" onClick={onOpen} title={shot.name}>
        {src ? <img src={src} alt={shot.name} loading="lazy" /> : <div className="shot-ph" />}
      </button>
      <button className="btn sm shot-to-profile" disabled={sending} onClick={onProfile} title="Показать друзьям в профиле">
        {sending ? <span className="spinner xs" /> : <IconToProfile size={13} />} В профиль
      </button>
    </div>
  )
}

function ScreenshotsTab({ inst }: { inst: InstanceT }) {
  const [shots, setShots] = useState<Screenshot[] | null>(null)
  const [sending, setSending] = useState<string | null>(null)
  const toast = useStore((s) => s.toast)

  /** «В профиль» (ROADMAP 28): сжать в окне и отправить кусками */
  const toProfile = async (shot: Screenshot) => {
    setSending(shot.path)
    try {
      const { image, thumb, w, h } = await compressShot(await api.profileShotSource(inst.id, shot.name))
      const list = await api.profileShotUpload(image, thumb, w, h)
      toast('success', `Скриншот в профиле — его видят друзья (${list.length} из 12)`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSending(null)
    }
  }
  useEffect(() => {
    api.screenshots(inst.id).then(setShots).catch(() => setShots([]))
  }, [inst.id])

  return (
    <>
      <div className="tab-toolbar">
        <span className="muted">{shots ? `${shots.length} скриншотов · F2 в игре` : 'Загрузка…'}</span>
        <button className="btn ghost sm" onClick={() => api.openSubfolder(inst.id, 'screenshots')}>
          <IconFolder size={14} /> Папка
        </button>
      </div>
      {shots?.length === 0 && (
        <div className="empty-state small">
          <IconImage size={30} />
          <p className="muted">Нажмите F2 в игре, чтобы сделать скриншот</p>
        </div>
      )}
      {!isTauri && shots?.length === 0 ? null : (
        <div className="shots">
          {shots?.map((s) => (
            <Shot key={s.path} shot={s} onOpen={() => api.openFile(s.path)} onProfile={() => toProfile(s)} sending={sending === s.path} />
          ))}
        </div>
      )}
    </>
  )
}

const TABS = [
  { id: 'mods', label: 'Моды', icon: IconPuzzle },
  { id: 'worlds', label: 'Миры', icon: IconGlobe },
  { id: 'servers', label: 'Серверы', icon: IconServer },
  { id: 'screenshots', label: 'Скриншоты', icon: IconImage },
  { id: 'console', label: 'Консоль', icon: IconTerminal },
]

export function InstanceScreen() {
  const inst = useStore(selectedInstance)
  const tab = useStore((s) => s.instanceTab)
  const setTab = useStore((s) => s.setInstanceTab)
  const hasLogs = useStore((s) => (inst ? (s.logs[inst.id]?.length ?? 0) > 0 : false))

  if (!inst) return null
  return (
    <div className="screen">
      <Hero inst={inst} />
      <div className="tabs sticky">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            <Icon size={15} /> {label}
            {id === 'console' && hasLogs && inst.running && <span className="live-dot" />}
          </button>
        ))}
      </div>
      <div className="tab-body" key={`${inst.id}-${tab}`}>
        {tab === 'mods' && <ModsTab key={inst.id} inst={inst} />}
        {tab === 'worlds' && <WorldsTab key={inst.id} inst={inst} />}
        {tab === 'servers' && <ServersTab inst={inst} />}
        {tab === 'screenshots' && <ScreenshotsTab inst={inst} />}
        {tab === 'console' && <Console inst={inst} />}
      </div>
    </div>
  )
}
