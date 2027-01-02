import { create } from 'zustand'
import { assignInstanceScenes } from './lib/instanceScenes'
import { api, events, showWindow, windowAction, marketDemo, isTauri } from './lib/ipc'
import { gamePresentation } from './lib/gamePresentation'
import { migrateQuietPrefs, quietWanted, setQuiet, shouldRestoreWindow, whenAwake, windowActionOnLaunch, type QuietPrefs } from './lib/quietMode'
import { onGameExited, onGameLaunched } from './lib/achievements'
import type {
  Account,
  CrashHint,
  FeaturesStatus,
  FriendsState,
  Instance,
  LaunchProgress,
  NoticeKind,
  PackProgress,
  SystemInfo,
  VersionsList,
} from './lib/types'
import { loaderName } from './lib/format'
import {
  applyAppearance,
  loadAppearance,
  saveAppearance,
  type Appearance,
  type CustomBackground,
} from './lib/appearance'
import { festive, themeOf, type HolidayInfo } from './lib/holiday'
import { referralHello, referralPlayed } from './lib/referral'

export type Screen = 'home' | 'instance' | 'content' | 'studio' | 'friends' | 'skins' | 'cosmetics' | 'accounts' | 'settings' | 'plus' | 'admin'

let libraryTimer: ReturnType<typeof setTimeout> | undefined

export type Modal =
  | { type: 'create' }
  | { type: 'edit'; id: string }
  | { type: 'share'; id: string }
  | { type: 'code' }
  | { type: 'login'; mode?: 'hytpotchi' | 'microsoft'; replace?: { id: string; nick: string } }
  | null

/** Роль во вкладке «Админ»: владелец и админ — всё, «Поддержка» — обращения и игроки, модельер — свои 3D-модели */
export type AdminRole =
  | 'owner'
  | 'admin'
  | 'support'
  | 'modeler'
  | 'smm'
  | 'promoter'
  | 'moderator'
  | 'serveradmin'
  | 'accountant'
  | 'designer'
  | 'organizer'
  | 'partner'
export const ALL_ADMIN_TABS = ['support', 'stats', 'sales', 'models', 'players', 'crashes', 'admins', 'announce']

export interface AdminAccess {
  owner: boolean
  role: AdminRole
  /** Разделы вкладки «Админ», которые видны */
  access: string[]
  /** Непрочитанные обращения в поддержке */
  unread: number
  /** Модели, ждущие рассмотрения (у админов) */
  review: number
  /** Посты SMM, ждущие одобрения (у админов, ROADMAP 31) */
  smmReview: number
  /** Открытые жалобы на скриншоты (модераторам и админам, ROADMAP 33) */
  reports: number
  /** Ник в админке (свой) */
  nick: string
  /** Все роли (ROADMAP 32) */
  roles: AdminRole[]
}

export interface Toast {
  id: number
  kind: 'info' | 'success' | 'error'
  text: string
  action?: { label: string; run: () => void }
}

export interface LogLine {
  text: string
  stderr: boolean
}

export interface Prefs extends QuietPrefs {
  discord: boolean
  /** Праздничное оформление (снег, фон, цвет), когда идёт праздник */
  holiday: boolean
  /** В праздник — зимний фон вместо своего (игрок выбрал свой фон — выключается само) */
  holidayBg: boolean
  /** Уведомления Windows, когда лаунчер свёрнут или в трее (ROADMAP 32) */
  notifyDesktop: boolean
  /** Какие события присылать уведомлением Windows (в колокольчике видны все) */
  notify: Record<NoticeKind, boolean>
}

const DEFAULT_PREFS: Prefs = {
  ...migrateQuietPrefs({}),
  discord: true,
  holiday: true,
  holidayBg: true,
  notifyDesktop: true,
  notify: { gift: true, support: true, friend_request: true, friend_accept: true, announce: true, smm: true, invite: true, playing: true, chat: true },
}

/** Последняя открытая вкладка (сборки, каталога) — чтобы после перезапуска открыть её же */
export function savedTab<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null
    return v && allowed.includes(v) ? v : fallback
  } catch {
    return fallback
  }
}

export function rememberTab(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Хранилище недоступно — просто не запомним
  }
}

function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem('hyt.prefs') ?? '{}') as Partial<Prefs>
    return { ...DEFAULT_PREFS, ...saved, ...migrateQuietPrefs(saved), notify: { ...DEFAULT_PREFS.notify, ...saved.notify } }
  } catch {
    return DEFAULT_PREFS
  }
}

