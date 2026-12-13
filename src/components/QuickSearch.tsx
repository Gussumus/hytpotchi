import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore, type Screen } from '../store'
import { SCREEN_LABELS } from '../lib/appearance'
import { loaderName } from '../lib/format'
import { IconPlay, IconPlus, IconSearch } from './Icons'

/** Вкладки по порядку бокового меню — для Ctrl+1…9 и Ctrl+0 (десятая) */
const SCREENS: Screen[] = ['home', 'content', 'studio', 'friends', 'skins', 'cosmetics', 'accounts', 'plus', 'settings', 'admin']

/** Открыть поиск из любого места (кнопка в боковом меню) */
const OPEN_EVENT = 'hyt-quick-search'
export const openQuickSearch = () => window.dispatchEvent(new Event(OPEN_EVENT))

interface Item {
  id: string
  title: string
  hint: string
  /** Что набирать, кроме названия */
  keywords?: string
  kind: 'screen' | 'instance' | 'action'
  run: () => void
}

/** Сравнение без регистра и «ё» */
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е')

/**
 * Быстрый поиск (Ctrl+K): вкладки, сборки и частые действия в одном списке.
 * Здесь же горячие клавиши: Ctrl+1…9, Ctrl+0 — вкладки по порядку меню.
 */
export function QuickSearch() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const instances = useStore((s) => s.instances)
  const staff = useStore((s) => !!s.admin)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      if (e.code === 'KeyK') {
        e.preventDefault()
        setOpen((v) => !v)
        return
      }
      const n = /^Digit([0-9])$/.exec(e.code)
      // Пока открыто окно (настройки сборки, вход и т.п.), вкладку под ним не меняем
      if (n && !document.querySelector('.modal-backdrop')) {
        const screen = SCREENS[(Number(n[1]) + 9) % 10]
        if (screen === 'admin' && !useStore.getState().admin) return
        e.preventDefault()
        setOpen(false)
        useStore.getState().setScreen(screen)
      }
    }
    const onOpen = () => setOpen(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(OPEN_EVENT, onOpen)
    }
  }, [])

  useEffect(() => {
    if (open) {
      setQuery('')
      setIndex(0)
      // Поле появляется в этом же кадре — фокус после отрисовки
      requestAnimationFrame(() => input.current?.focus())
    }
  }, [open])

  const items = useMemo<Item[]>(() => {
    const st = useStore.getState()
    const close = (fn: () => void) => () => {
      setOpen(false)
      fn()
    }
    const screens: Item[] = SCREENS.filter((s) => s !== 'admin' || staff).map((s, i) => ({
      id: `screen:${s}`,
      title: SCREEN_LABELS[s],
      hint: i < 10 ? `Ctrl+${(i + 1) % 10}` : '',
      kind: 'screen',
      run: close(() => st.setScreen(s)),
    }))
    const builds: Item[] = instances.flatMap((inst) => [
      {
        id: `play:${inst.id}`,
        title: `Играть: ${inst.name}`,
        hint: `${loaderName(inst.loader)} ${inst.gameVersion}`,
        keywords: `${inst.name} запустить play`,
        kind: 'instance' as const,
        run: close(() => void st.launch(inst.id)),
      },
      {
        id: `open:${inst.id}`,
        title: inst.name,
        hint: 'Открыть сборку',
        keywords: `${inst.gameVersion} ${loaderName(inst.loader)}`,
        kind: 'instance' as const,
        run: close(() => st.openInstance(inst.id)),
      },
    ])
    const actions: Item[] = [
      {
        id: 'new',
        title: 'Новая сборка',
        hint: 'Vanilla, Fabric, Forge, NeoForge, Quilt',
        keywords: 'создать',
        kind: 'action',
        run: close(() => st.setModal({ type: 'create' })),
      },
      {
        id: 'whatsnew',
        title: 'Что нового',
        hint: 'Изменения в последних версиях',
        keywords: 'обновление версия',
        kind: 'action',
        run: close(() => useStore.setState({ whatsNew: true })),
      },
    ]
    return [...screens, ...builds, ...actions]
  }, [instances, staff])

  const found = useMemo(() => {
    const q = norm(query.trim())
    if (!q) return items.filter((i) => i.kind !== 'instance' || i.id.startsWith('play:'))
    const words = q.split(/\s+/)
    return items.filter((i) => {
      const text = norm(`${i.title} ${i.hint} ${i.keywords ?? ''}`)
      return words.every((w) => text.includes(w))
    })
  }, [items, query])

  useEffect(() => setIndex(0), [query])
  useEffect(() => {
    list.current?.querySelector('.qs-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  if (!open) return null

  function onKey(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIndex((i) => Math.min(i + 1, found.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      found[index]?.run()
    }
  }

  return (
    <div className="qs-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="qs" role="dialog" aria-label="Быстрый поиск" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <div className="qs-input">
          <IconSearch size={17} />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Вкладка, сборка или действие…"
            aria-label="Что найти"
          />
          <kbd>Esc</kbd>
        </div>
        <div className="qs-list" ref={list} role="listbox">
          {found.map((item, i) => (
            <button
              key={item.id}
              role="option"
              aria-selected={i === index}
              className={`qs-item ${i === index ? 'on' : ''}`}
              onMouseMove={() => setIndex(i)}
              onClick={item.run}
            >
              <span className={`qs-icon ${item.kind}`}>
                {item.id.startsWith('play:') ? (
                  <IconPlay size={14} />
                ) : item.id === 'new' ? (
                  <IconPlus size={14} />
                ) : (
                  item.title.slice(0, 1)
                )}
              </span>
              <span className="qs-title">{item.title}</span>
              <span className="qs-hint">{item.hint}</span>
            </button>
          ))}
          {found.length === 0 && <div className="qs-empty muted">Ничего не нашлось</div>}
        </div>
        <div className="qs-foot muted small">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> выбрать
          </span>
          <span>
            <kbd>Enter</kbd> открыть
          </span>
          <span>
            <kbd>Ctrl</kbd>+<kbd>K</kbd> открыть поиск
          </span>
        </div>
      </div>
    </div>
  )
}
