import { useState } from 'react'
import { Downloads, useDownloads } from './Downloads'
import { Download, Images, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { Gallery } from './Gallery'
import { activeAccount, useStore, type Screen } from '../store'
import { loaderName } from '../lib/format'
import { useWallet } from './Wallet'
import { Avatar } from './Avatar'
import { InstanceArt } from './InstanceArt'
import { IconCompass, IconCrown, IconHome, IconPin, IconPlus, IconSearch, IconSettings, IconShield, IconShirt, IconStudio, IconUser, IconUsers, Logo } from './Icons'
import { openQuickSearch } from './QuickSearch'
import { LauncherHelp } from './LauncherHelp'
import type { Instance } from '../lib/types'

const NAV: { id: Screen; label: string; icon: typeof IconHome }[] = [
  { id: 'home', label: 'Главная', icon: IconHome },
  { id: 'content', label: 'Каталог', icon: IconCompass },
  { id: 'studio', label: 'Studio', icon: IconStudio },
  { id: 'friends', label: 'Друзья', icon: IconUsers },
  { id: 'skins', label: 'Скины', icon: IconShirt },
  { id: 'cosmetics', label: 'Магазин', icon: IconCrown },
  { id: 'accounts', label: 'Аккаунты', icon: IconUser },

  { id: 'settings', label: 'Настройки', icon: IconSettings },
  { id: 'admin', label: 'Админ', icon: IconShield },
]

export function Sidebar() {
  const [collapsed, collapse] = useState(() => localStorage.getItem('hyt.rail') !== '0')
  const [downloads, showDownloads] = useState(false)
  const pending = useDownloads(s=>s.pending.length)
  const [gallery, showGallery] = useState(false)
  const screen = useStore((s) => s.screen)
  const setScreen = useStore((s) => s.setScreen)
  const instances = useStore((s) => s.instances)
  const selectedId = useStore((s) => s.selectedId)
  const openInstance = useStore((s) => s.openInstance)
  const setModal = useStore((s) => s.setModal)
  const progress = useStore((s) => s.progress)
  const account = useStore(activeAccount)
  const wallet=useWallet(account?.kind==='microsoft'&&!account.hytpotchi?undefined:account?.id,true)
  const snapshot = useStore((s) => s.friends?.snapshot)
  const friendsBadge = (snapshot?.requests.length ?? 0) + (snapshot?.invites.length ?? 0) + Object.values(snapshot?.chat?.unread ?? {}).reduce((a, b) => a + b, 0)
  const onlineFriends = snapshot?.friends.filter((f) => f.online).length ?? 0
  const isAdmin = useStore((s) => !!s.admin)
  const adminUnread = useStore((s) => (s.admin?.unread ?? 0) + (s.admin?.review ?? 0))

  // Hytpotchi 3: слева узкая рейка разделов (иконка и подпись), рядом — панель сборок
  return (
    <aside className="sidebar">
      <div className="rail">
        <button className="rail-logo" onClick={() => setScreen('home')} title="Hytpotchi — главная" aria-label="Hytpotchi — главная">
          <Logo size={34} />
        </button>
        <nav className="nav">
          {NAV.filter((n) => n.id !== 'admin' || isAdmin).map(({ id, label, icon: Icon }, i) => (
            <button
              key={id}
              className={`nav-item ${screen === id || (id==='cosmetics'&&screen==='plus') ? 'on' : ''}`}
              onClick={() => setScreen(id)}
              title={`${label}${i < 10 ? ` · Ctrl+${(i + 1) % 10}` : ''}`}
            >
              <span className="nav-icon">
                <Icon size={20} />
                {id === 'friends' && friendsBadge > 0 && <span className="nav-badge">{friendsBadge}</span>}
                {id === 'friends' && friendsBadge === 0 && onlineFriends > 0 && <span className="nav-online">{onlineFriends}</span>}
                {id === 'admin' && adminUnread > 0 && <span className="nav-badge">{adminUnread}</span>}
              </span>
              <span className="nav-label">
                {label}
              </span>
            </button>
          ))}
        </nav>
        <button className="icon-btn" title="Загрузки" aria-label="Загрузки" onClick={()=>showDownloads(true)}><Download size={18}/>{pending || null}</button>
        <button className="icon-btn" title="Галерея всех сборок" aria-label="Галерея всех сборок" onClick={() => showGallery(true)}><Images size={18}/></button>
        <button className="icon-btn" title={collapsed?'Показать сборки':'Свернуть панель сборок'} aria-label="Панель сборок" aria-expanded={!collapsed} onClick={() => {
          localStorage.setItem('hyt.rail', collapsed ? '0' : '1')
          collapse(!collapsed)
        }}>{collapsed?<PanelLeftOpen size={18}/>:<PanelLeftClose size={18}/>}</button>
        <button
          className={`rail-account ${screen === 'accounts' ? 'on' : ''}`}
          onClick={() => setScreen('accounts')}
          title={account ? `${account.username} · ${account.kind === 'microsoft' ? 'Microsoft' : 'Hytpotchi'}` : 'Нажмите, чтобы войти'}
          aria-label={account ? `Аккаунт ${account.username}` : 'Войти в аккаунт'}
        >
          <Avatar account={account} size={38} />
        </button>
        {wallet.panel}
      </div>

      {downloads && <Downloads close={()=>showDownloads(false)}/>}
      {gallery && <Gallery onClose={() => showGallery(false)}/>}
      <div className="side-panel" style={collapsed ? {display:'none'} : undefined}>
        <button className="side-search" onClick={openQuickSearch} title="Быстрый поиск">
          <IconSearch size={15} />
          <span>Поиск</span>
          <kbd>Ctrl K</kbd>
        </button>
        <LauncherHelp key={account?.id??'guest'}/>
        <div className="side-section">
          <div className="side-heading">
            <span>Мои сборки</span>
            <button className="icon-btn sm" onClick={() => setModal({ type: 'create' })} aria-label="Новая сборка">
              <IconPlus size={14} />
            </button>
          </div>
          <div className="side-list">
            {groupInstances(instances).map(([group, list], i) => (
              <div key={i} className="side-group">
                {group && <div className="side-group-title">{group}</div>}
                {list.map((inst) => {
                  const busy = !!progress[inst.id]
                  return (
                    <button
                      key={inst.id}
                      className={`side-instance ${inst.id === selectedId && screen === 'instance' ? 'on' : ''}`}
                      onClick={() => openInstance(inst.id)}
                      title={`${inst.name} · ${loaderName(inst.loader)} ${inst.gameVersion}`}
                    >
                      <span className="side-thumb">
                        <InstanceArt inst={inst} cols={10} rows={10} />
                        {inst.running && <span className="side-live" />}
                      </span>
                      <span className="side-instance-text">
                        <span className="side-instance-name">{inst.pinned && <IconPin size={11} />}{inst.name}</span>
                        <span className="side-instance-sub">{inst.running ? 'в игре' : `${loaderName(inst.loader)} ${inst.gameVersion}`}</span>
                      </span>
                      {busy && !inst.running && <span className="spinner xs" />}
                    </button>
                  )
                })}
              </div>
            ))}
            {instances.length === 0 && (
              <button className="side-create" onClick={() => setModal({ type: 'create' })}>
                <IconPlus size={14} /> Создать первую сборку
              </button>
            )}
          </div>
        </div>
        <button className="side-new" onClick={() => setModal({ type: 'create' })}>
          <IconPlus size={15} /> Новая сборка
        </button>
      </div>
    </aside>
  )
}

/** Сборки по группам: сначала закреплённые, затем без группы, затем группы по алфавиту */
export function groupInstances(instances: Instance[]): [string, Instance[]][] {
  const map = new Map<string, Instance[]>()
  const pinned = instances.filter((i) => i.pinned)
  for (const inst of instances) {
    if (inst.pinned) continue
    const key = inst.group ?? ''
    map.set(key, [...(map.get(key) ?? []), inst])
  }
  const groups = [...map.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b, 'ru')))
  if (!pinned.length) return groups
  return [['Закреплённые', pinned], ...groups.map(([name, list]): [string, Instance[]] => [name || 'Остальные', list])]
}
