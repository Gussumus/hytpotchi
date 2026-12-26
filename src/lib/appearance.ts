import { convertFileSrc } from '@tauri-apps/api/core'
import { scenes } from './localArt'
import type { Screen } from '../store'

/** Свой фон, сохранённый бэкендом в <данные>/backgrounds */
export interface CustomBackground {
  id: string
  name: string
  kind: 'image' | 'video'
  path: string
  file: string
}

/** 'preset:<id>' — встроенный градиент, 'custom:<id>' — свой файл */
export type BgRef = string

export type MotionLevel = 'full' | 'reduced' | 'off'

/** Купленная тема (ROADMAP 20): цвета фона, карточек и текста. Акцент, затемнение, размытие
 *  и фон тема ставит в обычные поля — их можно подправить и после */
export interface ThemeLook {
  id: string
  name: string
  bg: string
  surface: string
  text: string
}

export interface Appearance {
  /** Фон по умолчанию для всех экранов */
  background: BgRef
  /** Свой фон для отдельных экранов; нет ключа — как везде */
  perScreen: Partial<Record<Screen, BgRef>>
  /** Затемнение фона, % */
  dim: number
  /** Размытие фона, px */
  blur: number
  /** Непрозрачность панелей поверх фона, % */
  panel: number
  /** Цвет акцента (кнопки, переключатели, подсветка) */
  accent: string
  /** Масштаб интерфейса, % */
  scale: number
  /** Скругление углов: множитель к стандартному */
  roundness: number
  showHelper: boolean
  motion: MotionLevel
  /** Фон слегка следует за мышью */
  parallax: boolean
  /** Ставить видеофон на паузу, пока идёт игра */
  pauseVideoInGame: boolean
  /** Купленная тема; нет — стандартные цвета */
  theme?: ThemeLook | null
}

export const SCREEN_LABELS: Record<Screen, string> = {
  home: 'Главная',
  instance: 'Сборка',
  content: 'Каталог',
  studio: 'Studio',
  friends: 'Друзья',
  skins: 'Скины',
  cosmetics: 'Косметика',
  accounts: 'Аккаунты',
  settings: 'Настройки',
  plus: 'Plus',
  admin: 'Админ',
}

export interface Preset {
  id: string
  name: string
  /** CSS-фон слоя */
  css: string
  /** Медленно «дышит» */
  animated?: boolean
}

export const PRESETS: Preset[] = [
  {
    id: 'default',
    name: 'Стандартный',
    css: 'radial-gradient(900px 500px at 85% -10%, rgba(61,220,132,.09), transparent 60%), radial-gradient(700px 500px at -10% 110%, rgba(79,140,255,.07), transparent 60%), #0a0c10',
  },
  ...scenes.map(({ id, name, url }) => ({ id, name, css: `url("${url}") 68% center / cover no-repeat` })),
  {
    id: 'accent',
    name: 'Под акцент',
    css: 'radial-gradient(1000px 600px at 80% -10%, rgba(var(--mint-rgb),.22), transparent 60%), radial-gradient(800px 600px at 0% 110%, rgba(var(--mint-rgb),.10), transparent 60%), #090b0f',
  },
  {
    id: 'night',
    name: 'Ночь',
    css: 'radial-gradient(1100px 700px at 75% 0%, #1d2a5c 0%, transparent 60%), radial-gradient(900px 700px at 10% 100%, #2a1647 0%, transparent 60%), #070812',
    animated: true,
  },
  {
    id: 'sunset',
    name: 'Закат',
    css: 'radial-gradient(1000px 650px at 85% 110%, #ff7a45cc 0%, transparent 55%), radial-gradient(900px 600px at 10% 0%, #6b2a7a 0%, transparent 60%), linear-gradient(180deg, #1b1027, #2b1420)',
    animated: true,
  },
  {
    id: 'ocean',
    name: 'Океан',
    css: 'radial-gradient(1000px 700px at 20% 0%, #0f5d78 0%, transparent 60%), radial-gradient(900px 700px at 100% 100%, #0b3b6e 0%, transparent 60%), #04121a',
    animated: true,
  },
  {
    id: 'aurora',
    name: 'Сияние',
    css: 'radial-gradient(800px 420px at 30% 10%, #1fd39a66 0%, transparent 60%), radial-gradient(700px 420px at 70% 25%, #7c4dff55 0%, transparent 60%), radial-gradient(900px 600px at 50% 120%, #0e3b4a 0%, transparent 60%), #050a10',
    animated: true,
  },
  {
    id: 'forest',
    name: 'Лес',
    css: 'radial-gradient(1000px 700px at 80% 0%, #2f5d2c 0%, transparent 60%), radial-gradient(900px 700px at 0% 100%, #18361f 0%, transparent 60%), #070d08',
  },
  {
    id: 'ember',
    name: 'Нижний мир',
    css: 'radial-gradient(1000px 650px at 50% 120%, #b3261e 0%, transparent 60%), radial-gradient(700px 500px at 90% 0%, #4a0f12 0%, transparent 60%), #120506',
    animated: true,
  },
  { id:'nebula',name:'Туманность',css:'radial-gradient(ellipse at 75% 15%,#4a3176,transparent 58%),radial-gradient(ellipse at 5% 90%,#233461,transparent 65%),#0b0917',animated:true },
  { id:'end',name:'Край',css:'radial-gradient(ellipse at 70% 105%,#504068,transparent 62%),linear-gradient(125deg,#0d0915,#241134 80%,#150e28)',animated:true },
  { id:'frost',name:'Иней',css:'radial-gradient(ellipse at 80% 10%,#295071,transparent 55%),linear-gradient(155deg,#172332,#091322)',animated:true },
  { id:'sakura',name:'Сакура',css:'radial-gradient(ellipse at 25% 80%,#612c4a,transparent 70%),linear-gradient(130deg,#301830,#121123)',animated:true },
  { id:'oled',name:'OLED',css:'#000' },
  { id: 'plain', name: 'Однотонный', css: 'var(--bg)' },
]