/** Применить оформление игрока, с праздничным цветом поверх, если идёт праздник */
function paint(s: { appearance: Appearance; holiday: HolidayInfo | null; prefs: Prefs }) {
  applyAppearance(festive(s.appearance, themeOf(s.holiday, s.prefs.holiday)))
}

interface State {
  screen: Screen
  instanceTab: string
  modal: Modal
  instances: Instance[]
  selectedId: string | null
  accounts: Account[]
  versions: VersionsList | null
  system: SystemInfo | null
  features: FeaturesStatus | null
  installUpdate: () => Promise<void>
  progress: Record<string, LaunchProgress | undefined>
  startupRepair?: string
  readyGame?: string
  errors: Record<string, string | undefined>
  hints: Record<string, CrashHint | undefined>
  logs: Record<string, LogLine[]>
  toasts: Toast[]
  pack: PackProgress | null
  /** Растёт после установки брошенного файла — списки модов и скинов перечитываются */
  dropTick: number
  prefs: Prefs
  appearance: Appearance
  backgrounds: CustomBackground[]
  friends: FriendsState | null
  loaded: boolean
  /** Права в админке у активного аккаунта (null — нет доступа) */
  admin: AdminAccess | null
  /** Объявление от админов для всех лаунчеров */
  announcement: { text: string; at: number } | null
  /** Праздник, который идёт сейчас (с сервера); оформление — если игрок его не выключил */
  holiday: HolidayInfo | null
  loadHoliday: () => Promise<void>
  /** Последний вылет сборки: можно отправить отчёт */
  crashes: Record<string, { exitCode: number | null; sent?: string } | undefined>
  /** Вышла новая версия лаунчера: плашка сверху. installing — уже скачиваем */
  update: { version: string; installing?: boolean } | null
  dismissUpdate: () => void
  /** Открыть «Что нового» вручную (из «Настроек») — все версии, а не только пропущенные */
  whatsNew: boolean
  checkAdmin: () => Promise<void>
  loadAnnouncement: () => Promise<void>
  markCrashSent: (instanceId: string, reportId: string) => void

  setScreen: (s: Screen) => void
  setInstanceTab: (t: string) => void
  setModal: (m: Modal) => void
  openInstance: (id: string, tab?: string) => void
  select: (id: string) => void
  setPrefs: (p: Partial<Prefs>) => void
  setAppearance: (a: Partial<Appearance>) => void
  loadBackgrounds: () => Promise<void>
  setBackgrounds: (list: CustomBackground[]) => void
  setFriends: (f: FriendsState) => void
  /** Зайти в мир друга: подобрать (или создать) сборку той же версии и запустить с адресом */
  joinWorld: (p: JoinTarget) => Promise<void>
  setPack: (p: PackProgress | null) => void
  toast: (kind: Toast['kind'], text: string, action?: Toast['action']) => void
  dismissToast: (id: number) => void

  init: () => Promise<void>
  refreshInstances: () => Promise<void>
  refreshAccounts: () => Promise<void>
  loadVersions: () => Promise<VersionsList | null>
  launch: (id: string, server?: string, world?: string) => Promise<void>
  stop: (id: string) => Promise<void>
}

export interface JoinTarget {
  friendName: string
  /** Адрес сервера/e4mc; без него — туннель лаунчера к миру друга friendId */
  address?: string | null
  friendId?: string
  mc?: string | null
  loader?: string | null
  /** Хеш сборки друга: если есть — лаунчер сначала поставит такую же сборку */
  pack?: string | null
  /** server — партнёрский сервер (ROADMAP 16): сборка называется как сервер, «Заходим на …» */
  kind?: 'friend' | 'server'
}

let toastSeq = 0

/** Короткий двойной сигнал: новое обращение в поддержку (без файлов — звук собирается на лету) */
function notifySound() {
  try {
    const ctx = new AudioContext()
    for (const [at, freq] of [
      [0, 880],
      [0.16, 1320],
    ]) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + at)
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.14)
      osc.connect(gain).connect(ctx.destination)
      osc.start(ctx.currentTime + at)
      osc.stop(ctx.currentTime + at + 0.15)
    }
    setTimeout(() => void ctx.close(), 600)
  } catch {
    // Нет звука — уведомление всё равно покажется
  }
}
const LOG_LIMIT = 3000

