import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { StudioOnline } from '../components/StudioOnline'
import { Pin, PinOff, ChevronUp, ListFilter, LayoutGrid } from 'lucide-react'
import '../styles-console.css'
import { activeAccount, rememberTab, savedTab, useStore, type AdminRole } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef } from '../lib/types'
import { CosmeticsAdmin } from '../components/CosmeticsAdmin'
import { ItemsStateAdmin } from '../components/ItemsStateAdmin'
import { PollsAdmin } from '../components/PollsAdmin'
import { ShopScheduleAdmin } from '../components/ShopScheduleAdmin'
import { HolidayAdmin } from '../components/HolidayAdmin'
import { ReferralAdmin } from '../components/ReferralAdmin'
import { ServerAdmin } from '../components/ServerAdmin'
import { JournalAdmin } from '../components/JournalAdmin'
import { TelegramAdmin } from '../components/TelegramAdmin'
import { RatingsAdmin } from '../components/RatingsAdmin'
import { ShotsAdmin } from '../components/ShotsAdmin'
import { ModerationAdmin } from '../components/ModerationAdmin'
import { ProfileAdmin } from '../components/ProfileAdmin'
import { CoinsAdmin } from '../components/CoinsAdmin'
import { MoneyAdmin } from '../components/MoneyAdmin'
import { PartnerAdmin, ServersAdmin } from '../components/ServersAdmin'
import { PicksAdmin } from '../components/PicksAdmin'
import { AnnounceQueue, EventsAdmin, GiftAll } from '../components/EventsAdmin'
import { ThemesAdmin } from '../components/ThemesAdmin'
import { MyMakerEarnings, PayeesPanel, PayoutsTab } from '../components/PayoutsAdmin'
import { PlusAdmin } from '../components/PlusAdmin'
import { RefundBox, STATUS, STATUS_CLS, type AdminPayment } from '../components/RefundBox'
import { PromoAdmin, SmmAdmin } from '../components/SmmAdmin'
// Конвертер моделей тяжёлый (glTF + упрощение сетки) — грузим, только когда открыли вкладку
const ModelsAdmin = lazy(() => import('../components/ModelsAdmin').then((m) => ({ default: m.ModelsAdmin })))
import { Thread, type SupportThread } from '../components/Support'
import { OrdersAdmin } from '../components/OrdersAdmin'
import { PageHead } from '../components/PageHead'
import { BadgeMark, PlayerBadgesAdmin } from '../components/Badges'
import { isPlusNick, useMainBadges, type PlayerBadges } from '../lib/badges'
import { Avatar, ConfirmButton, Empty, Failed, Loading, NickSearch, PanelHead, RefreshButton } from '../components/AdminUi'
import {
  IconAlert,
  IconBug,
  IconChart,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconCopy,
  IconCrown,
  IconHome,
  IconInbox,
  IconMegaphone,
  IconImage,
  IconMessage,
  IconPencil,
  IconPackage,
  IconPercent,
  IconReceipt,
  IconPlus,
  IconSearch,
  IconServer,
  IconSend,
  IconShield,
  IconShirt,
  IconTrash,
  IconUsers,
  IconX,
  IconStar,
  IconWallet,
} from '../components/Icons'

type Tab =
  | 'creator'
  | 'overview'
  | 'support'
  | 'stats'
  | 'sales'
  | 'models'
  | 'smm'
  | 'promo'
  | 'players'
  | 'crashes'
  | 'admins'
  | 'announce'
  | 'server'
  | 'journal'
  | 'telegram'
  | 'moderation'
  | 'profiles'
  | 'coins'
  | 'money'
  | 'servers'
  | 'events'
  | 'themes'
  | 'plus'
  | 'payouts'
  | 'partner'
  | 'orders'
  | 'picks'

/** Разделы, сгруппированные по смыслу, — в боковом меню админки */
const GROUPS: { title: string; tabs: { id: Tab; label: string; icon: ReactNode }[] }[] = [
  {
    title: 'Игроки',
    tabs: [
      { id: 'support', label: 'Поддержка', icon: <IconMessage size={15} /> },
      { id:'profiles', label:'Профили', icon:<IconUsers size={15}/> },
      { id: 'players', label: 'Игроки', icon: <IconUsers size={15} /> },
      { id: 'moderation', label: 'Модерация', icon: <IconShield size={15} /> },
      { id: 'crashes', label: 'Вылеты', icon: <IconBug size={15} /> },
    ],
  },
  {
    title: 'Studio',
    tabs: [{id:'creator',label:'Заявки на сборки',icon:<IconInbox size={15}/>}],
  },
  {
    title: 'Магазин',
    tabs: [
      { id: 'orders', label: 'Заказы', icon: <IconInbox size={15} /> },
      { id:'coins', label:'HytCoin', icon:<IconCrown size={15}/> },
      { id: 'money', label: 'Деньги', icon: <IconReceipt size={15} /> },
      { id: 'payouts', label: 'Выплаты', icon: <IconWallet size={15} /> },
      { id: 'sales', label: 'Акции', icon: <IconPercent size={15} /> },
      { id: 'models', label: '3D-модели', icon: <IconPackage size={15} /> },
      { id: 'themes', label: 'Темы', icon: <IconImage size={15} /> },
      { id: 'plus', label: 'Plus', icon: <IconStar size={15} /> },
    ],
  },
  {
    title: 'Продвижение',
    tabs: [
      { id: 'smm', label: 'SMM', icon: <IconMegaphone size={15} /> },
      { id: 'promo', label: 'Блогеры', icon: <IconUsers size={15} /> },
      { id: 'events', label: 'События', icon: <IconClock size={15} /> },
      { id: 'picks', label: 'Рекомендуем', icon: <IconPackage size={15} /> },
      { id: 'servers', label: 'Серверы', icon: <IconServer size={15} /> },
      { id: 'partner', label: 'Мой сервер', icon: <IconServer size={15} /> },
      { id: 'announce', label: 'Объявления', icon: <IconMegaphone size={15} /> },
      { id: 'telegram', label: 'Telegram', icon: <IconSend size={15} /> },
    ],
  },
  {
    title: 'Аналитика',
    tabs: [
      { id: 'stats', label: 'Статистика', icon: <IconChart size={15} /> },
      { id: 'journal', label: 'Журнал', icon: <IconClock size={15} /> },
    ],
  },
  {
    title: 'Система',
    tabs: [
      { id: 'admins', label: 'Команда', icon: <IconShield size={15} /> },
      { id: 'server', label: 'Сервер', icon: <IconServer size={15} /> },
    ],
  },
]
const TAB_IDS: Tab[] = ['overview', ...GROUPS.flatMap((g) => g.tabs.map((t) => t.id))]
const TAB_LABEL = { overview: 'Сводка', ...Object.fromEntries(GROUPS.flatMap((g) => g.tabs.map((t) => [t.id, t.label]))) } as Record<Tab, string>
const KEYWORDS: Partial<Record<Tab,string>> = {
  support:'сообщения чат обращения', players:'профиль ник бан покупки подарки',
  moderation:'жалобы скриншоты', crashes:'ошибки логи', creator:'studio модпаки',
  orders:'косметика на заказ', profiles:'профиль рамки фоны выдача эффекты оформление', coins:'монеты баланс кошелёк выдача списание история hc', money:'оплата возврат выручка csv', payouts:'начисления бухгалтерия',
  sales:'скидки праздники рефералы расписание', models:'косметика glb gltf черновики модельеры',
  themes:'дизайн фон', plus:'подписка плюс', smm:'смм посты каналы', promo:'промокоды блогеры',
  announce:'очередь опросы новости', telegram:'телеграм бот', stats:'аналитика рейтинг отзывы продажи',
  journal:'история аудит действия', admins:'роли доступ права админы', server:'система',
}
const normalized = (s:string) => s.toLowerCase().replaceAll('ё','е').trim()

function SectionLinks() {
  const ref = useRef<HTMLDivElement>(null)
  const [sections,setSections] = useState<HTMLElement[]>([])
  useEffect(()=>{
    const body=ref.current?.parentElement
    if(!body)return
    const scan=()=>{
      const heads=Array.from(body.querySelectorAll<HTMLElement>('.settings-block > .admin-panel-head h3, .settings-block > .settings-title h3'))
      setSections(old=>old.length===heads.length && old.every((h,i)=>h===heads[i]) ? old : heads)
    }
    scan()
    const observer=new MutationObserver(scan)
    observer.observe(body,{childList:true,subtree:true})
    return ()=>observer.disconnect()
  },[])
  return <div ref={ref} className="console-jumps">
    {sections.length>1 && sections.map((head,i)=><button type="button" key={i} onClick={()=>head.closest('.settings-block')?.scrollIntoView({block:'start'})}>
      {head.textContent}
    </button>)}
  </div>
}

const ROLES: Record<AdminRole, { label: string; icon: ReactNode; strong?: boolean }> = {
  owner: { label: 'владелец', icon: <IconCrown size={13} />, strong: true },
  admin: { label: 'админ', icon: <IconShield size={13} /> },
  support: { label: 'поддержка', icon: <IconMessage size={13} /> },
  modeler: { label: '3D-модельер', icon: <IconPackage size={13} /> },
  smm: { label: 'SMM', icon: <IconMegaphone size={13} /> },
  promoter: { label: 'блогер', icon: <IconUsers size={13} /> },
  moderator: { label: 'модератор', icon: <span aria-hidden="true">⚖️</span> },
  serveradmin: { label: 'админ серверов', icon: <span aria-hidden="true">🖥️</span> },
  accountant: { label: 'бухгалтер', icon: <span aria-hidden="true">🧾</span> },
  designer: { label: 'дизайнер тем', icon: <span aria-hidden="true">🎨</span> },
  organizer: { label: 'организатор', icon: <span aria-hidden="true">🎉</span> },
  partner: { label: 'партнёр-сервер', icon: <span aria-hidden="true">🤝</span> },
}

/**
 * Вкладка «Админ»: владельцы (ADMIN_NICKS) и админы видят всё, «Поддержка» — обращения и карточку
 * игрока, 3D-модельер — только свои модели
 */