export const ACCENT_PRESETS = ['#3ddc84', '#4f9cff', '#8b7bff', '#c06bff', '#ff6fb1', '#ff5d6c', '#ff9f43', '#ffd23f', '#2ed3d3']

export const DEFAULT_APPEARANCE: Appearance = {
  background: 'preset:default',
  perScreen: {},
  dim: 35,
  blur: 0,
  panel: 55,
  accent: '#3ddc84',
  scale: 100,
  roundness: 1,
  showHelper: true,
  motion: 'full',
  parallax: false,
  pauseVideoInGame: true,
  theme: null,
}

const HEX = /^#[0-9a-f]{6}$/i

function cleanTheme(t: unknown): ThemeLook | null {
  if (!t || typeof t !== 'object') return null
  const v = t as Record<string, unknown>
  if (typeof v.id !== 'string' || typeof v.name !== 'string') return null
  if (![v.bg, v.surface, v.text].every((c) => typeof c === 'string' && HEX.test(c))) return null
  return { id: v.id, name: v.name, bg: v.bg as string, surface: v.surface as string, text: v.text as string }
}

const KEY = 'hyt.appearance'

const clamp = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d

export function loadAppearance(): Appearance {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Appearance>
    const d = DEFAULT_APPEARANCE
    return {
      ...d,
      ...raw,
      perScreen: raw.perScreen && typeof raw.perScreen === 'object' ? raw.perScreen : {},
      dim: clamp(raw.dim, 0, 90, d.dim),
      blur: clamp(raw.blur, 0, 30, d.blur),
      panel: clamp(raw.panel, 10, 100, d.panel),
      scale: clamp(raw.scale, 80, 130, d.scale),
      roundness: clamp(raw.roundness, 0, 2, d.roundness),
      accent: /^#[0-9a-f]{6}$/i.test(raw.accent ?? '') ? raw.accent! : d.accent,
      showHelper: raw.showHelper !== false,
      motion: raw.motion === 'reduced' || raw.motion === 'off' ? raw.motion : 'full',
      theme: cleanTheme(raw.theme),
    }
  } catch {
    return DEFAULT_APPEARANCE
  }
}

export function saveAppearance(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a))
  } catch {
    /* хранилище недоступно — настройки просто не переживут перезапуск */
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function luminance([r, g, b]: [number, number, number]) {
  const ch = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
}

/** Применить настройки к документу: CSS-переменные, масштаб, уровень анимаций */
export function applyAppearance(a: Appearance) {
  const root = document.documentElement
  const rgb = hexToRgb(a.accent)
  const [r, g, b] = rgb
  root.style.setProperty('--mint', a.accent)
  root.style.setProperty('--mint-rgb', `${r}, ${g}, ${b}`)
  root.style.setProperty('--mint-2', `color-mix(in srgb, ${a.accent}, #000 25%)`)
  // Текст на кнопках акцентного цвета: тёмный на светлом, белый на тёмном
  root.style.setProperty('--mint-ink', luminance(rgb) > 0.32 ? '#06140d' : '#ffffff')
  root.style.setProperty('--bg-dim', String(a.dim / 100))
  root.style.setProperty('--bg-blur', `${a.blur}px`)
  root.style.setProperty('--panel-alpha', String(a.panel / 100))
  root.style.setProperty('--radius', `${Math.round(14 * a.roundness)}px`)
  root.style.setProperty('--radius-sm', `${Math.round(10 * a.roundness)}px`)
  root.style.setProperty('--round', String(a.roundness))
  root.style.zoom = a.scale === 100 ? '' : String(a.scale / 100)
  root.dataset.motion = a.motion
  applyTheme(a.theme ?? null)
}

const THEME_VARS = ['--bg', '--bg-2', '--text', '--muted', '--faint', '--panel-rgb', '--side-rgb', '--card-rgb']

/** Цвета темы: фон, карточки и текст. Без темы — значения из styles.css */
export function applyTheme(t: ThemeLook | null) {
  const root = document.documentElement
  if (!t) {
    for (const v of THEME_VARS) root.style.removeProperty(v)
    delete root.dataset.theme
    return
  }
  const rgb = (hex: string) => hexToRgb(hex).join(', ')
  root.style.setProperty('--bg', t.bg)
  root.style.setProperty('--bg-2', `color-mix(in srgb, ${t.bg}, ${t.surface} 50%)`)
  root.style.setProperty('--text', t.text)
  root.style.setProperty('--muted', `color-mix(in srgb, ${t.text}, ${t.bg} 38%)`)
  root.style.setProperty('--faint', `color-mix(in srgb, ${t.text}, ${t.bg} 60%)`)
  root.style.setProperty('--panel-rgb', rgb(t.bg))
  root.style.setProperty('--side-rgb', rgb(t.bg))
  root.style.setProperty('--card-rgb', rgb(t.surface))
  root.dataset.theme = t.id
}

/** Анимации выключены пользователем или системой */
export function motionReduced(): boolean {
  if (document.documentElement.dataset.quiet === '1') return true
  const level = document.documentElement.dataset.motion
  if (level === 'off' || level === 'reduced') return true
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

export function bgFor(a: Appearance, screen: Screen): BgRef {
  return a.perScreen[screen] ?? a.background
}

export function customSrc(bg: CustomBackground): string {
  if (bg.path.startsWith('data:') || bg.path.startsWith('blob:')) return bg.path
  return '__TAURI_INTERNALS__' in window ? convertFileSrc(bg.path) : ''
}