/** Ответ сервера «вкладка не положена» (403 «Нет доступа», вход устарел); остальные ошибки — сбой связи */
const NO_ADMIN = /нет доступа|войти|войдите|сеанс|не подключена|не аккаунт|заблокирован/i
/** Отложенная повторная проверка админки после сбоя связи */
let adminRetry: ReturnType<typeof setTimeout> | null = null
/** Версия, которую игрок скрыл крестиком в этом сеансе */
let dismissedUpdate = ''

let windowMoved = false
let windowQueue = Promise.resolve()
function restoreGameWindow() {
  windowMoved = false
  windowQueue = windowQueue.then(() => showWindow(true)).catch(() => {})
}

const preparingSince = new Map<string,number>()
export const useStore = create<State>((set, get) => ({
  screen: marketDemo?'studio':'home',
  instanceTab: savedTab('hyt.instanceTab', ['mods', 'worlds', 'servers', 'screenshots', 'console'], 'mods'),
  modal: null,
  instances: [],
  selectedId: null,
  accounts: [],
  versions: null,
  system: null,
  features: null,
  progress: {},
  errors: {},
  hints: {},
  logs: {},
  toasts: [],
  pack: null,
  dropTick: 0,
  prefs: loadPrefs(),
  appearance: loadAppearance(),
  backgrounds: [],
  friends: null,
  loaded: false,
  admin: null,
  announcement: null,
  holiday: null,
  crashes: {},
  update: null,
  dismissUpdate: () => {
    dismissedUpdate = get().update?.version ?? dismissedUpdate
    set({ update: null })
  },
  whatsNew: false,

  checkAdmin: async () => {
    const acc = get().accounts.find((a) => a.active)
    if (!acc || (acc.kind === 'microsoft' && !acc.hytpotchi)) {
      set({ admin: null, screen: get().screen === 'admin' ? 'home' : get().screen })
      return
    }
    try {
      const r = await api.adminCall<{
        admin?: boolean
        owner?: boolean
        role?: AdminRole
        roles?: AdminRole[]
        access?: string[]
        unread?: number
        review?: number
        smmReview?: number
        reports?: number
        nick?: string
      }>(acc.id, 'me')
      const before = get().admin?.unread
      const unread = r.unread ?? 0
      // Старый сервер без ролей — админ со всеми разделами
      const role: AdminRole = r.role ?? (r.owner ? 'owner' : 'admin')
      set({
        admin: r.admin
          ? {
              owner: !!r.owner,
              role,
              roles: r.roles ?? [],
              access: r.access ?? ALL_ADMIN_TABS,
              unread,
              review: r.review ?? 0,
              smmReview: r.smmReview ?? 0,
              reports: r.reports ?? 0,
              nick: r.nick ?? acc.username,
            }
          : null,
      })
      // Новое обращение (не при первом запуске — тогда только счётчик). На вкладке «Админ» его и так видно.
      if (r.admin && before !== undefined && unread > before && get().screen !== 'admin') {
        notifySound()
        get().toast('info', unread - before === 1 ? 'Новое обращение в поддержку' : `Новых обращений: ${unread - before}`, {
          label: 'Открыть',
          run: () => get().setScreen('admin'),
        })
      }
    } catch (e) {
      // Вкладку убираем, только если сервер ответил «нет доступа» (роль сняли, токен не тот).
      // Сбой связи (Cloudflare без VPN «замерзает», сервер перезапускается) — оставляем как было и
      // переспрашиваем через 30 с: иначе один таймаут при запуске прятал админку до перезапуска.
      if (NO_ADMIN.test((e as Error).message ?? '')) {
        set({ admin: null, screen: get().screen === 'admin' ? 'home' : get().screen })
      } else if (!adminRetry) {
        adminRetry = setTimeout(() => {
          adminRetry = null
          void get().checkAdmin()
        }, 30_000)
      }
    }
  },

  loadHoliday: async () => {
    try {
      set({ holiday: (await api.holiday()).holiday })
    } catch {
      /* сервер недоступен — обычный вид */
      return
    }
    paint(get())
    // Подарок праздника: сервер выдаёт его аккаунту один раз, повторный запрос ничего не даст
    const { holiday } = get()
    const acc = get().accounts.find((a) => a.active)
    if (!holiday?.gift || !acc || (acc.kind === 'microsoft' && !acc.hytpotchi)) return
    const key = `hyt.gift.${holiday.id}.${holiday.until}.${acc.id}`
    try {
      if (localStorage.getItem(key)) return
    } catch {
      /* ignore */
    }
    try {
      const r = await api.holidayGift(acc.id)
      try {
        localStorage.setItem(key, '1')
      } catch {
        /* ignore */
      }
      if (r.granted && r.gift) {
        get().toast('success', `🎁 Подарок к празднику: «${r.gift.name}» — уже в «Косметике»`, { label: 'Надеть', run: () => get().setScreen('cosmetics') })
      }
    } catch {
      /* попробуем при следующей проверке */
    }
  },

  loadAnnouncement: async () => {
    try {
      set({ announcement: (await api.announcement()).announcement })
    } catch {
      /* сервер недоступен — без объявления */
    }
  },

  markCrashSent: (instanceId, reportId) =>
    set((s) => ({ crashes: { ...s.crashes, [instanceId]: { exitCode: s.crashes[instanceId]?.exitCode ?? null, sent: reportId } } })),

  setScreen: (screen) => set({ screen }),
  setInstanceTab: (instanceTab) => {
    set({ instanceTab })
    rememberTab('hyt.instanceTab', instanceTab)
  },
  setModal: (modal) => set({ modal }),
  openInstance: (id, tab) => {
    get().select(id)
    set((s) => ({ screen: 'instance', instanceTab: tab ?? s.instanceTab }))
  },
  select: (selectedId) => {
    set({ selectedId })
    try {
      localStorage.setItem('hyt.selected', selectedId)
    } catch {
      /* хранилище может быть недоступно */
    }
  },
  setPrefs: (p) => {
    const prefs = { ...get().prefs, ...p }
    set({ prefs })
    paint(get())
    try {
      localStorage.setItem('hyt.prefs', JSON.stringify(prefs))
    } catch {
      /* ignore */
    }
  },
  setAppearance: (patch) => {
    const appearance = { ...get().appearance, ...patch }
    set({ appearance })
    paint(get())
    saveAppearance(appearance)
  },
  loadBackgrounds: async () => {
    try {
      get().setBackgrounds(await api.backgroundList())
    } catch {
      /* без своих фонов — остаются встроенные */
    }
  },
  setBackgrounds: (backgrounds) => {
    set({ backgrounds })
    // Если файл фона удалили — экраны, где он стоял, возвращаются к общему фону
    const ids = new Set(backgrounds.map((b) => `custom:${b.id}`))
    const a = get().appearance
    const alive = (ref: string) => !ref.startsWith('custom:') || ids.has(ref)
    const perScreen = Object.fromEntries(Object.entries(a.perScreen).filter(([, ref]) => ref && alive(ref)))
    const background = alive(a.background) ? a.background : 'preset:default'
    if (background !== a.background || Object.keys(perScreen).length !== Object.keys(a.perScreen).length) {
      get().setAppearance({ background, perScreen })
    }
  },
  setFriends: (friends) => set({ friends }),
  joinWorld: async ({ friendName, address, friendId, mc, loader, pack, kind }) => {
    const { instances, selectedId, toast, launch, refreshInstances, select } = get()
    if (instances.some((i) => i.running)) {
      toast('info', 'Сначала закройте запущенную игру')
      return
    }
    let target: Instance | undefined = instances.find((i) => i.id === selectedId) ?? instances[0]
    if (friendId && pack) {
      // Та же сборка, что у друга: версия, загрузчик и моды
      const job = `friend-${Date.now()}`
      set({ pack: { label: `Готовим сборку ${friendName}`, done: 0, total: 1, job } })
      try {
        target = await api.friendsSyncPack(friendId, get().system?.recommendedMemoryMb ?? 4096, job)
        await refreshInstances()
      } catch (e) {
        toast('error', `Сборку друга поставить не удалось: ${(e as Error).message}`)
        return
      } finally {
        set({ pack: null })
      }
    } else if (mc) {
      const same = (i: Instance) => i.gameVersion === mc && (i.loader ?? null) === (loader ?? null)
      target = instances.find((i) => i.id === selectedId && same(i)) ?? instances.find(same)
      if (!target) {
        try {
          target = await api.instanceCreate({
            name: (kind === 'server' ? friendName : `С ${friendName}`).slice(0, 40),
            gameVersion: mc,
            loader: loader ?? null,
            memoryMb: get().system?.recommendedMemoryMb ?? 4096,
            accent: '#4f9cff',
          })
          await refreshInstances()
          toast('info', `Создана сборка «${target.name}»: Minecraft ${mc}${loader ? ` · ${loaderName(loader)}` : ''}`)
        } catch (e) {
          toast('error', (e as Error).message)
          return
        }
      }
    }
    if (!target) {
      toast('info', 'Создайте сборку, чтобы зайти к другу')
      return
    }
    select(target.id)
    let server = address ?? null
    if (!server) {
      if (!friendId) {
        toast('error', 'Не знаю, куда заходить')
        return
      }
      try {
        // Лаунчер открывает локальный порт и ведёт соединение игры к другу через туннель
        server = await api.friendsJoin(friendId)
      } catch (e) {
        toast('error', (e as Error).message)
        return
      }
    }
    toast('info', kind === 'server' ? `Заходим на ${friendName}…` : `Заходим к ${friendName}…`)
    await launch(target.id, server)
  },
  setPack: (pack) => set({ pack }),

  toast: (kind, text, action) => {
    const id = ++toastSeq
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text, action }] }))
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 10000 : 4500)
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  init: async () => {
    paint(get())
    get().loadBackgrounds()
    const revealGame=(id:string)=>{
      const current=get().progress[id]
      if(current?.stage!=='running'||get().readyGame===id)return
      set({readyGame:id})
      setTimeout(()=>{
        if(get().progress[id]!==current)return
        set(s=>({progress:{...s.progress,[id]:undefined},readyGame:s.readyGame===id?undefined:s.readyGame}))
        const {prefs,instances}=get()
        const action=prefs.quietMode && windowActionOnLaunch(prefs.quietMinimize)
        if(action && instances.some(i=>i.id===id&&i.running)){
          windowMoved=true
          windowQueue=windowQueue.then(()=>action==='hide'?showWindow(false):windowAction('minimize')).catch(()=>{})
        }
      },400)
    }
    events.gameWindow(revealGame)
    events.progress((p) => {
      if(!get().progress[p.instanceId])return
      set((s) => ({ progress: { ...s.progress, [p.instanceId]: p } }))
      if (p.stage === 'running') {
        const started = preparingSince.get(p.instanceId)
        if (started !== undefined) {
          preparingSince.delete(p.instanceId)
          try {
            const key = 'hyt.preparation.' + p.instanceId
            const history = JSON.parse(localStorage.getItem(key) ?? '[]')
            const seconds = Math.round((performance.now() - started)/100)/10
            localStorage.setItem(key,JSON.stringify([seconds,...history].slice(0,10)))
          } catch { /* статистика необязательна */ }
        }
        set((s) => ({
          instances: s.instances.map((i) => (i.id === p.instanceId ? { ...i, running: true } : i)),
        }))
        setTimeout(()=>{if(get().progress[p.instanceId]===p)revealGame(p.instanceId)},45000)
      }
    })
    events.log((l) => {
      if(/OpenAL initialized|Sound engine started|Created: .*atlas|Reloading ResourceManager:/i.test(l.line))revealGame(l.instanceId)
      set((s) => {
        const prev = s.logs[l.instanceId] ?? []
        const next = prev.length >= LOG_LIMIT ? prev.slice(-LOG_LIMIT + 1) : prev.slice()
        next.push({ text: l.line, stderr: l.stderr })
        return { logs: { ...s.logs, [l.instanceId]: next } }
      })
    })
    events.exit((e) => {
      const duringStartup=!!get().progress[e.instanceId]
      onGameExited(e.playedSecs)
      set((s) => ({
        instances: s.instances.map((i) =>
          i.id === e.instanceId ? { ...i, running: false, playtimeSecs: i.playtimeSecs + e.playedSecs } : i,
        ),
        progress: { ...s.progress, [e.instanceId]: undefined },
        readyGame:s.readyGame===e.instanceId?undefined:s.readyGame,
        startupRepair:duringStartup&&e.crashed&&!e.killed?e.instanceId:s.startupRepair,
        hints: { ...s.hints, [e.instanceId]: e.hint ?? undefined },
        crashes: { ...s.crashes, [e.instanceId]: e.crashed ? { exitCode: e.exitCode } : undefined },
      }))
      // Окно возвращаем, когда закрылась последняя игра (или сразу, если игра упала)
      if (shouldRestoreWindow(windowMoved, e.crashed, get().instances.some((i) => i.running))) restoreGameWindow()
      if (e.crashed) {
        const name = get().instances.find((i) => i.id === e.instanceId)?.name ?? 'Игра'
        const text = e.hint ? `${name}: ${e.hint.title}` : `${name} завершилась с ошибкой (код ${e.exitCode})`
        get().toast('error', text, {
          label: 'Отправить отчёт',
          run: () => get().openInstance(e.instanceId),
        })
      }
    })
    events.notice((text) => get().toast('info', text))
    // Событие задачи, которая уже закончилась (пришло после ответа команды), окно не открывает
    events.pack((p) => {
      if (p.job && p.job !== get().pack?.job) return
      set({ pack: p })
    })
    events.friends((f) => set({ friends: f }))
    events.friendInvite((inv) => {
      const what = inv.instance ? ` · ${inv.instance.mc}${inv.instance.loader ? ` ${loaderName(inv.instance.loader)}` : ''}` : ''
      get().toast('info', `${inv.fromNick} зовёт играть${what}${inv.note ? `: «${inv.note}»` : ''}`, {
        label: 'Присоединиться',
        run: () => {
          api.friendsDismiss(inv.id).catch(() => {})
          get().joinWorld({
            friendName: inv.fromNick,
            address: inv.address,
            friendId: inv.from,
            mc: inv.instance?.mc,
            loader: inv.instance?.loader,
            pack: inv.pack,
          })
        },
      })
    })
    api.friendsState().then((f) => set({ friends: f })).catch(() => {})
    api.discordSetEnabled(get().prefs.discord).catch(() => {})

    let saved: string | null = null
    try {
      saved = localStorage.getItem('hyt.selected')
    } catch {
      /* ignore */
    }
    await Promise.all([get().refreshInstances(), get().refreshAccounts()])
    const { instances } = get()
    const selectedId = instances.find((i) => i.id === saved)?.id ?? instances[0]?.id ?? null
    set({ selectedId, loaded: true })
    void get().checkAdmin()
    // Ярлык сборки: просьба могла прийти до загрузки интерфейса или прийти позже — забираем в обоих случаях
    const fromShortcut = async () => {
      const id = await api.launchRequest().catch(() => null)
      if (!id) return
      await get().refreshInstances()
      const inst = get().instances.find((i) => i.id === id)
      if (!inst) return get().toast('error', 'Этой сборки больше нет. Ярлык на рабочем столе можно удалить')
      get().openInstance(id)
      if (inst.running || get().progress[id]) return
      await get().launch(id)
    }
    events.launchRequest(() => void fromShortcut())
    void fromShortcut()
    const announcements = () => whenAwake('announcement', () => void get().loadAnnouncement())
    const holiday = () => whenAwake('holiday', () => void get().loadHoliday())
    announcements()
    holiday()
    void referralHello(get().accounts.find((a) => a.active))
    // Объявление и праздник — раз в 30 минут; админам — раз в 3 минуты (новые обращения).
    // Реже нельзя без ущерба, чаще — дорого: бесплатный Cloudflare даёт 100 тыс. запросов в сутки на всех
    setInterval(announcements, 30 * 60_000)
    setInterval(holiday, 30 * 60_000)
    // Админам — раз в 3 минуты (новые обращения; один такой запрос — 9 обращений к хранилищу сервера);
    // остальным — раз в час, чтобы выданная роль (например, 3D-модельера) появилась без перезапуска
    let adminTicks = 0
    setInterval(() => {
      adminTicks++
      if (get().admin ? adminTicks % 3 === 0 : adminTicks % 60 === 0) void get().checkAdmin()
    }, 60_000)
    api.systemInfo().then((system) => set({ system })).catch(() => {})
    api
      .features()
      .then(async (features) => {
        set({ features })
        if (!features.updater) return
        // latest.json лежит на GitHub, а не на Cloudflare: частая проверка не тратит квоту сервера.
        // Кнопка появляется через несколько минут после выхода версии, без перезапуска.
        let lastCheck = 0
        const check = async () => {
          lastCheck = Date.now()
          const update = await api.updateCheck()
          // Скрытую игроком версию не показываем снова, пока не выйдет следующая
          if (update.version && update.version !== dismissedUpdate && !get().update?.installing) set({ update: { version: update.version } })
        }
        const checkLater = () => whenAwake('updater', () => void check().catch(() => {}))
        checkLater()
        setInterval(checkLater, 10 * 60_000)
        // Вернулся к окну — проверяем сразу, но не чаще раза в 2 минуты
        const wake = () => {
          if (!document.hidden && Date.now() - lastCheck > 2 * 60_000) checkLater()
        }
        window.addEventListener('focus', wake)
        document.addEventListener('visibilitychange', wake)
      })
      .catch(() => {})
  },

  refreshInstances: async () => {
    // «Мои сборки» в аккаунте: через минуту после последней перемены. Без изменений запроса к серверу нет
    clearTimeout(libraryTimer)
    libraryTimer = setTimeout(() => void api.librarySync().catch(() => {}), 60_000)
    try {
      const instances = await api.instanceList()
      assignInstanceScenes(instances.map(i=>i.id))
      set((s) => ({
        instances,
        selectedId: instances.some((i) => i.id === s.selectedId) ? s.selectedId : (instances[0]?.id ?? null),
        screen: s.screen === 'instance' && !instances.some((i) => i.id === s.selectedId) ? 'home' : s.screen,
      }))
    } catch (e) {
      get().toast('error', (e as Error).message)
    }
  },

  refreshAccounts: async () => {
    try {
      const before = get().accounts.find((a) => a.active)?.id
      set({ accounts: await api.accountList() })
      if (get().accounts.find((a) => a.active)?.id !== before || get().loaded) void get().checkAdmin()
    } catch (e) {
      get().toast('error', (e as Error).message)
    }
  },

  loadVersions: async () => {
    const cached = get().versions
    if (cached) return cached
    try {
      const versions = await api.versionList()
      set({ versions })
      return versions
    } catch (e) {
      get().toast('error', (e as Error).message)
      return null
    }
  },

  launch: async (id, server, world) => {
    if(get().progress[id]||get().instances.some(i=>i.id===id&&i.running))return
    if (!get().accounts.some((a) => a.active)) {
      get().toast('info', 'Сначала добавьте аккаунт')
      set({ screen: 'accounts' })
      return
    }
    set((s) => ({
      errors: { ...s.errors, [id]: undefined },
      hints: { ...s.hints, [id]: undefined },
      crashes: { ...s.crashes, [id]: undefined },
      logs: { ...s.logs, [id]: [] },
      progress: {
        ...s.progress,
        [id]: { instanceId: id, stage: 'loader', label: 'Подготовка', done: 0, total: 0 },
      },
    }))
    try {
      preparingSince.set(id,performance.now())
      const inst=get().instances.find(i=>i.id===id)
      const presentation=inst&&isTauri?await gamePresentation(inst).catch(()=>undefined):undefined
      await api.instanceLaunch(id, server, world, presentation).catch(e=>{preparingSince.delete(id);throw e})
      onGameLaunched()
      await get().refreshInstances()
      // «Пригласи друга»: первый запуск игры — награда за приглашение
      void referralPlayed(get().accounts.find((a) => a.active)).then(
        (got) => got && get().toast('success', '🎁 Награда за приглашение — уже в «Косметике»', { label: 'Надеть', run: () => get().setScreen('cosmetics') }),
      )
    } catch (e) {
      const message = (e as Error).message
      set((s) => ({
        errors: { ...s.errors, [id]: message==='LAUNCH_CANCELLED'?undefined:message },
        startupRepair:message==='LAUNCH_CANCELLED'?s.startupRepair:id,
        progress: { ...s.progress, [id]: undefined },
      }))
      if(message==='LAUNCH_CANCELLED'){get().toast('info','Запуск отменён');return}
      get().toast('error', message)
    }
  },

  installUpdate: async () => {
    const version = get().update?.version ?? ''
    set({ update: { version, installing: true } })
    try {
      await api.updateInstall()
    } catch (e) {
      set({ update: version ? { version } : null })
      get().toast('error', (e as Error).message)
    }
  },

  stop: async (id) => {
    try {
      await api.instanceStop(id)
    } catch (e) {
      get().toast('error', (e as Error).message)
    }
  },
}))

useStore.subscribe((s, prev) => {
  if (s.instances === prev.instances && s.prefs === prev.prefs) return
  const quiet = quietWanted(s.prefs, s.instances)
  setQuiet(quiet)
  if (windowMoved && (!quiet || s.prefs.quietMinimize === 'none')) restoreGameWindow()
})

export const selectedInstance = (s: State) => s.instances.find((i) => i.id === s.selectedId) ?? null
export const activeAccount = (s: State) => s.accounts.find((a) => a.active) ?? null
