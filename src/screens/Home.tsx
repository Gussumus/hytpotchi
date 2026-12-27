import { useEffect, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { Announcement } from '../components/CrashReport'
import { HolidayBanner } from '../components/HolidayBanner'
import { api, openExternal } from '../lib/ipc'
import { formatDate, formatPlaytime, greeting, loaderName, timeAgo } from '../lib/format'
import type { Instance, NewsItem } from '../lib/types'
import { Cover } from '../components/Cover'
import { InstanceArt } from '../components/InstanceArt'
import { PlayButton } from '../components/PlayButton'
import { IconArrowRight, IconClock, IconDownload, IconFolder, IconPackage, IconPlay, IconPlus, IconUpload } from '../components/Icons'
import { groupInstances } from '../components/Sidebar'
import { PartnerServers } from '../components/PartnerServers'
import { Picks } from '../components/Picks'
import { PollCard } from '../components/PollCard'
import { UpcomingEvents } from '../components/UpcomingEvents'

import { supportsWorldLaunch } from '../lib/worlds'

import {ChevronLeft,ChevronRight,Pin,Search,SlidersHorizontal} from 'lucide-react'
function Continue({ inst,index,count,move,pinned,pin }: { inst: Instance;index:number;count:number;move:(step:number)=>void;pinned:boolean;pin:()=>void }) {
  const openInstance = useStore((s) => s.openInstance)
  const launch = useStore(s => s.launch)
  const busy = useStore(s => !!s.progress[inst.id])
  const [last, setLast] = useState('')
  useEffect(() => {
    let current = true
    setLast('')
    if (!inst.running && supportsWorldLaunch(inst.gameVersion)) {
      api.recentWorld(inst.id).then(folder => { if (current) setLast(folder ?? '') }).catch(() => {})
    }
    return () => { current = false }
  }, [inst.id, inst.running])
  const accent = inst.accent ?? '#3ddc84'
  return (
    <section className="hero continue" style={{ ['--accent' as string]: accent }}>
      <div className="hero-art">
        <InstanceArt inst={inst} cols={60} rows={22} />
      </div>
      <div className="hero-shade" />
      {count>1&&<div className="lobby-cycle">
        <button aria-pressed={pinned} aria-label={pinned?'Открепить сборку':'Закрепить на главной'} title={pinned?'Открепить сборку':'Закрепить на главной'} onClick={pin}><Pin size={16}/></button>
        <button aria-label="Предыдущая сборка" onClick={()=>move(-1)}><ChevronLeft size={17}/></button>
        <span>{index+1} / {count}</span>
        <button aria-label="Следующая сборка" onClick={()=>move(1)}><ChevronRight size={17}/></button>
      </div>}
      <div className="hero-content">
        <span className="eyebrow">{inst.lastPlayed ? 'Продолжить игру' : 'Готово к запуску'}</span>
        <h1>{inst.name}</h1>
        <div className="hero-meta">
          <span className="tag strong">{loaderName(inst.loader)}</span>
          <span>Minecraft {inst.gameVersion}</span>
          <span>
            <IconClock size={14} /> {formatPlaytime(inst.playtimeSecs)}
          </span>
        </div>
        <div className="hero-actions">
          <PlayButton inst={inst} />
          {last && !inst.running && <button className="glass-btn wide world-quick" disabled={busy} title={last}
            onClick={() => launch(inst.id, undefined, last)}><IconPlay size={15}/> <span>Войти в {last}</span></button>}
          <button className="glass-btn wide" onClick={() => openInstance(inst.id)}>
            Открыть сборку <IconArrowRight size={16} />
          </button>
        </div>
      </div>
    </section>
  )
}

function InstanceCard({ inst }: { inst: Instance }) {
  const openInstance = useStore((s) => s.openInstance)
  const launch = useStore((s) => s.launch)
  const progress = useStore((s) => s.progress[inst.id])
  const accent = inst.accent ?? '#3ddc84'

  return (
    <div className="card" style={{ ['--accent' as string]: accent }}>
      <button className="card-main" onClick={() => openInstance(inst.id)}>
        <div className="card-art">
          <InstanceArt inst={inst} />
          {inst.running && <span className="card-live">в игре</span>}
        </div>
        <div className="card-text">
          <strong>{inst.name}</strong>
          <span>
            {loaderName(inst.loader)} · {inst.gameVersion}
          </span>
          <span className="card-sub">{inst.lastPlayed ? timeAgo(inst.lastPlayed) : 'ещё не запускали'}</span>
        </div>
      </button>
      <button
        className="card-play"
        disabled={!!progress || inst.running}
        onClick={() => launch(inst.id)}
        aria-label={`Играть в ${inst.name}`}
      >
        {progress ? <span className="spinner xs dark" /> : <IconPlay size={16} />}
      </button>
    </div>
  )
}

function News() {
  const [news, setNews] = useState<NewsItem[] | null>(null)
  useEffect(() => {
    api.news().then(setNews).catch(() => setNews([]))
  }, [])
  if (news && news.length === 0) return null
  return (
    <>
      <div className="section-head">
        <h2>Новое в Minecraft</h2>
      </div>
      <div className="news-row">
        {(news ?? Array.from({ length: 4 }, () => null)).slice(0, 6).map((n, i) =>
          n ? (
            <button key={n.version} className="news-card" onClick={() => openExternal(n.url)}>
              <div className="news-img">
                {n.image ? <img src={n.image} alt="" loading="lazy" /> : <Cover seed={n.version} accent="#4f8cff" />}
                <span className={`news-kind ${n.kind}`}>{n.kind === 'release' ? 'Релиз' : 'Снапшот'}</span>
              </div>
              <div className="news-text">
                <strong>{n.title}</strong>
                <span>{formatDate(n.date)}</span>
              </div>
            </button>
          ) : (
            <div key={i} className="news-card skeleton" />
          ),
        )}
      </div>
    </>
  )
}

function Welcome() {
  const setModal = useStore((s) => s.setModal)
  const setScreen = useStore((s) => s.setScreen)
  return (
    <section className="welcome">
      <div className="welcome-art">
        <Cover seed="hytpotchi-welcome" accent="#3ddc84" cols={60} rows={26} />
      </div>
      <div className="welcome-text">
        <h1>Добро пожаловать в Hytpotchi</h1>
        <p>
          Создайте сборку на Vanilla, Fabric, Forge, NeoForge или Quilt, либо поставьте готовый модпак. Игра, моды и
          нужная Java скачаются сами.
        </p>
        <div className="row">
          <button className="play-btn" onClick={() => setModal({ type: 'create' })}>
            <IconPlus size={18} /> Создать сборку
          </button>
          <button className="glass-btn wide" onClick={() => setScreen('content')}>
            <IconPackage size={17} /> Модпаки
          </button>
        </div>
      </div>
    </section>
  )
}

const sections = {polls:'Опросы', events:'События', picks:'Подборки', servers:'Серверы', news:'Новости Minecraft'}
export function Home() {
  const [hidden, hide] = useState(() => (localStorage.getItem('hyt.home.hidden') ?? '').split(',').filter(Boolean))
  const [pinned, pin] = useState(() => localStorage.getItem('hyt.home.pin') ?? '')
  const [highlight,showPack]=useState('')
  const [filter,search]=useState('')
  const [customize, customizeHome] = useState(false)
  const instances = useStore((s) => s.instances)
  const loaded = useStore((s) => s.loaded)
  const account = useStore(activeAccount)
  const setModal = useStore((s) => s.setModal)
  const toast = useStore((s) => s.toast)
  const refresh = useStore((s) => s.refreshInstances)
  const openInstance = useStore((s) => s.openInstance)
  const setPack = useStore((s) => s.setPack)
  const system = useStore((s) => s.system)

  if (!loaded) {
    return (
      <div className="screen center-fill">
        <span className="spinner" />
      </div>
    )
  }

  const matches=instances.filter(i=>[i.name,i.gameVersion,loaderName(i.loader)].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  const recent = instances.find(i=>i.id===highlight)??instances.find(i => i.id === pinned) ?? [...instances].sort((a, b) => (b.lastPlayed ?? b.createdAt).localeCompare(a.lastPlayed ?? a.createdAt))[0]

  const memory = system?.recommendedMemoryMb ?? 6144

  async function runImport(action: () => Promise<Instance | null>) {
    try {
      const inst = await action()
      setPack(null)
      if (inst) {
        await refresh()
        openInstance(inst.id)
        toast('success', `Сборка «${inst.name}» импортирована`)
      }
    } catch (e) {
      setPack(null)
      toast('error', (e as Error).message)
    }
  }

  return (
    <div className="screen home310">
      <div className="page-head">
        <div>
          <h1>
            {greeting()}
            {account ? `, ${account.username}` : ''}
          </h1>
          <button className="home-custom" aria-expanded={customize} onClick={()=>customizeHome(!customize)}><SlidersHorizontal size={13}/> Настроить главную</button>
        </div>
        <div className="row">
          <button className="btn ghost" onClick={() => runImport(() => api.mrpackImport('#ff7a59', memory))}>
            <IconUpload size={16} /> Импорт .mrpack
          </button>
          <button className="btn ghost" onClick={() => runImport(() => api.importInstance('#4f8cff', memory))}>
            <IconFolder size={16} /> Из другого лаунчера
          </button>
          <button className="btn ghost" onClick={() => setModal({ type: 'code' })} title="Поставить сборку, которой поделился друг">
            <IconDownload size={16} /> По коду
          </button>
          <button className="btn primary" onClick={() => setModal({ type: 'create' })}>
            <IconPlus size={16} /> Новая сборка
          </button>
        </div>
      </div>

      {customize && <div className="home-options">
        <select aria-label="Главная сборка" value={instances.some(i=>i.id===pinned)?pinned:''} onChange={e=>{showPack('');pin(e.target.value);localStorage.setItem('hyt.home.pin',e.target.value)}}>
          <option value="">Последняя сборка</option>
          {instances.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
        {Object.entries(sections).map(([key,title])=><label key={key}>
          <input type="checkbox" checked={!hidden.includes(key)} onChange={()=>{
            const next=hidden.includes(key)?hidden.filter(x=>x!==key):[...hidden,key]
            hide(next)
            localStorage.setItem('hyt.home.hidden',next.join(','))
          }}/> {title}
        </label>)}
      </div>}
      {recent ? <Continue key={recent.id} inst={recent} index={instances.indexOf(recent)} count={instances.length}
        move={step=>showPack(instances[(instances.indexOf(recent)+step+instances.length)%instances.length].id)}
        pinned={recent.id===pinned} pin={()=>{
          const next=pinned===recent.id?'':recent.id
          pin(next);localStorage.setItem('hyt.home.pin',next)
          toast('success',next?'Сборка закреплена на главной':'Закрепление снято')
        }}/> : <Welcome />}
      <div className="home-notes">
        <Announcement />
        <HolidayBanner />
      </div>

      {!hidden.includes('polls') && <PollCard />}
      {!hidden.includes('events') && <UpcomingEvents />}

      {instances.length > 0 && (
        <>
          <div className="section-head">
            <h2>Ваши сборки</h2>
            <span className="muted">{matches.length}</span>
            <label className="lobby-search"><Search size={15}/><input type="search" placeholder="Название, версия или загрузчик" aria-label="Поиск сборок" value={filter} onChange={e=>search(e.target.value)}/></label>
          </div>
          {!matches.length&&<div className="group-block"><div className="lobby-empty">Сборки не найдены <button className="btn ghost sm" onClick={()=>search('')}>Сбросить поиск</button></div></div>}
          {groupInstances(matches).map(([group, list], gi, all) => (
            <div key={gi} className="group-block">
              {group && <h3 className="group-title">{group}</h3>}
              <div className="grid">
                {list.map((i) => (
                  <InstanceCard key={i.id} inst={i} />
                ))}
                {gi === all.length - 1 && (
                  <button className="card card-new" onClick={() => setModal({ type: 'create' })}>
                    <span className="card-new-icon">
                      <IconPlus size={22} />
                    </span>
                    <strong>Новая сборка</strong>
                    <span>Vanilla, Fabric, Forge, NeoForge, Quilt</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </>
      )}

      {!hidden.includes('picks') && <Picks />}

      {!hidden.includes('servers') && <PartnerServers />}

      {!hidden.includes('news') && <News />}
    </div>
  )
}
