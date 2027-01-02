import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useStore } from '../store'
import { api, openExternal, supportsGameOverlay } from '../lib/ipc'
import { createPortal } from 'react-dom'
import { GameOverlay } from '../components/GameOverlay'
import { overlayKey, overlayKeys } from '../lib/overlayKey'
import { presentationPrefs } from '../lib/gamePresentation'
import type { JavaList, SharedOptionsView } from '../lib/types'
import { formatMemory } from '../lib/format'
import { IconBell, IconCoffee, IconDownload, IconFolder, IconGlobe, IconPlay, IconRefresh, IconSettings, IconShield } from '../components/Icons'
import { PageHead } from '../components/PageHead'
import { SharedSkinsSettings } from '../components/SharedSkinsSettings'
import { AppearanceSettings } from '../components/AppearanceSettings'
import { DiskUsage } from '../components/DiskUsage'
import { Trash } from '../components/Trash'
import { NOTICE_META, NOTICE_SETTINGS } from '../lib/notices'

const JAVA_FOR: Record<number, string> = {
  8: 'Minecraft 1.0 – 1.16.5',
  17: 'Minecraft 1.17 – 1.20.4',
  21: 'Minecraft 1.20.5 – 1.21.x',
  25: 'Minecraft 26.1 и новее',
}

/** Разделы экрана — для быстрой навигации сверху */
import {Gamepad2,Palette,Bell,Shirt,Coffee,HardDrive,Info,ChevronRight} from 'lucide-react'
const sectionIcons=[Gamepad2,Palette,Bell,Shirt,Coffee,HardDrive,Info]
const SECTIONS = [
  ['game', 'Игра'],
  ['appearance', 'Внешний вид'],
  ['notify', 'Уведомления'],
  ['skins', 'Скины'],
  ['java', 'Java'],
  ['data', 'Данные'],
  ['about', 'О программе'],
] as const
type SectionId = (typeof SECTIONS)[number][0]

/** Раздел настроек: заголовок с иконкой и описанием, ниже — содержимое */
function Section({
  id,
  icon,
  title,
  desc,
  children,
}: {
  id: SectionId
  icon: ReactNode
  title: string
  desc?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="settings-block" data-section={id}>
      <div className="settings-title">
        <span className="settings-icon">{icon}</span>
        <div>
          <h3>{title}</h3>
          {desc && <p className="muted">{desc}</p>}
        </div>
      </div>
      {children}
    </section>
  )
}

/** Переключатель-строка: заголовок, пояснение и тумблер справа */
function Toggle({
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  title: string
  hint: ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <div className={`setting-row ${disabled ? 'disabled' : ''}`}>
      <div>
        <h3>{title}</h3>
        <p className="muted small">{hint}</p>
      </div>
      <label className="switch">
        <input type="checkbox" aria-label={title} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span />
      </label>
    </div>
  )
}