export function Admin() {
  const account = useStore(activeAccount)
  const admin = useStore((s) => s.admin)
  const groups = GROUPS.map((g) => ({ ...g, tabs: g.tabs.filter((t) => t.id==='profiles'?!!(admin?.owner||admin?.role==='admin'):(t.id==='creator'||t.id==='coins')?admin?.owner:admin?.access.includes(t.id)) })).filter((g) => g.tabs.length > 0)
  const available = groups.flatMap((g) => g.tabs.map((t) => t.id))
  // «Сводка» — тем, у кого разделов много (владелец, админы); у поддержки и модельера её нет
  const withOverview = available.length >= 4
  const allowed: Tab[] = withOverview ? ['overview', ...available] : available
  // Последний открытый раздел — запоминаем, как вкладки сборки и каталога
  const [picked, setPicked] = useState<Tab>(() => savedTab<Tab>('hyt.adminTab', TAB_IDS, 'overview'))
  const tab: Tab = allowed.includes(picked) ? picked : (allowed[0] ?? 'support')
  const screen=useRef<HTMLDivElement>(null)
  const search=useRef<HTMLInputElement>(null)
  const [query,setQuery]=useState('')
  const [waiting,showWaiting]=useState(false)
  const [dense,setDense]=useState(false)
  const pinKey='hyt.admin.pins.'+account?.id
  const [pins,setPins]=useState<Tab[]>([])
  useEffect(()=>{
    try {
      const saved=JSON.parse(localStorage.getItem(pinKey) || '[]')
      setPins(TAB_IDS.filter(id=>Array.isArray(saved)&&saved.includes(id)))
    } catch {setPins([])}
  },[pinKey])
  useEffect(()=>{
    function focusSearch(e:KeyboardEvent){
      if(e.ctrlKey && e.code==='Slash' && search.current && !document.querySelector('[aria-modal=true]')){
        e.preventDefault()
        search.current.focus()
        search.current.select()
      }
    }
    window.addEventListener('keydown',focusSearch)
    return ()=>window.removeEventListener('keydown',focusSearch)
  },[])
  function togglePin(){
    const next=pins.includes(tab)?pins.filter(id=>id!==tab):[...pins,tab]
    setPins(next)
    try {localStorage.setItem(pinKey,JSON.stringify(next))} catch { /* session only */ }
  }
  const setTab = (t: Tab) => {
    if (!allowed.includes(t)) return
    setQuery('')
    showWaiting(false)
    screen.current?.scrollTo({top:0,behavior:'instant'})
    setPicked(t)
    rememberTab('hyt.adminTab', t)
  }
  /** Сколько ждёт разбора в разделе — число в меню */
  const pending = (t: Tab) =>
    (t === 'support' ? admin?.unread : t === 'smm' ? admin?.smmReview : t === 'models' ? admin?.review : t === 'moderation' ? admin?.reports : 0) ?? 0
  const staff = admin?.role === 'owner' || admin?.role === 'admin'
  // Ник, который надо открыть во вкладке «Игроки» (переход из поддержки)
  const [playerNick, setPlayerNick] = useState<{ nick: string } | null>(null)
  const term=normalized(query)
  const match=(id:Tab,group='')=>(!waiting||pending(id)>0) && normalized([TAB_LABEL[id],group,KEYWORDS[id],id].join(' ')).includes(term)
  const shown=groups.map(g=>({...g,tabs:g.tabs.filter(t=>match(t.id,g.title))})).filter(g=>g.tabs.length)
  const overviewVisible=withOverview&&match('overview')
  const first=overviewVisible?'overview':shown[0]?.tabs[0]?.id
  const pinned=available.filter(id=>pins.includes(id))
  const total=available.reduce((sum,id)=>sum+pending(id),0)

  if (!account || !admin) {
    return (
      <div className="screen narrow">
        <div className="page-head">
          <h1>Админ</h1>
        </div>
        <section className="settings-block">
          <Empty icon={<IconShield size={20} />} title="Нет доступа" text="Войдите аккаунтом Hytpotchi, которому владелец или админ дал роль." />
        </section>
      </div>
    )
  }

  return (
    <div ref={screen} className={`screen admin-screen ${dense?'console-dense':''}`} data-admin-tab={tab}>
      <PageHead
        icon={<IconShield size={20} />}
        title={TAB_LABEL[tab]}
        subtitle={
          <span className="admin-who">
            {account.username}
            <span className={`tag ${ROLES[admin.role].strong ? 'strong' : ''}`}>
              {ROLES[admin.role].icon}
              {ROLES[admin.role].label}
            </span>
          </span>
        }
      >
        {tab!=='overview' && <button className="btn ghost sm" aria-pressed={pins.includes(tab)} onClick={togglePin}>
          {pins.includes(tab)?<PinOff size={15}/>:<Pin size={15}/>}{pins.includes(tab)?'Открепить':'Закрепить'}
        </button>}
        <button className="btn ghost sm" aria-pressed={dense} onClick={()=>setDense(!dense)}><LayoutGrid size={15}/>Компактно</button>
      </PageHead>
      <div className="admin-layout">
        <nav className="admin-side" aria-label="Разделы админки">
          <div className="console-tools">
            <label><IconSearch size={15}/><input ref={search} type="search" aria-label="Поиск разделов" placeholder="Найти раздел" title="Ctrl + /" value={query} onChange={e=>setQuery(e.target.value)}
              onKeyDown={e=>{
                if(e.key==='Escape'){setQuery('');showWaiting(false)}
                if(e.key==='Enter'&&first)setTab(first)
              }}/></label>
            {withOverview && <button aria-pressed={waiting} onClick={()=>showWaiting(!waiting)}><ListFilter size={15}/>Ждут разбора <b>{total}</b></button>}
          </div>
          {!first && <button className="btn ghost sm" onClick={()=>{setQuery('');showWaiting(false)}}>Сбросить фильтры</button>}
          {overviewVisible && (
            <button className={`admin-side-item ${tab === 'overview' ? 'on' : ''}`} aria-current={tab === 'overview'} onClick={() => setTab('overview')}>
              <IconHome size={15} />
              <span>Сводка</span>
            </button>
          )}
          {!term&&!waiting&&pinned.length>0&&<div className="console-pins">{pinned.map(id=><button key={id} onClick={()=>setTab(id)}><Pin size={12}/>{TAB_LABEL[id]}</button>)}</div>}
          {shown.map((g) => (
            <div key={g.title} className="admin-side-group">
              {groups.length > 1 && <span className="admin-side-title">{g.title}</span>}
              {g.tabs.map((t) => {
                const n = pending(t.id)
                return (
                  <button key={t.id} className={`admin-side-item ${tab === t.id ? 'on' : ''}`} aria-current={tab === t.id} onClick={() => setTab(t.id)}>
                    {t.icon}
                    <span>{t.label}</span>
                    {n > 0 && (
                      <span className="nav-badge" title="Ждут разбора">
                        {n}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
      <div className="admin-body" key={account.id+':'+admin.role+':'+tab}>
        <SectionLinks/>
        {tab==='creator'&&admin.owner&&<div className="sa"><StudioOnline view="review"/></div>}
        {tab === 'overview' && <Overview admin={admin} nick={account.username} allowed={available} open={setTab} />}
        {tab === 'support' && (
          <SupportPanel
            accountId={account.id}
            staff={staff}
            onOpenPlayer={(nick) => {
              setPlayerNick({ nick })
              setTab('players')
            }}
          />
        )}
        {tab === 'stats' && (
          <>
            <StatsPanel accountId={account.id} />
            <RatingsAdmin accountId={account.id} />
          </>
        )}
        {tab === 'sales' && <SalesTab accountId={account.id} />}
        {tab === 'models' && (
          <Suspense fallback={<Loading />}>
            {!staff && <MyMakerEarnings accountId={account.id} />}
            <ModelsAdmin accountId={account.id} staff={staff} />
            {staff && <ItemsStateAdmin accountId={account.id} />}
            {admin.owner && <PayeesPanel accountId={account.id} kind="makers" mode="manage" />}
          </Suspense>
        )}
        {tab === 'smm' && <SmmAdmin accountId={account.id} staff={staff} owner={admin.owner} />}
        {tab === 'promo' && <PromoAdmin accountId={account.id} />}
        {tab === 'servers' && <ServersAdmin accountId={account.id} />}
        {tab === 'partner' && <PartnerAdmin accountId={account.id} />}
        {tab === 'picks' && <PicksAdmin accountId={account.id} />}
        {tab === 'orders' && <OrdersAdmin accountId={account.id} />}
        {tab==='profiles'&&staff&&<ProfileAdmin account={account} me={admin.nick}/>}
        {tab==='coins'&&admin.owner&&<CoinsAdmin accountId={account.id}/>}
      {tab === 'money' && <MoneyAdmin accountId={account.id} />}
        {tab === 'payouts' && <PayoutsTab accountId={account.id} owner={admin.owner} canPay={admin.owner || admin.roles.includes('accountant')} />}
        {tab === 'plus' && <PlusAdmin accountId={account.id} canEdit={staff} />}
        {tab === 'themes' && <ThemesAdmin accountId={account.id} staff={staff} me={admin.nick} />}
        {tab === 'themes' && admin.owner && <PayeesPanel accountId={account.id} kind="designers" mode="manage" />}
        {tab === 'moderation' && <ModerationAdmin accountId={account.id} me={admin.nick} />}
        {tab === 'players' && <PlayersPanel accountId={account.id} open={playerNick} readOnly={!staff} owner={admin.owner} />}
        {tab === 'players' && staff && <GiftAll accountId={account.id} />}
        {tab === 'crashes' && <CrashesPanel accountId={account.id} />}
        {tab === 'admins' && <AdminsPanel accountId={account.id} owner={admin.owner} />}
        {tab === 'announce' && (
          <>
            <AnnouncePanel accountId={account.id} />
            <AnnounceQueue accountId={account.id} />
            <PollsAdmin accountId={account.id} />
          </>
        )}
        {tab === 'events' && <EventsAdmin accountId={account.id} me={admin.nick} staff={staff} owner={admin.owner} />}
        {tab === 'server' && <ServerAdmin accountId={account.id} />}
        {tab === 'journal' && <JournalAdmin accountId={account.id} />}
        {tab === 'telegram' && <TelegramAdmin accountId={account.id} owner={admin.owner} />}
        <button className="console-up" onClick={()=>screen.current?.scrollTo({top:0})}><ChevronUp size={14}/>К началу</button>
      </div>
      </div>
    </div>
  )
}

/** «Сводка»: что ждёт разбора и быстрые переходы — первая страница админки у владельца и админов */
function Overview({
  admin,
  nick,
  allowed,
  open,
}: {
  admin: NonNullable<ReturnType<typeof useStore.getState>['admin']>
  nick: string
  allowed: Tab[]
  open: (t: Tab) => void
}) {
  const hour = new Date().getHours()
  const hello = hour < 5 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер'
  const queues = (
    [
      { tab: 'support', count: admin.unread, title: 'Обращения', hint: 'Новые сообщения игроков', icon: <IconInbox size={18} /> },
      { tab: 'smm', count: admin.smmReview, title: 'Посты SMM', hint: 'ждут одобрения', icon: <IconMegaphone size={18} /> },
      { tab: 'models', count: admin.review, title: '3D-модели', hint: 'ждут рассмотрения', icon: <IconPackage size={18} /> },
      { tab: 'moderation', count: admin.reports, title: 'Жалобы', hint: 'Проверка скриншотов', icon: <IconShield size={18} /> },
    ] as { tab: Tab; count: number; title: string; hint: string; icon: ReactNode }[]
  ).filter((q) => allowed.includes(q.tab)).sort((a,b)=>b.count-a.count)
  const todo = queues.reduce((n, q) => n + q.count, 0)
  const shortcuts = (
    [
      { tab: 'players', icon: <IconSearch size={15} /> },
      { tab: 'announce', icon: <IconMegaphone size={15} /> },
      { tab: 'sales', icon: <IconPercent size={15} /> },
      { tab: 'stats', icon: <IconChart size={15} /> },
      { tab: 'crashes', icon: <IconBug size={15} /> },
      { tab: 'journal', icon: <IconClock size={15} /> },
    ] as { tab: Tab; icon: ReactNode }[]
  ).filter((s) => allowed.includes(s.tab))
  return (
    <div className="admin-overview">
      <section className="admin-hero">
        <div>
          <h2>
            {hello}, {nick}
          </h2>
          <p className="muted">{todo > 0 ? 'Больше всего задач в разделе «'+TAB_LABEL[queues[0].tab]+'»' : 'В очередях нет новых задач'}</p>
        </div>
        <span className={`admin-hero-state ${todo > 0 ? 'busy' : 'calm'}`} aria-label={`Всего задач: ${todo}`}>{todo > 0 ? todo : <IconCheck size={20} />}</span>
      </section>
      <div className="admin-queues">
        {queues.map((q) => (
          <button key={q.tab} data-queue={q.tab} className={`admin-queue ${q.count > 0 ? 'hot' : ''}`} onClick={() => open(q.tab)}>
            <span className="admin-queue-icon">{q.icon}</span>
            <span className="admin-queue-text">
              <strong>{q.title}</strong>
              <span className="muted small">{q.count > 0 ? q.hint : 'всё разобрано'}</span>
              <span className="queue-track" aria-hidden="true"><i style={{width:todo?q.count/todo*100+'%':'0%'}}/></span>
            </span>
            <span className="admin-queue-count">{q.count}</span>
            <IconChevronRight size={16} />
          </button>
        ))}
      </div>
      {shortcuts.length > 0 && (
        <section className="admin-shortcuts">
          <span className="admin-side-title">Быстро перейти</span>
          <div className="admin-shortcut-row">
            {shortcuts.map((s) => (
              <button key={s.tab} className="btn ghost sm" onClick={() => open(s.tab)}>
                {s.icon}
                {TAB_LABEL[s.tab]}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

/** «Акции»: праздничное оформление, «Пригласи друга» и скидки */
function SalesTab({ accountId }: { accountId: string }) {
  const catalog = useCatalog()
  return (
    <>
      <HolidayAdmin accountId={accountId} catalog={catalog} />
      <ReferralAdmin accountId={accountId} catalog={catalog} />
      <SalesPanel accountId={accountId} />
      <ShopScheduleAdmin accountId={accountId} catalog={catalog} />
    </>
  )
}

// ---------- Общее ----------

function useAdmin<T>(accountId: string, action: string, body: Record<string, unknown> = {}) {
  const toast = useStore((s) => s.toast)
  const [data, setData] = useState<T | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const loaded = useRef(false)
  const key = JSON.stringify(body)
  const load = useCallback(async () => {
    setBusy(true)
    try {
      setData(await api.adminCall<T>(accountId, action, JSON.parse(key)))
      loaded.current = true
      setError(null)
    } catch (e) {
      const msg = (e as Error).message
      // Пока данных нет — ошибку видно на месте; при обновлении — тостом
      if (loaded.current) toast('error', msg)
      else setError(msg)
    } finally {
      setBusy(false)
    }
  }, [accountId, action, key, toast])
  useEffect(() => void load(), [load])
  return { data, setData, busy, error, load }
}

const rub = (n: number) => `${n.toLocaleString('ru-RU')} ₽`
const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function useCatalog() {
  const [catalog, setCatalog] = useState<CosmeticDef[]>([])
  useEffect(() => {
    api.cosmeticsCatalog().then((c) => setCatalog(c.items)).catch(() => {})
  }, [])
  return catalog
}

/** Загрузка / ошибка до первых данных */
function Pending({ busy, error, onRetry }: { busy: boolean; error: string | null; onRetry: () => void }) {
  return error && !busy ? <Failed error={error} onRetry={onRetry} /> : <Loading />
}

// ---------- Поддержка ----------

type ThreadRow = Omit<SupportThread, 'messages'> & { last: string }

/** Переписка от игрока с лицензией, у которого ещё нет аккаунта (ник занят) */
const isMsThread = (userId: string) => userId.startsWith('ms-')

type Inbox = 'open' | 'escalated' | 'resolved' | 'closed'

interface ArchivedRow {
  id: string
  userId: string
  nick: string
  status: 'resolved' | 'closed'
  by: string
  at: number
  count: number
  last: string
}

interface SupportBlock {
  by: string
  at: number
  until: number | null
  reason: string
}

const CLOSED_LABEL = { resolved: 'Решено', closed: 'Закрыто' }

const BLOCK_TERMS: { days: number | null; label: string }[] = [
  { days: 1, label: 'на 1 день' },
  { days: 7, label: 'на неделю' },
  { days: 30, label: 'на месяц' },
  { days: null, label: 'навсегда' },
]

/**
 * Обращения игроков. Открытые и «ждут админа» — живые переписки; «Решено» и «Закрыто» уносят
 * переписку в архив (у игрока остаётся надпись). Блокировка запрещает игроку писать.
 * staff — владелец или админ; «Поддержка» может передать обращение админу.
 */
function SupportPanel({ accountId, staff, onOpenPlayer }: { accountId: string; staff: boolean; onOpenPlayer: (nick: string) => void }) {
  const toast = useStore((s) => s.toast)
  const checkAdmin = useStore((s) => s.checkAdmin)
  const { data, busy: loading, error, load } = useAdmin<{ threads: (ThreadRow & { blocked?: boolean })[] }>(accountId, 'support')
  const [inbox, setInbox] = useState<Inbox>('open')
  const [archive, setArchive] = useState<ArchivedRow[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [thread, setThread] = useState<SupportThread | null>(null)
  const [block, setBlock] = useState<SupportBlock | null>(null)
  const [history, setHistory] = useState<ArchivedRow[]>([])
  // Открытое обращение из архива — только читать
  const [archived, setArchived] = useState<(ArchivedRow & { messages: SupportThread['messages'] }) | null>(null)
  const [blockForm, setBlockForm] = useState<{ days: number | null; reason: string } | null>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [crash, setCrash] = useState<{ id: string; cause: string; log: string } | null>(null)

  // Новые сообщения подтягиваем сами (раз в минуту: каждый запрос — несколько обращений к хранилищу сервера)
  useEffect(() => {
    const t = setInterval(() => void load(), 60_000)
    return () => clearInterval(t)
  }, [load])

  const loadArchive = useCallback(
    async (status: 'resolved' | 'closed') => {
      setArchive(null)
      try {
        setArchive((await api.adminCall<{ tickets: ArchivedRow[] }>(accountId, 'support/archive', { status })).tickets)
      } catch (e) {
        toast('error', (e as Error).message)
        setArchive([])
      }
    },
    [accountId, toast],
  )

  function pickInbox(next: Inbox) {
    setInbox(next)
    closeView()
    if (next === 'resolved' || next === 'closed') void loadArchive(next)
  }

  function closeView() {
    setOpenId(null)
    setThread(null)
    setArchived(null)
    setCrash(null)
    setBlockForm(null)
  }

  async function openThread(userId: string) {
    closeView()
    setOpenId(userId)
    try {
      const r = await api.adminCall<{ thread: SupportThread; block?: SupportBlock | null; history?: ArchivedRow[] }>(accountId, 'support/thread', { userId })
      setThread(r.thread)
      setBlock(r.block ?? null)
      setHistory(r.history ?? [])
      void load()
      void checkAdmin()
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  async function openArchived(id: string) {
    closeView()
    setOpenId(id)
    try {
      const r = await api.adminCall<{ ticket: ArchivedRow & { messages: SupportThread['messages'] } }>(accountId, 'support/archived', { id })
      setArchived(r.ticket)
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  /** Действие над открытой перепиской; после «решено/закрыто» она уходит из списка */
  async function act(action: string, body: Record<string, unknown>, done: string) {
    if (!thread) return
    setBusy(true)
    try {
      const r = await api.adminCall<{ thread?: SupportThread; block?: SupportBlock | null }>(accountId, action, { userId: thread.userId, ...body })
      if (action === 'support/close') closeView()
      if (r.thread) setThread(r.thread)
      if ('block' in r) setBlock(r.block ?? null)
      setBlockForm(null)
      toast('success', done)
      void load()
      void checkAdmin()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    if (!thread || !reply.trim() || busy) return
    setBusy(true)
    try {
      setThread((await api.adminCall<{ thread: SupportThread }>(accountId, 'support/reply', { userId: thread.userId, text: reply.trim() })).thread)
      setReply('')
      void load()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function showCrash(id: string) {
    try {
      const r = await api.adminCall<{ crash: { id: string; cause: string; log: string } }>(accountId, 'crashes', { id })
      setCrash(r.crash)
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  const [threadQuery,findThread]=useState('')
  const threads = data?.threads ?? []
  // Обращения подписчиков Plus — сверху (сервер помечает их plus: true, ROADMAP 26)
  const live = threads
    .filter((t) => (inbox === 'escalated' ? t.status === 'escalated' : t.status !== 'escalated'))
    .sort((a, b) => Number(!!(b as { plus?: boolean }).plus) - Number(!!(a as { plus?: boolean }).plus))
  const count = { open: threads.filter((t) => t.status !== 'escalated').length, escalated: threads.filter((t) => t.status === 'escalated').length }
  const isArchive = inbox === 'resolved' || inbox === 'closed'
  const rows = isArchive ? (archive ?? []) : live
  // Главные значки у ников в списке обращений (ROADMAP 39)
  const badges = useMainBadges(accountId, rows.map((t) => t.nick))

  const crashView = crash && (
    <div className="admin-thread-crash">
      <div className="row">
        <IconBug size={15} />
        <strong className="admin-ellipsis">{crash.cause}</strong>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => setCrash(null)}>
          <IconX size={14} /> Скрыть
        </button>
      </div>
      <pre className="admin-log">{crash.log || '(лог пуст)'}</pre>
    </div>
  )

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconMessage size={18} />}
        title="Сообщения игроков"
        hint="Игроки пишут кнопкой «Написать админу» в лаунчере. «Решено» и «Закрыто» убирают переписку у игрока (он видит короткую надпись), а здесь она остаётся в архиве."
      >
        <RefreshButton busy={loading} onClick={() => (isArchive ? void loadArchive(inbox) : void load())} />
      </PanelHead>
      <div className="segmented admin-support-tabs" role="tablist" aria-label="Обращения">
        {(
          [
            ['open', 'Открытые', count.open],
            ['escalated', 'Ждут админа', count.escalated],
            ['resolved', 'Решённые', 0],
            ['closed', 'Закрытые', 0],
          ] as const
        ).map(([id, label, n]) => (
          <button key={id} role="tab" aria-selected={inbox === id} className={inbox === id ? 'on' : ''} onClick={() => pickInbox(id)}>
            {label}
            {n > 0 && <span className={`admin-tab-count ${id === 'escalated' ? 'warn' : ''}`}>{n}</span>}
          </button>
        ))}
      </div>
      {!data && !isArchive && <Pending busy={loading} error={error} onRetry={() => void load()} />}
      {isArchive && !archive && <Loading />}
      {(isArchive ? !!archive : !!data) && rows.length === 0 && (
        <Empty
          icon={<IconInbox size={20} />}
          title={{ open: 'Открытых обращений нет', escalated: 'Нет обращений, переданных админу', resolved: 'Решённых пока нет', closed: 'Закрытых пока нет' }[inbox]}
          text={inbox === 'open' ? 'Когда игрок напишет, переписка появится здесь.' : ''}
        />
      )}
      {rows.length > 0 && (
        <div className="admin-inbox">
          <div className="admin-inbox-list" aria-label="Переписки">
            <input className="thread-filter" type="search" placeholder="Найти по нику" aria-label="Найти переписку по нику" value={threadQuery} onChange={e=>findThread(e.target.value)}/>
            {!rows.some(t=>normalized(t.nick).includes(normalized(threadQuery)))&&<p className="muted small">Нет совпадений</p>}
            {isArchive
              ? (archive ?? []).filter(t=>normalized(t.nick).includes(normalized(threadQuery))).map((t) => (
                  <button key={t.id} className={openId === t.id ? 'on' : ''} aria-current={openId === t.id} onClick={() => void openArchived(t.id)}>
                    <Avatar nick={t.nick} />
                    <span className="admin-inbox-text">
                      <span className="admin-inbox-top">
                        <strong className={`friend-nick ${isPlusNick(t.nick) ? 'plus-nick' : ''}`}>
                          {t.nick}
                          <BadgeMark badge={badges[t.nick.toLowerCase()]} />
                        </strong>
                        <span className="muted small">{date(t.at)}</span>
                      </span>
                      <span className="muted small admin-ellipsis">
                        {t.by}: {t.last}
                      </span>
                    </span>
                  </button>
                ))
              : live.filter(t=>normalized(t.nick).includes(normalized(threadQuery))).map((t) => (
                  <button
                    key={t.userId}
                    className={`${openId === t.userId ? 'on' : ''} ${t.unreadAdmin ? 'unread' : ''}`}
                    aria-current={openId === t.userId}
                    onClick={() => void openThread(t.userId)}
                  >
                    <Avatar nick={t.nick} />
                    <span className="admin-inbox-text">
                      <span className="admin-inbox-top">
                        <strong className={`friend-nick ${isPlusNick(t.nick) ? 'plus-nick' : ''}`}>
                          {t.nick}
                          <BadgeMark badge={badges[t.nick.toLowerCase()]} />
                        </strong>
                        {isMsThread(t.userId) && (
                          <span className="admin-ms-mark" title="Лицензия без аккаунта">
                            MS
                          </span>
                        )}
                        {t.blocked && (
                          <span className="admin-ms-mark admin-blocked-mark" title="Заблокирован в поддержке">
                            блок
                          </span>
                        )}
                        <span className="muted small">{date(t.updated)}</span>
                      </span>
                      <span className="muted small admin-ellipsis">{t.last}</span>
                    </span>
                    {t.unreadAdmin > 0 && <span className="admin-dot" aria-label="Не прочитано" />}
                  </button>
                ))}
          </div>
          <div className="admin-inbox-thread">
            {archived ? (
              <>
                <div className="admin-thread-head">
                  <Avatar nick={archived.nick} />
                  <strong className={isPlusNick(archived.nick) ? 'plus-nick' : ''}>{archived.nick}</strong>
                  <span className={`admin-status ${archived.status === 'resolved' ? 'succeeded' : 'canceled'}`}>{CLOSED_LABEL[archived.status]}</span>
                  <span className="muted small">
                    {archived.by}, {date(archived.at)}
                  </span>
                </div>
                <Thread messages={archived.messages} mineFrom="admin" onCrash={(id) => void showCrash(id)} />
                {crashView}
              </>
            ) : thread && openId ? (
              <>
                <div className="admin-thread-head">
                  <Avatar nick={thread.nick} />
                  <strong className={isPlusNick(thread.nick) ? 'plus-nick' : ''}>{thread.nick}</strong>
                  <span className="muted small">{thread.messages.length} сообщ.</span>
                  {thread.status === 'escalated' && <span className="admin-status pending">ждёт админа{thread.escalatedBy && ` · передал ${thread.escalatedBy}`}</span>}
                </div>
                <div className="admin-thread-actions">
                  <button className="btn primary sm" disabled={busy} onClick={() => void act('support/close', { status: 'resolved' }, 'Обращение решено — у игрока оно закрылось')}>
                    <IconCheck size={14} /> Решено
                  </button>
                  <ConfirmButton
                    question="Закрыть без решения? Игрок увидит «обращение закрыто»"
                    yes="Закрыть"
                    disabled={busy}
                    onConfirm={() => void act('support/close', { status: 'closed' }, 'Обращение закрыто')}
                  >
                    <IconX size={14} /> Закрыть
                  </ConfirmButton>
                  {thread.status === 'escalated' ? (
                    <button className="btn ghost sm" disabled={busy} onClick={() => void act('support/escalate', { on: false }, 'Обращение снова в открытых')}>
                      Вернуть в открытые
                    </button>
                  ) : (
                    !staff && (
                      <button className="btn ghost sm" disabled={busy} onClick={() => void act('support/escalate', { on: true }, 'Передано админу')}>
                        <IconShield size={14} /> Передать админу
                      </button>
                    )
                  )}
                  <span className="spacer" />
                  {block ? (
                    <button className="btn ghost sm" disabled={busy} onClick={() => void act('support/block', { on: false }, `${thread.nick} снова может писать`)}>
                      Разблокировать
                    </button>
                  ) : (
                    <button className="btn ghost sm danger-text" disabled={busy} onClick={() => setBlockForm(blockForm ? null : { days: 7, reason: '' })}>
                      <IconAlert size={14} /> Заблокировать
                    </button>
                  )}
                </div>
                {block && (
                  <div className="admin-conflict admin-block-note">
                    <IconAlert size={16} />
                    <span>
                      <strong>Заблокирован {block.until === null ? 'навсегда' : `до ${date(block.until)}`}</strong>
                      {block.reason && ` — ${block.reason}`} · {block.by}
                    </span>
                  </div>
                )}
                {blockForm && (
                  <form
                    className="admin-block-form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      const term = BLOCK_TERMS.find((t) => t.days === blockForm.days)!
                      void act('support/block', { on: true, days: blockForm.days, reason: blockForm.reason }, `${thread.nick} заблокирован ${term.label}`)
                    }}
                  >
                    <select value={String(blockForm.days)} onChange={(e) => setBlockForm({ ...blockForm, days: e.target.value === 'null' ? null : Number(e.target.value) })} aria-label="Срок">
                      {BLOCK_TERMS.map((t) => (
                        <option key={String(t.days)} value={String(t.days)}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    <input placeholder="Причина (игрок её увидит)" maxLength={200} value={blockForm.reason} onChange={(e) => setBlockForm({ ...blockForm, reason: e.target.value })} />
                    <button className="btn primary sm" type="submit" disabled={busy}>
                      Заблокировать
                    </button>
                  </form>
                )}
                {isMsThread(thread.userId) && (
                  <div className="admin-conflict">
                    <IconShield size={16} />
                    <span>
                      <strong>Лицензия без аккаунта:</strong> ник {thread.nick} занят
                    </span>
                    {staff && (
                      <button className="btn ghost sm" onClick={() => onOpenPlayer(thread.nick)}>
                        Открыть карточку игрока {thread.nick}
                      </button>
                    )}
                  </div>
                )}
                {history.length > 0 && (
                  <div className="muted small admin-history">
                    Прошлые обращения:{' '}
                    {history.slice(0, 5).map((h, i) => (
                      <span key={h.id}>
                        {i > 0 && ', '}
                        <button className="link-btn" onClick={() => void openArchived(h.id)}>
                          {CLOSED_LABEL[h.status].toLowerCase()} {date(h.at)}
                        </button>
                      </span>
                    ))}
                    {history.length > 5 && ` и ещё ${history.length - 5}`}
                  </div>
                )}
                <Thread messages={thread.messages} mineFrom="admin" onCrash={(id) => void showCrash(id)} />
                {crashView}
                <div className="admin-composer">
                  <textarea
                    className="admin-textarea"
                    rows={2}
                    maxLength={2000}
                    placeholder={`Ответ для ${thread.nick}`}
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                  />
                  <div className="row">
                    <span className="muted small">Ctrl+Enter — отправить</span>
                    <span className="spacer" />
                    <button className="btn primary sm" disabled={busy || !reply.trim()} onClick={() => void send()}>
                      {busy ? <span className="spinner xs dark" /> : <IconSend size={14} />}
                      Ответить
                    </button>
                  </div>
                </div>
              </>
            ) : openId ? (
              <Loading text="Открываем переписку…" />
            ) : (
              <Empty icon={<IconMessage size={20} />} title="Выберите переписку" text="Список обращений — слева." />
            )}
          </div>
        </div>
      )}
    </section>
  )
}

// ---------- Статистика ----------

interface Period {
  sales: { count: number; sum: number; top: { name: string; n: number }[] }
  crashes: { count: number; top: { name: string; n: number }[] }
  joins: Record<'direct' | 'punch' | 'relay' | 'cloudflare' | 'failed', number>
  registrations: number
}
interface Stats {
  players: { total: number | null; week: number | null; day: number | null; online: number }
  day: Period
  week: Period
  month: Period
  chart: { day: string; sales: number; crashes: number; registrations: number }[]
}

const JOIN_NAMES: Record<keyof Period['joins'], string> = {
  direct: 'Напрямую (порт)',
  punch: 'Напрямую (без настроек)',
  relay: 'Релей в России',
  cloudflare: 'Cloudflare',
  failed: 'Не удалось',
}

const PERIODS = { day: 'Сегодня', week: '7 дней', month: '30 дней' } as const
const shortDay = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })

function StatsPanel({ accountId }: { accountId: string }) {
  const { data, busy, error, load } = useAdmin<Stats>(accountId, 'stats')
  const catalog = useCatalog()
  const [period, setPeriod] = useState<keyof typeof PERIODS>('week')
  const [hoverDay, inspect] = useState('')

  const toolbar = (
    <div className="row admin-toolbar">
      <div className="segmented" role="group" aria-label="Период">
        {(Object.keys(PERIODS) as (keyof typeof PERIODS)[]).map((k) => (
          <button key={k} className={period === k ? 'on' : ''} aria-pressed={period === k} onClick={() => setPeriod(k)}>
            {PERIODS[k]}
          </button>
        ))}
      </div>
      <span className="spacer" />
      <RefreshButton busy={busy} onClick={() => void load()} />
    </div>
  )

  if (!data)
    return (
      <>
        {toolbar}
        <section className="settings-block">
          <Pending busy={busy} error={error} onRetry={() => void load()} />
        </section>
      </>
    )

  const p = data[period]
  const itemName = (id: string) => catalog.find((c) => c.id === id)?.name ?? id
  const joinsTotal = Object.values(p.joins).reduce((a, b) => a + b, 0)
  const maxSales = Math.max(0, ...data.chart.map((d) => d.sales))
  const detail=data.chart.find(d=>d.day===hoverDay)??data.chart.at(-1)
  const n = (v: number | null) => (v === null ? '—' : v.toLocaleString('ru-RU'))

  return (
    <>
      {toolbar}

      <section className="settings-block">
        <PanelHead icon={<IconUsers size={18} />} title="Игроки" />
        <div className="admin-tiles">
          <Tile label="Аккаунтов" value={n(data.players.total)} />
          <Tile label="В сети сейчас" value={n(data.players.online)} accent />
          <Tile label="Заходили за сутки" value={n(data.players.day)} />
          <Tile label="Новых за 7 дней" value={n(data.players.week)} />
          <Tile label={`Регистраций · ${PERIODS[period].toLowerCase()}`} value={n(p.registrations)} />
        </div>
      </section>

      <section className="settings-block">
        <PanelHead icon={<IconPercent size={18} />} title="Продажи" hint="Суммы — до комиссии LAVA." />
        <div className="admin-tiles">
          <Tile label="Покупок" value={n(p.sales.count)} />
          <Tile label="Выручка" value={rub(p.sales.sum)} accent />
          <Tile label="Средний чек" value={p.sales.count ? rub(Math.round(p.sales.sum / p.sales.count)) : '—'} />
        </div>
        <div>
          <div className="admin-subhead chart-detail">Выручка за 30 дней {detail&&<strong>{shortDay(detail.day)} · {rub(detail.sales)}</strong>}</div>
          <div className="admin-chart" role="group" aria-label="Выручка по дням за 30 дней">
            {data.chart.map((d) => (
              <button type="button" key={d.day} aria-label={shortDay(d.day)+' · '+rub(d.sales)} aria-pressed={detail===d}
                onPointerEnter={()=>inspect(d.day)} onFocus={()=>inspect(d.day)} onClick={()=>inspect(d.day)}>
                <span className={d.sales ? '' : 'zero'} style={{ height: Math.max(2,d.sales/Math.max(1,maxSales)*100)+'%' }} />
              </button>
            ))}
          </div>
          {data.chart.length > 0 && (
            <div className="admin-chart-axis muted small">
              <span>{shortDay(data.chart[0].day)}</span>
              <span>макс. {rub(maxSales)} в день</span>
              <span>{shortDay(data.chart[data.chart.length - 1].day)}</span>
            </div>
          )}
        </div>
        {p.sales.top.length > 0 && <TopList title="Чаще покупают" rows={p.sales.top.map((t) => ({ name: itemName(t.name), n: t.n }))} />}
      </section>

      <section className="settings-block">
        <PanelHead icon={<IconBug size={18} />} title="Вылеты" />
        <div className="admin-tiles">
          <Tile label="Отчётов" value={n(p.crashes.count)} />
          <Tile label="Чаще всего" value={p.crashes.top[0]?.name ?? '—'} />
        </div>
        {p.crashes.top.length > 0 && <TopList title="Частые причины" rows={p.crashes.top} />}
      </section>

      <section className="settings-block">
        <PanelHead icon={<IconUsers size={18} />} title="Игра с друзьями" hint="Каким путём гости заходили в миры друзей. Чем больше «напрямую» и «релей», тем лучше пинг." />
        <div className="admin-bars">
          {(Object.keys(JOIN_NAMES) as (keyof Period['joins'])[]).map((k) => {
            const share = joinsTotal ? (p.joins[k] / joinsTotal) * 100 : 0
            return (
              <div key={k} className="admin-bar">
                <span className="admin-ellipsis">{JOIN_NAMES[k]}</span>
                <span className="admin-bar-track">
                  <span className={`admin-bar-fill ${k === 'failed' ? 'bad' : ''}`} style={{ width: `${share}%` }} />
                </span>
                <strong>{p.joins[k]}</strong>
                <span className="muted small">{Math.round(share)}%</span>
              </div>
            )
          })}
        </div>
      </section>
    </>
  )
}

function Tile({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={`admin-tile ${accent ? 'accent' : ''}`}>
      <span className="muted small">{label}</span>
      <strong className="admin-ellipsis" title={value}>
        {value}
      </strong>
    </div>
  )
}

function TopList({ title, rows }: { title: string; rows: { name: string; n: number }[] }) {
  return (
    <div>
      <div className="admin-subhead">{title}</div>
      <ol className="admin-top">
        {rows.map((r, i) => (
          <li key={r.name}>
            <span className="admin-top-rank">{i + 1}</span>
            <span className="admin-ellipsis">{r.name}</span>
            <span className="spacer" />
            <strong>{r.n.toLocaleString('ru-RU')}</strong>
          </li>
        ))}
      </ol>
    </div>
  )
}

// ---------- Скидки ----------

interface HolidayRow {
  id: string
  name: string
  discount: number
  items: string[]
  from: [number, number]
  to: [number, number]
  disabled: boolean
  active: boolean
}
interface CustomRow {
  id: string
  name: string
  discount: number
  items: string[]
  from: number
  to: number
  by: string
  active: boolean
}
interface SalesView {
  holidays: HolidayRow[]
  custom: CustomRow[]
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const md = ([m, d]: [number, number]) => `${d} ${MONTHS[m - 1]}`

/** datetime-local ⇄ мс (по времени компьютера) */
const toLocal = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  return d.toISOString().slice(0, 16)
}

function ItemChips({ ids, name }: { ids: string[]; name: (id: string) => string }) {
  if (!ids.length) return <span className="muted small">без предметов</span>
  return (
    <span className="admin-chips">
      {ids.map((id) => (
        <span key={id} className="admin-chip">
          {name(id)}
        </span>
      ))}
    </span>
  )
}

function SalesPanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const { data, setData, busy, error, load } = useAdmin<SalesView>(accountId, 'sales')
  const catalog = useCatalog()
  const [editing, setEditing] = useState<Partial<CustomRow> | null>(null)
  const [saving, setSaving] = useState(false)
  const paid = catalog.filter((c) => (c.basePrice ?? c.price) > 0)
  const itemName = (id: string) => catalog.find((c) => c.id === id)?.name ?? id

  async function act(action: string, body: Record<string, unknown>, done?: string) {
    setSaving(true)
    try {
      setData(await api.adminCall<SalesView>(accountId, action, body))
      if (done) toast('success', done)
      return true
    } catch (e) {
      toast('error', (e as Error).message)
      return false
    } finally {
      setSaving(false)
    }
  }

  function startNew() {
    const now = Date.now()
    setEditing({ name: '', discount: 20, items: [], from: now, to: now + 7 * 86_400_000 })
  }

  if (!data)
    return (
      <section className="settings-block">
        <Pending busy={busy} error={error} onRetry={() => void load()} />
      </section>
    )

  const canSave = !!editing?.name?.trim() && (editing.items?.length ?? 0) > 0 && (editing.to ?? 0) > (editing.from ?? 0)

  return (
    <>
      <section className="settings-block">
        <PanelHead
          icon={<IconPercent size={18} />}
          title="Свои акции"
          hint="Скидка сразу появляется в лаунчере и на сайте. Предметы акции можно купить и набором — одним платежом."
        >
          <button className="btn primary sm" onClick={startNew} disabled={!!editing}>
            <IconPlus size={15} /> Новая акция
          </button>
        </PanelHead>

        {editing && (
          <form
            className="admin-form"
            onSubmit={async (e) => {
              e.preventDefault()
              if (!canSave) return
              const ok = await act('sales/save', { sale: editing }, 'Акция сохранена')
              if (ok) setEditing(null)
            }}
          >
            <div className="admin-form-title admin-form-wide">{editing.id ? `Изменить «${editing.name}»` : 'Новая акция'}</div>
            <label className="field">
              <span>Название</span>
              <input value={editing.name ?? ''} maxLength={40} placeholder="Например, «День рождения Hytpotchi»" onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </label>
            <label className="field">
              <span>Скидка, %</span>
              <input type="number" min={1} max={90} value={editing.discount ?? 20} onChange={(e) => setEditing({ ...editing, discount: Number(e.target.value) })} />
            </label>
            <label className="field">
              <span>Начало</span>
              <input type="datetime-local" value={toLocal(editing.from ?? Date.now())} onChange={(e) => setEditing({ ...editing, from: new Date(e.target.value).getTime() })} />
            </label>
            <label className="field">
              <span>Конец</span>
              <input type="datetime-local" value={toLocal(editing.to ?? Date.now())} onChange={(e) => setEditing({ ...editing, to: new Date(e.target.value).getTime() })} />
            </label>
            <div className="field admin-form-wide">
              <span>
                Предметы · выбрано {editing.items?.length ?? 0} из {paid.length}
              </span>
              {paid.length === 0 ? (
                <Loading text="Загружаем каталог…" />
              ) : (
                <div className="shop-grid admin-pick">
                  {paid.map((c) => {
                    const on = editing.items?.includes(c.id) ?? false
                    return (
                      <button
                        type="button"
                        key={c.id}
                        className={`shop-card ${on ? 'selected' : ''}`}
                        aria-pressed={on}
                        onClick={() => setEditing({ ...editing, items: on ? editing.items!.filter((x) => x !== c.id) : [...(editing.items ?? []), c.id] })}
                      >
                        <span className="shop-card-name">{c.name}</span>
                        <span className="shop-card-price">{c.basePrice ?? c.price} ₽</span>
                        {on && (
                          <span className="admin-pick-check">
                            <IconCheck size={13} />
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="admin-form-foot admin-form-wide">
              <span className="muted small">
                {!editing.name?.trim()
                  ? 'Введите название'
                  : !editing.items?.length
                    ? 'Выберите хотя бы один предмет'
                    : (editing.to ?? 0) <= (editing.from ?? 0)
                      ? 'Конец должен быть позже начала'
                      : ''}
              </span>
              <span className="spacer" />
              <button className="btn ghost sm" type="button" onClick={() => setEditing(null)}>
                Отмена
              </button>
              <button className="btn primary sm" type="submit" disabled={saving || !canSave}>
                {saving ? <span className="spinner xs dark" /> : <IconCheck size={15} />}
                Сохранить
              </button>
            </div>
          </form>
        )}

        {data.custom.length === 0 && !editing && <Empty icon={<IconPercent size={20} />} title="Своих акций пока нет" text="Нажмите «Новая акция», чтобы запустить скидку." />}
        {data.custom.length > 0 && (
          <div className="admin-list">
            {data.custom.map((s) => (
              <div key={s.id} className="admin-item">
                <div className="admin-item-main">
                  <div className="admin-item-title">
                    <strong>{s.name}</strong>
                    <span className="tag">−{s.discount}%</span>
                    {s.active && <span className="tag strong">идёт</span>}
                  </div>
                  <div className="muted small">
                    {date(s.from)} — {date(s.to)} · создал {s.by}
                  </div>
                  <ItemChips ids={s.items} name={itemName} />
                </div>
                <div className="admin-item-actions">
                  <button className="btn ghost sm" disabled={saving || !!editing} onClick={() => setEditing(s)}>
                    <IconPencil size={14} /> Изменить
                  </button>
                  <ConfirmButton question="Удалить акцию?" yes="Удалить" disabled={saving} onConfirm={() => void act('sales/delete', { id: s.id }, 'Акция удалена')}>
                    <IconTrash size={14} /> Удалить
                  </ConfirmButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="settings-block">
        <PanelHead icon={<IconCrown size={18} />} title="Праздники" hint="Включаются сами каждый год. Можно отключить, если в этом году акция не нужна." />
        {data.holidays.length === 0 ? (
          <Empty icon={<IconCrown size={20} />} title="Праздничных акций нет" />
        ) : (
          <div className="admin-list">
            {data.holidays.map((h) => (
              <div key={h.id} className={`admin-item ${h.disabled ? 'off' : ''}`}>
                <div className="admin-item-main">
                  <div className="admin-item-title">
                    <strong>{h.name}</strong>
                    <span className="tag">−{h.discount}%</span>
                    {h.active && !h.disabled && <span className="tag strong">идёт</span>}
                    {h.disabled && <span className="tag">отключён</span>}
                  </div>
                  <div className="muted small">
                    каждый год {md(h.from)} — {md(h.to)}
                  </div>
                  <ItemChips ids={h.items} name={itemName} />
                </div>
                <div className="admin-item-actions">
                  <label className="switch" title={h.disabled ? 'Отключён' : 'Включён'}>
                    <input
                      type="checkbox"
                      aria-label={`${h.name}: ${h.disabled ? 'отключён' : 'включён'}`}
                      checked={!h.disabled}
                      disabled={saving}
                      onChange={(e) => void act('sales/holiday', { id: h.id, enabled: e.target.checked })}
                    />
                    <span />
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  )
}

// ---------- Игроки ----------

interface PlayerView {
  registered: boolean
  nick?: string
  created?: number
  lastSeen?: number | null
  online?: boolean
  friends?: number
  microsoft?: boolean
  password?: boolean
  aliases?: string[]
  /** Блокировка (ROADMAP 8); null — не заблокирован */
  ban?: PlayerBan | null
  owned: string[]
  payments: AdminPayment[]
  /** Значки у ника (ROADMAP 39) */
  badges?: PlayerBadges
  /** Plus (ROADMAP 26); null — не было ни подписки, ни пробника; нет поля — старый сервер */
  plus?: PlayerPlus | null
}

interface PlayerPlus {
  active: boolean
  trial: boolean
  until: number
  paidUntil: number
  months: string[]
  trialPending: { from: string; at: number } | null
  history: { from: number; to: number; days: number; kind: 'paid' | 'gift' | 'admin' | 'trial' | 'refund' | 'adjust' | 'revoke'; orderId?: string; by?: string }[]
}

/** Строка истории Plus: что это был за период */
function plusPeriodLabel(h: PlayerPlus['history'][number]): string {
  if (h.kind === 'revoke') return 'отозвал ' + h.by
  if (h.kind === 'adjust') return h.by + ' изменил остаток на ' + h.days + ' дн.'
  if (h.kind === 'paid') return `оплата, ${h.days} дн.`
  if (h.kind === 'gift') return `подарок${h.by ? ` от ${h.by}` : ''}, ${h.days} дн.`
  if (h.kind === 'admin') return `выдал ${h.by ?? 'админ'}, ${h.days} дн.`
  if (h.kind === 'trial') return `пробник${h.by ? ` от ${h.by}` : ''}, ${h.days} дн.`
  return `возврат, −${h.days} дн.`
}

/** Plus в карточке игрока: до какого числа, пробник или нет, история периодов */
function PlayerPlusBox({ plus }: { plus: PlayerPlus | null | undefined }) {
  if (plus === undefined) return null
  const status = !plus
    ? 'не было'
    : plus.active
      ? `${plus.trial ? 'пробник' : 'активен'} до ${date(plus.until)}`
      : plus.until > 0
        ? `закончился ${date(plus.until)}`
        : plus.trialPending
          ? `ждёт пробник от ${plus.trialPending.from}`
          : 'нет'
  return (
    <div className="admin-plus-box">
      <div className="admin-plus-head">
        <strong className={plus?.active ? 'plus-nick' : ''}>⭐ Plus</strong>
        <span className={plus?.active ? '' : 'muted'}>{status}</span>
        {!!plus?.months.length && <span className="muted small">месяцев с предметом: {plus.months.length}</span>}
      </div>
      {!!plus?.history.length && (
        <details className="admin-plus-history">
          <summary className="muted small">История ({plus.history.length})</summary>
          <ul>
            {plus.history.map((h, i) => (
              <li key={`${h.from}-${i}`} className="small">
                <span>{plusPeriodLabel(h)}</span>
                <span className="muted">
                  {date(h.from)} — {date(h.to)}
                </span>
                {h.orderId && <span className="muted admin-ellipsis" title={h.orderId}>счёт {h.orderId.slice(0, 8)}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}


interface PlayerBan {
  reason: string
  until: number | null
  by: string
  at: number
}

const BAN_TERMS: { label: string; days: number | null }[] = [
  { label: '1 день', days: 1 },
  { label: '3 дня', days: 3 },
  { label: 'Неделя', days: 7 },
  { label: 'Месяц', days: 30 },
  { label: 'Навсегда', days: null },
]

/**
 * Блокировка аккаунта (ROADMAP 8): нельзя войти, друзья не видят в сети, косметика скрыта.
 * Купленное остаётся. Игрок видит причину и срок, обжаловать может через поддержку.
 */
function BanBox({ accountId, nick, ban, readOnly, onDone }: { accountId: string; nick: string; ban: PlayerBan | null; readOnly: boolean; onDone: () => void }) {
  const toast = useStore((s) => s.toast)
  const [show, setShow] = useState(false)
  const [reason, setReason] = useState('')
  const [days, setDays] = useState<number | null>(7)
  const [busy, setBusy] = useState(false)

  async function run(op: 'player/ban' | 'player/unban') {
    setBusy(true)
    try {
      await api.adminCall(accountId, op, op === 'player/ban' ? { nick, reason: reason.trim(), until: days === null ? null : Date.now() + days * 86_400_000 } : { nick })
      toast('success', op === 'player/ban' ? `${nick} заблокирован` : `${nick} разблокирован`)
      setShow(false)
      setReason('')
      onDone()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (ban)
    return (
      <div className="admin-ban-box on">
        <div>
          <strong>Заблокирован {ban.until === null ? 'навсегда' : `до ${date(ban.until)}`}</strong>
          <div className="small">Причина: {ban.reason}</div>
          <div className="muted small">
            {ban.by || 'админ'} · {date(ban.at)}
          </div>
        </div>
        {!readOnly && (
          <ConfirmButton question={`Разблокировать ${nick}?`} yes="Разблокировать" disabled={busy} onConfirm={() => void run('player/unban')}>
            <IconCheck size={14} /> Разблокировать
          </ConfirmButton>
        )}
      </div>
    )
  if (readOnly) return null
  if (!show)
    return (
      <div className="admin-conflict-collapsed">
        <span className="muted small">Читы, оскорбления — аккаунт можно заблокировать. Купленное останется.</span>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => setShow(true)}>
          Заблокировать…
        </button>
      </div>
    )
  return (
    <div className="admin-ban-box">
      <label className="field">
        <span>Причина — игрок увидит её при входе</span>
        <input value={reason} maxLength={300} placeholder="Например: читы на сервере" onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="chips">
        {BAN_TERMS.map((t) => (
          <button key={t.label} className={`chip ${days === t.days ? 'on' : ''}`} onClick={() => setDays(t.days)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="muted small">
        Нельзя будет войти в аккаунт, друзья не увидят его в сети, косметику не видно в игре и на сайте. Обжаловать — через поддержку.
      </div>
      <div className="row">
        <button className="btn ghost sm" disabled={busy} onClick={() => setShow(false)}>
          Отмена
        </button>
        <span className="spacer" />
        <ConfirmButton
          question={`Заблокировать ${nick} ${days === null ? 'навсегда' : `на ${BAN_TERMS.find((t) => t.days === days)?.label.toLowerCase()}`}?`}
          yes="Заблокировать"
          disabled={busy || reason.trim().length < 3}
          onConfirm={() => void run('player/ban')}
        >
          Заблокировать
        </ConfirmButton>
      </div>
    </div>
  )
}

/** readOnly — роль «Поддержка»: смотреть карточку и блокировать, но больше ничего не менять */
function PlayersPanel({ accountId, open, readOnly, owner }: { accountId: string; open: { nick: string } | null; readOnly: boolean; owner: boolean }) {
  const toast = useStore((s) => s.toast)
  const catalog = useCatalog()
  const [query, setQuery] = useState(open?.nick ?? '')
  const [player, setPlayer] = useState<PlayerView | null>(null)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState<string | null>(null)
  const itemName = (id: string) => (id.startsWith('bundle_') ? `Набор (${id.slice(7)})` : (catalog.find((c) => c.id === id)?.name ?? id))

  async function find(nick = query.trim()) {
    if (!nick) return
    setBusy(true)
    try {
      setPlayer(await api.adminCall<PlayerView>(accountId, 'player', { nick }))
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // Пришли из поддержки — сразу открыть карточку
  const opened = useRef<{ nick: string } | null>(null)
  useEffect(() => {
    if (!open || opened.current === open) return
    opened.current = open
    void find(open.nick)
  })

  async function recheck(id: string) {
    setChecking(id)
    try {
      const r = await api.adminCall<{ status: string }>(accountId, 'payment/recheck', { id })
      toast('info', `Счёт: ${STATUS[r.status] ?? r.status}`)
      await find(player?.nick)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setChecking(null)
    }
  }

  return (
    <>
      <section className="settings-block">
        <PanelHead icon={<IconUsers size={18} />} title="Найти игрока" hint="Профиль, статус и все счета аккаунта Hytpotchi." />
        <NickSearch value={query} onChange={setQuery} onSubmit={() => void find()} busy={busy} />
        {!player && !busy && <Empty icon={<IconSearch size={20} />} title="Введите ник" text="3–16 символов: латиница, цифры и _." />}
        {player && !player.registered && <Empty icon={<IconUsers size={20} />} title="Игрок не найден" text="Такого аккаунта Hytpotchi нет." />}
        {player?.registered && (
          <>
            <div className="admin-profile">
              <Avatar nick={player.nick ?? '?'} plus={player.plus?.active} />
              <div>
                <strong className={`friend-nick ${player.plus?.active ? 'plus-nick' : ''}`}>
                  {player.nick}
                  <BadgeMark badge={player.badges?.main} />
                </strong>
                <div className="muted small">{player.online ? 'в сети' : player.lastSeen ? `был ${date(player.lastSeen)}` : 'не заходил'}</div>
              </div>
              {player.online && <span className="tag strong">в сети</span>}
              {player.ban && <span className="admin-status canceled">заблокирован</span>}
              {player.microsoft && (
                <span className="tag strong">
                  <IconCheck size={13} /> Лицензия привязана
                </span>
              )}
            </div>
            {!!player.aliases?.length && <div className="muted small">Прежние ники: {player.aliases.join(', ')}</div>}
            {player.nick && <BanBox key={player.nick} accountId={accountId} nick={player.nick} ban={player.ban ?? null} readOnly={false} onDone={() => void find(player.nick)} />}
            {player.microsoft === false && player.nick && !readOnly && (
              <NickConflict
                key={player.nick}
                accountId={accountId}
                nick={player.nick}
                // Раскрыт сразу, если пришли из обращения «ник занят»
                expanded={open?.nick.toLowerCase() === player.nick.toLowerCase()}
                onDone={(nick) => void find(nick)}
              />
            )}
            <div className="admin-tiles">
              <Tile label="Аккаунт создан" value={player.created ? date(player.created) : '—'} />
              <Tile label="Друзей" value={String(player.friends ?? 0)} />
              <Tile label="Платных вещей" value={String(player.owned.length)} />
              <Tile label="Счетов" value={String(player.payments.length)} />
            </div>
            <PlayerPlusBox plus={player.plus} />
            {player.nick && <PlayerBadgesAdmin key={`b-${player.nick}`} accountId={accountId} nick={player.nick} initial={player.badges} owner={owner} />}
            {player.nick && <ShotsAdmin key={player.nick} accountId={accountId} nick={player.nick} readOnly={readOnly} />}
            <div>
              <div className="admin-subhead">Счета</div>
              {player.payments.length === 0 ? (
                <Empty icon={<IconPercent size={20} />} title="Покупок не было" />
              ) : (
                <div className="admin-list">
                  {player.payments.map((p) => (
                    <div key={p.id} className="admin-item admin-pay">
                      <div className="admin-item-main">
                        <div className="admin-item-title">
                          <strong>{itemName(p.item)}</strong>
                          <span className={`admin-status ${STATUS_CLS[p.status] ?? p.status}`}>{STATUS[p.status] ?? p.status}</span>
                        </div>
                        <div className="muted small">
                          {date(Date.parse(p.created))} · <span className="admin-mono">{p.id}</span>
                        </div>
                      </div>
                      <strong className="admin-sum">{rub(p.sum)}</strong>
                      {p.status === 'pending' && !readOnly && (
                        <div className="admin-item-actions">
                          <button className="btn ghost sm" disabled={checking !== null} onClick={() => void recheck(p.id)}>
                            {checking === p.id && <span className="spinner xs" />}
                            Проверить в LAVA
                          </button>
                        </div>
                      )}
                      {!readOnly && <RefundBox accountId={accountId} payment={p} onDone={() => void find(player.nick)} />}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </section>
      {!readOnly && (
        <section className="settings-block">
          <PanelHead icon={<IconShirt size={18} />} title="Выдать или забрать косметику" hint="Платные предметы. Изменения сразу видны игроку." />
          <CosmeticsAdmin accountId={accountId} catalog={catalog} />
        </section>
      )}
    </>
  )
}

/**
 * Ник лицензии занят аккаунтом Hytpotchi. Админ решает:
 * аккаунт его — привязать лицензию; ник чужой — переименовать аккаунт и освободить ник.
 */
function NickConflict({ accountId, nick, expanded, onDone }: { accountId: string; nick: string; expanded: boolean; onDone: (nick: string) => void }) {
  const toast = useStore((s) => s.toast)
  const [show, setShow] = useState(expanded)
  const [to, setTo] = useState(`${nick}_old`.slice(0, 16))
  const [busy, setBusy] = useState<'link' | 'rename' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const validTo = /^[A-Za-z0-9_]{3,16}$/.test(to) && to.toLowerCase() !== nick.toLowerCase()

  async function link() {
    setBusy('link')
    setError(null)
    try {
      await api.adminCall(accountId, 'player/link-microsoft', { nick })
      toast('success', `Лицензия ${nick} привязана к аккаунту`)
      onDone(nick)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function rename() {
    setBusy('rename')
    setError(null)
    try {
      const r = await api.adminCall<{ from: string; to: string }>(accountId, 'player/rename', { nick, to })
      toast('success', `Аккаунт ${r.from} теперь ${r.to}. Ник ${r.from} свободен для лицензии`)
      onDone(r.to)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (!show)
    return (
      <div className="admin-conflict-collapsed">
        <span className="tag">лицензия не привязана</span>
        <span className="muted small">Игрок с лицензией {nick} пишет, что ник занят?</span>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => setShow(true)}>
          Решить конфликт ника
        </button>
      </div>
    )

  return (
    <div className="admin-conflict-box">
      <div>
        <div className="admin-subhead">Лицензия не привязана</div>
        <p className="muted small">Если игрок с лицензией {nick} пишет, что ник занят, решите, чей это аккаунт Hytpotchi.</p>
      </div>
      <div className="admin-conflict-actions">
        <div className="admin-conflict-option">
          <strong>Аккаунт его</strong>
          <span className="muted small">Лицензия {nick} привяжется к этому аккаунту — следующий вход лицензией попадёт в него.</span>
          <span className="spacer" />
          <button className="btn primary sm" disabled={busy !== null} onClick={() => void link()}>
            {busy === 'link' ? <span className="spinner xs dark" /> : <IconCheck size={14} />}
            Аккаунт его — привязать лицензию
          </button>
        </div>
        <div className="admin-conflict-option">
          <strong>Ник чужой</strong>
          <span className="muted small">Аккаунт получит новый ник; скин, плащ, косметика и покупки переедут вместе с ним.</span>
          <span className="admin-warn small">
            У переименованного игрока сменится игровой UUID: на серверах без лицензии у него будет новый инвентарь, а входить придётся под ником {to || '…'}.
          </span>
          <label className="field">
            <span>Новый ник для этого аккаунта</span>
            <input value={to} maxLength={16} spellCheck={false} onChange={(e) => setTo(e.target.value.trim())} />
          </label>
          {!validTo && <span className="admin-bad small">3–16 символов: латиница, цифры и _; не совпадает со старым ником.</span>}
          <ConfirmButton question={`${nick} → ${to}, UUID сменится. Точно?`} yes="Переименовать" disabled={busy !== null || !validTo} onConfirm={() => void rename()}>
            {busy === 'rename' ? <span className="spinner xs" /> : <IconPencil size={14} />}
            Ник чужой — переименовать аккаунт
          </ConfirmButton>
        </div>
      </div>
      {error && (
        <div className="admin-conflict-error" role="alert">
          <IconAlert size={15} />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}

// ---------- Вылеты ----------

interface CrashRow {
  id: string
  at: number
  nick: string | null
  launcher: string
  instance: string
  game: string
  loader: string
  os: string
  cause: string
  exitCode: number | null
  comment: string
}

/** Одинаковые вылеты вместе (ROADMAP 3) */
interface CrashGroup {
  cause: string
  count: number
  players: number
  anon: number
  first: number
  last: number
  games: string[]
  items: CrashRow[]
}

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10
  const m100 = n % 100
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many
}

/** Один отчёт: заголовок и раскрывающийся лог */
function CrashItem({ c, compact, open, opening, onShow }: { c: CrashRow; compact?: boolean; open: string | null; opening: boolean; onShow: () => void }) {
  const toast = useStore((s) => s.toast)
  const isOpen = open !== null
  return (
    <div className={`admin-crash ${isOpen ? 'open' : ''}`}>
      <button className="admin-crash-head" aria-expanded={isOpen} onClick={onShow}>
        {opening ? <span className="spinner xs" /> : <IconChevronRight size={16} className="admin-crash-chevron" />}
        <span className="admin-item-main">
          <span className="admin-item-title">
            {compact ? <strong>{c.nick ?? 'без аккаунта'}</strong> : <strong>{c.cause}</strong>}
            {c.exitCode !== null && <span className="tag">код {c.exitCode}</span>}
          </span>
          <span className="muted small">
            {!compact && <>{c.nick ?? 'без аккаунта'} · </>}
            {c.game} {c.loader} · «{c.instance}» · лаунчер {c.launcher}
          </span>
          {c.comment && <span className="admin-quote small">«{c.comment}»</span>}
        </span>
        <span className="muted small admin-crash-time">{date(c.at)}</span>
      </button>
      {open !== null && (
        <div className="admin-crash-body">
          <div className="row">
            <span className="muted small">
              {c.os} · {c.id}
            </span>
            <span className="spacer" />
            <button
              className="btn ghost sm"
              onClick={() => {
                void navigator.clipboard?.writeText(open)
                toast('success', 'Лог скопирован')
              }}
            >
              <IconCopy size={14} /> Скопировать лог
            </button>
          </div>
          <pre className="admin-log">{open}</pre>
        </div>
      )}
    </div>
  )
}

function CrashesPanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [view, setView] = useState<'groups' | 'all'>('groups')
  const all = useAdmin<{ crashes: CrashRow[] }>(accountId, 'crashes', { limit: 100 })
  const grouped = useAdmin<{ groups: CrashGroup[] }>(accountId, 'crashes', { groups: true })
  const { busy, error, load } = view === 'groups' ? grouped : all
  const data = view === 'groups' ? grouped.data?.groups : all.data?.crashes
  const [open, setOpen] = useState<{ id: string; log: string } | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [group, setGroup] = useState<string | null>(null)
  const [crashQuery,findCrash]=useState('')
  const term=normalized(crashQuery)
  const matchesCrash=(c:CrashRow)=>normalized([c.nick,c.game,c.cause,c.launcher,c.loader,c.os,c.instance,c.comment].join(' ')).includes(term)
  const reports=all.data?.crashes.filter(matchesCrash)??[]
  const causes=grouped.data?.groups.filter(g=>normalized([g.cause,...g.games].join(' ')).includes(term)||g.items.some(matchesCrash))??[]
  const peak=Math.max(1,...causes.map(g=>g.count))

  async function show(id: string) {
    if (open?.id === id) return setOpen(null)
    setOpening(id)
    try {
      const r = await api.adminCall<{ crash: CrashRow & { log: string } }>(accountId, 'crashes', { id })
      setOpen({ id, log: r.crash.log || '(лог пуст)' })
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setOpening(null)
    }
  }

  const item = (c: CrashRow, compact?: boolean) => (
    <CrashItem key={c.id} c={c} compact={compact} open={open?.id === c.id ? open.log : null} opening={opening === c.id} onShow={() => void show(c.id)} />
  )

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconBug size={18} />}
        title="Отчёты о вылетах"
        hint={view === 'groups' ? 'Одинаковые причины вместе: сначала самые частые. Считаются последние 300 отчётов.' : 'Игроки отправляют их кнопкой после вылета игры. Хранятся последние 300.'}
      >
        <div className="segmented" role="group" aria-label="Вид">
          <button className={view === 'groups' ? 'on' : ''} aria-pressed={view === 'groups'} onClick={() => setView('groups')}>
            По причинам
          </button>
          <button className={view === 'all' ? 'on' : ''} aria-pressed={view === 'all'} onClick={() => setView('all')}>
            Все отчёты
          </button>
        </div>
        <RefreshButton busy={busy} onClick={() => void load()} />
      </PanelHead>
      {!data && <Pending busy={busy} error={error} onRetry={() => void load()} />}
      {data?.length === 0 && <Empty icon={<IconBug size={20} />} title="Отчётов пока нет" text="Хорошая новость: никто не жаловался на вылеты." />}
      {!!data?.length && <div className="console-order-filters">
        <input type="search" aria-label="Найти вылет" placeholder="Причина, версия, ник в загруженных отчётах" value={crashQuery} onChange={e=>findCrash(e.target.value)}/>
        <span className="muted small">{view==='groups'?causes.length:reports.length} из {data.length}</span>
      </div>}
      {view === 'all' && reports.length > 0 && <div className="admin-list">{reports.map((c) => item(c))}</div>}
      {view === 'groups' && causes.length > 0 && (
        <div className="admin-list">
          {causes.map((g) => {
            const isOpen = group === g.cause
            const who = [g.players > 0 && `${g.players} ${plural(g.players, 'игрок', 'игрока', 'игроков')}`, g.anon > 0 && `${g.anon} без аккаунта`].filter(Boolean).join(' + ')
            return (
              <div key={g.cause} className={`admin-crash ${isOpen ? 'open' : ''}`}>
                <button className="admin-crash-head" aria-expanded={isOpen} onClick={() => setGroup(isOpen ? null : g.cause)}>
                  <IconChevronRight size={16} className="admin-crash-chevron" />
                  <span className="admin-item-main">
                    <span className="admin-item-title">
                      <strong>{g.cause}</strong>
                      <span className="tag">
                        {g.count} {plural(g.count, 'раз', 'раза', 'раз')}
                      </span>
                    </span>
                    <span className="muted small">
                      {who}
                      {g.games.length > 0 && <> · {g.games.join(', ')}</>}
                    </span>
                    <span className="queue-track" aria-hidden="true"><i style={{width:100*g.count/peak+'%'}}/></span>
                  </span>
                  <span className="muted small admin-crash-time">последний {date(g.last)}</span>
                </button>
                {isOpen && (
                  <div className="admin-crash-group">
                    {g.items.map((c) => item(c, true))}
                    {g.count > g.items.length && <p className="muted small">Показаны последние {g.items.length} — остальные во «Все отчёты».</p>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

// ---------- Админы ----------

type TeamRole = Exclude<AdminRole, 'owner'>

/** Описание роли с сервера (ROADMAP 32); grantBy — кто может выдавать: только владелец, ещё админы, ещё SMM */
interface TeamDef {
  key: TeamRole
  list: string
  name: string
  icon: string
  grantBy: 'owner' | 'staff' | 'smm'
}

type Team = { owners: string[]; defs?: TeamDef[]; meta?: Record<string, Record<string, { by: string; at: number }>> } & Record<string, string[] | undefined>

/** Старый сервер не присылает defs — только пять старых ролей */
const OLD_DEFS: TeamDef[] = [
  { key: 'admin', list: 'admins', name: 'Админ', icon: '🛡️', grantBy: 'owner' },
  { key: 'support', list: 'support', name: 'Поддержка', icon: '💬', grantBy: 'staff' },
  { key: 'modeler', list: 'modelers', name: '3D-модельер', icon: '🧊', grantBy: 'staff' },
  { key: 'smm', list: 'smm', name: 'SMM', icon: '📣', grantBy: 'staff' },
  { key: 'promoter', list: 'promoters', name: 'Блогер', icon: '🎥', grantBy: 'smm' },
]

/** Что может роль — подсказка у галочки */
const ROLE_ABOUT: Record<TeamRole, string> = {
  admin: 'всё, кроме назначения админов и новых ролей',
  support: 'отвечает игрокам, смотрит карточку игрока, блокирует',
  modeler: 'загружает свои 3D-модели и отправляет на рассмотрение',
  smm: 'пишет посты в каналы (публикуете вы), добавляет блогеров',
  promoter: 'свой код для зрителей, процент с их покупок',
  moderator: 'разбирает жалобы на скриншоты, временные блокировки',
  serveradmin: 'список серверов, заявки партнёров, состояние Hytpotchi',
  accountant: 'платежи, выгрузка для «Мой налог», возвраты, выплаты',
  designer: 'делает темы лаунчера и отправляет на рассмотрение',
  organizer: 'события на «Главной», объявления по расписанию, призы',
  partner: 'карточка и статистика своего сервера',
}

/**
 * Команда (ROADMAP 32): у каждого человека — галочки ролей, кто и когда выдал. Ролей может быть
 * несколько. Владельцы заданы на сервере (секрет ADMIN_NICKS).
 */
function AdminsPanel({ accountId, owner }: { accountId: string; owner: boolean }) {
  const toast = useStore((s) => s.toast)
  const { data, setData, busy, error, load } = useAdmin<Team>(accountId, 'admins')
  const [nick, setNick] = useState('')
  // Админов и новые роли назначает только владелец — остальным по умолчанию «Поддержка»
  const [role, setRole] = useState<TeamRole>(owner ? 'admin' : 'support')
  const [saving, setSaving] = useState(false)
  const defs = data?.defs ?? OLD_DEFS
  const [member,findMember]=useState('')
  const [filterRole,chooseRole]=useState('')
  const canGrant = (d: TeamDef) => owner || d.grantBy !== 'owner'

  async function change(body: Record<string, unknown>, done: string) {
    setSaving(true)
    try {
      setData(await api.adminCall(accountId, 'admins', body))
      toast('success', done)
      setNick('')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  // Все люди команды: владельцы первыми, дальше — по нику
  const people = data
    ? [...new Set([...data.owners, ...defs.flatMap((d) => data[d.list] ?? []).sort()])]
    : []
  const nameOf = (r: TeamRole) => defs.find((d) => d.key === r)?.name.toLowerCase() ?? r
  const roleFilter=defs.find(d=>d.key===filterRole)
  const filtered=people.filter(n=>normalized(n).includes(normalized(member))&&(!roleFilter||data?.[roleFilter.list]?.includes(n)))

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconShield size={18} />}
        title="Команда"
        hint="У человека может быть несколько ролей — отметьте галочками. Админ видит всю вкладку. Админов и новые роли (модератор, бухгалтер, админ серверов, дизайнер, организатор, партнёр) назначают только владельцы; поддержку, модельеров и SMM — ещё и админы; блогеров — ещё и SMM. Сотрудников блокирует, им выдаёт предметы и возвращает деньги только владелец. Владельцы заданы на сервере (секрет ADMIN_NICKS)."
      />
      {!data && <Pending busy={busy} error={error} onRetry={() => void load()} />}
      {data && (
        <div className="admin-list">
          <div className="console-order-filters">
            <input type="search" placeholder="Найти сотрудника" aria-label="Найти сотрудника" value={member} onChange={e=>findMember(e.target.value)}/>
            <select aria-label="Фильтр по роли" value={filterRole} onChange={e=>chooseRole(e.target.value)}>
              <option value="">Все роли</option>
              {defs.map(d=><option key={d.key} value={d.key}>{d.name} · {data[d.list]?.length??0}</option>)}
            </select>
            <span className="muted small">{filtered.length} из {people.length}</span>
          </div>
          {filtered.map((n) => {
            const isOwner = data.owners.includes(n)
            return (
              <div key={n} className="admin-item admin-team-row">
                <Avatar nick={n} />
                <div className="admin-item-main">
                  <strong>{n}</strong>
                  {isOwner && (
                    <span className="tag strong">
                      <IconCrown size={13} /> владелец
                    </span>
                  )}
                </div>
                <div className="chips admin-team-roles">
                  {defs.map((d) => {
                    const on = (data[d.list] ?? []).includes(n)
                    const meta = data.meta?.[d.list]?.[n]
                    const title = `${d.name}: ${ROLE_ABOUT[d.key] ?? ''}${meta ? ` · выдал ${meta.by || 'владелец'} ${date(meta.at)}` : ''}`
                    return (
                      <button
                        key={d.key}
                        className={`chip ${on ? 'on' : ''}`}
                        title={title}
                        aria-pressed={on}
                        disabled={saving || !canGrant(d)}
                        onClick={() =>
                          void change(on ? { remove: n, role: d.key } : { add: n, role: d.key }, on ? `${n} больше не ${d.name.toLowerCase()}` : `${n} теперь ${d.name.toLowerCase()}`)
                        }
                      >
                        <span aria-hidden="true">{on ? '☑' : '☐'}</span> {d.icon} {d.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
          {people.length === data.owners.length && <p className="muted small admin-list-note">Кроме владельцев, в команде пока никого.</p>}
        </div>
      )}
      <NickSearch
        value={nick}
        onChange={setNick}
        onSubmit={() => void change({ add: nick.trim(), role }, `${nick.trim()} теперь ${nameOf(role)}`)}
        busy={saving}
        label="Назначить"
        placeholder="Ник игрока"
      >
        <select className="admin-role-select" value={role} onChange={(e) => setRole(e.target.value as TeamRole)} aria-label="Роль">
          {defs.filter(canGrant).map((d) => (
            <option key={d.key} value={d.key}>
              {d.icon} {d.name}
            </option>
          ))}
        </select>
      </NickSearch>
    </section>
  )
}

// ---------- Объявление ----------

function AnnouncePanel({ accountId }: { accountId: string }) {
  const toast = useStore((s) => s.toast)
  const [text, setText] = useState('')
  const [current, setCurrent] = useState<{ text: string; at: number } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api
      .announcement()
      .then((r) => {
        setCurrent(r.announcement)
        setText(r.announcement?.text ?? '')
      })
      .catch(() => {})
      .finally(() => setLoaded(true))
  }, [])

  async function save(value: string) {
    setSaving(true)
    try {
      const r = await api.adminCall<{ announcement: { text: string; at: number } | null }>(accountId, 'announce', { text: value })
      setCurrent(r.announcement)
      setText(r.announcement?.text ?? '')
      toast('success', r.announcement ? 'Объявление опубликовано' : 'Объявление убрано')
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const changed = text.trim() !== (current?.text ?? '')

  return (
    <section className="settings-block">
      <PanelHead icon={<IconMegaphone size={18} />} title="Объявление для всех игроков" hint="Появится на главной у всех лаунчеров в течение пары минут. Например: «Сегодня в 20:00 обновление сервера».">
        {loaded && (current ? <span className="tag strong">опубликовано</span> : <span className="tag">не опубликовано</span>)}
      </PanelHead>
      {!loaded ? (
        <Loading />
      ) : (
        <>
          <label className="field admin-field-flat">
            <span>Текст</span>
            <textarea className="admin-textarea" maxLength={300} rows={3} value={text} placeholder="Что сказать игрокам?" onChange={(e) => setText(e.target.value)} />
          </label>
          <div>
            <div className="admin-subhead">Так увидят игроки</div>
            <div className={`announcement admin-preview ${text.trim() ? '' : 'empty'}`}>
              <span>{text.trim() || 'Объявления не будет'}</span>
            </div>
          </div>
          <div className="row">
            <span className={`muted small ${text.length >= 280 ? 'admin-warn' : ''}`}>{text.length}/300</span>
            <span className="spacer" />
            {current && (
              <ConfirmButton question="Убрать объявление у всех?" yes="Убрать" disabled={saving} onConfirm={() => void save('')}>
                <IconTrash size={14} /> Убрать
              </ConfirmButton>
            )}
            <button className="btn primary sm" disabled={saving || !text.trim() || !changed} onClick={() => void save(text)}>
              {saving ? <span className="spinner xs dark" /> : <IconSend size={14} />}
              {current ? 'Обновить' : 'Опубликовать'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