export function Settings() {
  const system = useStore((s) => s.system)
  const toast = useStore((s) => s.toast)
  const prefs = useStore((s) => s.prefs)
  const setPrefs = useStore((s) => s.setPrefs)
  const features = useStore((s) => s.features)
  const motion = useStore((s) => s.appearance.motion)
  const [java, setJava] = useState<JavaList | null>(null)
  const [installing, setInstalling] = useState<number | null>(null)
  const [discordReady, setDiscordReady] = useState(false)
  const [overlay,setOverlay]=useState(()=>localStorage.getItem('hyt.overlay')!=='off')
  const [previewOverlay,showOverlay]=useState(false)
  const [shortcut,setShortcut]=useState(overlayKey)
  const [gameStyle,setGameStyle]=useState(presentationPrefs)
  function changeStyle(key:keyof typeof gameStyle,value:boolean){
    localStorage.setItem('hyt.game.'+key,value?'on':'off')
    setGameStyle(previous=>({...previous,[key]:value}))
  }
  const [checking, setChecking] = useState(false)
  const [shared, setShared] = useState<SharedOptionsView | null>(null)
  const [sharedBusy, setSharedBusy] = useState(false)
  const [copies, setCopies] = useState<number | null>(null)
  const [active, setActive] = useState<SectionId>('game')
  const screen = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.sharedOptionsGet().then(setShared).catch(() => {})
    api.worldCopiesGet().then(setCopies).catch(() => {})
    api.discordStatus().then((s) => setDiscordReady(s.available)).catch(() => {})
  }, [])

  const load = () => api.javaList().then(setJava).catch((e) => toast('error', (e as Error).message))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [])

  /** Какой раздел сейчас наверху — подсвечиваем его в навигации */
  function onScroll() {
    const el = screen.current
    if (!el) return
    const top = el.getBoundingClientRect().top + 90
    let current: SectionId = SECTIONS[0][0]
    for (const s of el.querySelectorAll<HTMLElement>('[data-section]')) {
      if (s.getBoundingClientRect().top <= top) current = s.dataset.section as SectionId
    }
    // Долистали до конца — последний раздел, даже если он короткий
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) current = SECTIONS[SECTIONS.length - 1][0]
    setActive(current)
  }

  function jump(id: SectionId) {
    const target = screen.current?.querySelector<HTMLElement>(`[data-section="${id}"]`)
    target?.scrollIntoView({ behavior: motion === 'full' ? 'smooth' : 'auto', block: 'start' })
    setActive(id)
  }

  async function toggleShared(on: boolean) {
    setSharedBusy(true)
    try {
      const r = await api.sharedOptionsSet(on)
      setShared(r)
      if (on)
        toast(
          'success',
          r.from
            ? `Запомнили настройки сборки «${r.from}» — их получат остальные при запуске`
            : 'Включено. Сыграйте в любую сборку — её настройки получат остальные',
        )
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSharedBusy(false)
    }
  }

  async function checkUpdates() {
    setChecking(true)
    try {
      const u = await api.updateCheck()
      if (u.version) {
        useStore.setState({ update: { version: u.version } })
      } else {
        toast('success', `У вас последняя версия (${u.currentVersion})`)
      }
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setChecking(false)
    }
  }

  async function install(major: number) {
    setInstalling(major)
    try {
      await api.javaInstall(major)
      toast('success', `Java ${major} готова`)
      await load()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setInstalling(null)
    }
  }

  const managed = new Map((java?.managed ?? []).map((j) => [j.majorVersion, j]))
  const link = (url: string, text: string) => (
    <button className="link-btn" onClick={() => void openExternal(url)}>
      {text}
    </button>
  )

  return (
    <div className="screen settings-screen ux-settings" ref={screen} onScroll={onScroll}>
      <PageHead
        icon={<IconSettings size={20} />}
        title="Настройки"
        subtitle={
          <>
            Hytpotchi {features?.version ?? ''} ·{' '}
            <button className="link-btn" onClick={() => useStore.setState({ whatsNew: true })}>
              что нового
            </button>
          </>
        }
      />

      <div className="settings-layout">
      <nav className="settings-nav" aria-label="Разделы настроек">
        {SECTIONS.map(([id, label],i) => {const Icon=sectionIcons[i];return (
          <button key={id} className={active === id ? 'on' : ''} aria-current={active === id} onClick={() => jump(id)}>
            <Icon size={17}/>{label}<ChevronRight size={13}/>
          </button>
        )})}
      </nav>
      <div className="settings-pages">
      <Section id="game" icon={<IconPlay size={18} />} title="Игра" desc="Как лаунчер ведёт себя при запуске Minecraft.">
        <Toggle
          title="Общие настройки игры"
          hint={
            <>
              Клавиши, звук, язык и графика переносятся во все сборки — не нужно заново настраивать управление в новой. Берутся
              из последней сборки, в которую вы играли.
              {shared?.enabled && shared.from && ` Сейчас — из «${shared.from}».`}
            </>
          }
          checked={!!shared?.enabled}
          disabled={!shared || sharedBusy}
          onChange={(on) => void toggleShared(on)}
        />
        <div className="setting-row" style={{ flexWrap: 'wrap' }}>
          <div>
            <h3>Автокопии миров</h3>
            <p className="muted small">
              Перед запуском лаунчер сохраняет миры, которые изменились. Восстановить копию можно на вкладке «Миры» в сборке. Миры
              больше 4 ГБ копируйте вручную.
            </p>
          </div>
          <div className="segmented" role="group" aria-label="Сколько копий каждого мира хранить">
            {[0, 3, 5, 10].map((n) => (
              <button
                key={n}
                className={copies === n ? 'on' : ''}
                aria-pressed={copies === n}
                disabled={copies === null}
                onClick={() =>
                  void api
                    .worldCopiesSet(n)
                    .then(setCopies)
                    .catch((e) => toast('error', (e as Error).message))
                }
              >
                {n === 0 ? 'Выключить' : n}
              </button>
            ))}
          </div>
        </div>
        <Toggle title="Панорама главного меню Minecraft" hint="При следующем запуске обложка сборки станет фоном меню. Ресурспаки и моды могут заменить её."
          checked={gameStyle.panorama} onChange={v=>changeStyle('panorama',v)}/>
        {supportsGameOverlay && <>
        <Toggle title="Анимация Hytpotchi в игре" hint="Заставка с обложкой сборки и этапами загрузки внутри окна Minecraft."
          checked={gameStyle.intro} onChange={v=>changeStyle('intro',v)}/>
        <Toggle title="На весь экран без рамок" hint="При запуске разворачивает оконный Minecraft на текущем мониторе. Для обычного окна отключите перед запуском."
          checked={gameStyle.borderless} onChange={v=>changeStyle('borderless',v)}/>
        <Toggle title={`Игровой оверлей · Shift + ${shortcut}`}
          hint="Друзья, чат, гардероб и нагрузка на ПК поверх Minecraft. Windows, оконный режим или без рамки. Если игра захватила мышь, сначала откройте меню Esc."
          checked={overlay} onChange={async enabled=>{
            try{
              await api.overlayEnabled(enabled)
              localStorage.setItem('hyt.overlay',enabled?'on':'off')
              setOverlay(enabled)
            }catch(e){useStore.getState().toast('error',String(e))}
          }}/>
        <div className="row" style={{flexWrap:'wrap',gap:12}}>
          <div className="segmented" role="group" aria-label="Горячая клавиша оверлея">
            {overlayKeys.map(key=><button key={key} className={shortcut===key?'on':''} aria-pressed={shortcut===key}
              onClick={async()=>{
                try {
                  await api.overlayEnabled(overlay,key)
                  localStorage.setItem('hyt.overlay.key',key)
                  setShortcut(key)
                } catch(e){useStore.getState().toast('error',String(e))}
              }}>Shift + {key}</button>)}
          </div>
          <button className="btn ghost sm" onClick={()=>showOverlay(true)}>Предпросмотр оверлея</button>
        </div>
        {previewOverlay&&createPortal(<GameOverlay id="" close={()=>showOverlay(false)}/>,document.body)}
        </>}
        <Toggle
          title="Тихий режим во время игры"
          hint="Приостанавливает видео и анимации фона. Обновления лаунчера, объявления и праздники проверим после выхода из игры."
          checked={prefs.quietMode}
          onChange={(quietMode) => setPrefs({ quietMode })}
        />
        {prefs.quietMode && (
          <div className="setting-row" style={{ flexWrap: 'wrap' }}>
            <div>
              <h3>Окно при запуске игры</h3>
              <p className="muted small">Свёрнутое окно вернётся после выхода из последней игры или при вылете.</p>
            </div>
            <div className="segmented" role="group" aria-label="Окно при запуске игры">
              {MINIMIZE_OPTIONS.map(({value, label}) => (
                <button key={value} className={prefs.quietMinimize === value ? 'on' : ''}
                  aria-pressed={prefs.quietMinimize === value} onClick={() => setPrefs({quietMinimize: value})}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        <Toggle
          title="Статус в Discord"
          hint={discordReady ? 'Друзья в Discord увидят, в какую сборку вы играете.' : 'Недоступно в этой сборке лаунчера.'}
          checked={prefs.discord && discordReady}
          disabled={!discordReady}
          onChange={(on) => {
            setPrefs({ discord: on })
            api.discordSetEnabled(on).catch(() => {})
          }}
        />
      </Section>

      <div data-section="appearance">
        <AppearanceSettings />
      </div>

      <Section
        id="notify"
        icon={<IconBell size={18} />}
        title="Уведомления"
        desc="Пока лаунчер открыт, события видны в колокольчике сверху."
      >
        <Toggle
          title="Системные уведомления"
          hint="Когда лаунчер свёрнут или в трее, новые события приходят уведомлением в углу экрана."
          checked={prefs.notifyDesktop}
          onChange={(on) => setPrefs({ notifyDesktop: on })}
        />
        {prefs.notifyDesktop && (
          <div className="notify-kinds">
            {NOTICE_SETTINGS.map((kind) => (
              <label key={kind} className="check">
                <input
                  type="checkbox"
                  checked={prefs.notify[kind] ?? true}
                  onChange={(e) => setPrefs({ notify: { ...prefs.notify, [kind]: e.target.checked } })}
                />
                <span>
                  {NOTICE_META[kind].icon} {NOTICE_META[kind].setting}
                </span>
              </label>
            ))}
          </div>
        )}
      </Section>

      <div data-section="skins">
        <SharedSkinsSettings />
      </div>

      <Section
        id="java"
        icon={<IconCoffee size={18} />}
        title="Java"
        desc="Ставить Java вручную не нужно: лаунчер сам скачивает нужную версию Eclipse Temurin с проверкой SHA-256. Каждая Java скачивается один раз и подходит всем сборкам."
      >
        <div className="java-grid">
          {[8, 17, 21, 25].map((major) => {
            const rt = managed.get(major)
            return (
              <div key={major} className={`java-card ${rt ? 'ready' : ''}`}>
                <div className="java-major">Java {major}</div>
                <div className="muted small">{JAVA_FOR[major]}</div>
                {rt ? (
                  <div className="java-status ok">Установлена · {rt.version}</div>
                ) : (
                  <button className="btn ghost sm" disabled={installing !== null} onClick={() => install(major)}>
                    {installing === major ? (
                      <>
                        <span className="spinner xs" /> Скачиваем…
                      </>
                    ) : (
                      <>
                        <IconDownload size={14} /> Скачать заранее
                      </>
                    )}
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {java && java.system.length > 0 && (
          <p className="muted small">
            Найдено в системе: {java.system.map((j) => `Java ${j.majorVersion}`).join(', ')} — для запуска лаунчер использует свои
            проверенные сборки.
          </p>
        )}
      </Section>

      <Section
        id="data"
        icon={<IconFolder size={18} />}
        title="Данные"
        desc="Версии, библиотеки и ресурсы общие для всех сборок — место на диске не дублируется."
      >
        <div className="row">
          <code className="path">{system?.dataDir ?? '…'}</code>
          <button className="btn ghost" onClick={() => api.openDataFolder()}>
            <IconFolder size={14} /> Открыть папку
          </button>
        </div>
        {system && (
          <div className="service-list">
            <span className="service">Оперативная память: {formatMemory(system.totalMemoryMb)}</span>
            <span className="service">Рекомендуем сборкам: {formatMemory(system.recommendedMemoryMb)}</span>
          </div>
        )}
        <DiskUsage />
        <Trash />
        <div className="settings-sub">
          <IconGlobe size={15} />
          <div>
            <strong>Зеркала загрузок</strong>
            <p className="muted small">
              Если официальный сервер отвечает медленно или соединение зависает, лаунчер берёт тот же файл с зеркала и сверяет
              его по хешу (SHA-1/SHA-256/SHA-512).
            </p>
            <p className="muted small">
              Minecraft, Forge, Fabric, NeoForge — BMCLAPI ({link('https://bmclapidoc.bangbang93.com/', 'bmclapi2.bangbang93.com')}) ·
              Java — TUNA, Университет Цинхуа ({link('https://mirrors.tuna.tsinghua.edu.cn/', 'mirrors.tuna.tsinghua.edu.cn')})
            </p>
          </div>
        </div>
      </Section>

      <Section
        id="about"
        icon={<IconShield size={18} />}
        title="О программе"
        desc={`Hytpotchi ${features?.version ?? ''} — свободный лаунчер Minecraft (GPL-3.0). Не связан с Mojang и Microsoft. Моды предоставляются Modrinth.`}
      >
        {features && (
          <div className="service-list">
            {(
              [
                ['Обновления', features.updater],
                ['Вход через Microsoft', features.microsoft],
                ['Сервер Hytpotchi', features.skinServer],
                ['Статус в Discord', features.discord],
              ] as const
            ).map(([name, on]) => (
              <span key={name} className={`service ${on ? 'on' : ''}`} title={on ? 'Работает' : 'Недоступно в этой сборке'}>
                <span className="service-dot" />
                {name}
              </span>
            ))}
          </div>
        )}
        {features?.updater && (
          <div className="row">
            <button className="btn ghost" disabled={checking} onClick={checkUpdates}>
              {checking ? <span className="spinner xs" /> : <IconRefresh size={14} />} Проверить обновления
            </button>
          </div>
        )}
      </Section>
      </div></div>
    </div>
  )
}
import { MINIMIZE_OPTIONS } from '../lib/quietMode'
