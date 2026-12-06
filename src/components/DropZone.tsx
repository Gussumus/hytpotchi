import { useEffect, useRef, useState } from 'react'
import { selectedInstance, useStore } from '../store'
import { api, isTauri, on } from '../lib/ipc'
import { mockDrop } from '../lib/mock'
import { loaderName } from '../lib/format'
import type { DroppedFile } from '../lib/types'
import { IconPackage, IconPuzzle, IconShirt } from './Icons'

/**
 * Перетаскивание файлов в окно: подсказка поверх лаунчера, пока файл над окном, и установка
 * после броска. Пути знает только бэкенд (commands/drop.rs) — сюда приходят номера и имена.
 */
export function DropZone() {
  const [over, setOver] = useState(false)
  const inst = useStore(selectedInstance)
  const busy = useRef(false)

  // Подсказка: в Tauri — события окна, в браузере (демо) — обычный drag-and-drop
  useEffect(() => {
    if (isTauri) {
      let unlisten: (() => void) | null = null
      let disposed = false
      void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
        getCurrentWebview()
          .onDragDropEvent((e) => setOver(e.payload.type === 'enter' || e.payload.type === 'over'))
          .then((fn) => (disposed ? fn() : (unlisten = fn))),
      )
      return () => {
        disposed = true
        unlisten?.()
      }
    }
    let depth = 0
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setOver(true)
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setOver(false)
    }
    const dragover = (e: DragEvent) => hasFiles(e) && e.preventDefault()
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setOver(false)
      mockDrop([...(e.dataTransfer?.files ?? [])].map((f) => f.name))
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', dragover)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', dragover)
      window.removeEventListener('drop', drop)
    }
  }, [])

  // Бросили: ставим файлы по очереди, о каждом — сообщение
  useEffect(
    () =>
      on<DroppedFile[]>('files-dropped', (files) => {
        setOver(false)
        if (busy.current) {
          useStore.getState().toast('error', 'Подождите, предыдущие файлы ещё ставятся')
          return
        }
        busy.current = true
        void importAll(files).finally(() => (busy.current = false))
      }),
    [],
  )

  if (!over) return null
  return (
    <div className="drop-overlay" aria-live="polite">
      <div className="drop-card">
        <strong>Отпустите, чтобы добавить</strong>
        <div className="drop-kinds">
          <span className={inst?.loader ? '' : 'off'}>
            <IconPuzzle size={18} />
            <b>.jar</b> мод →{' '}
            {inst?.loader ? `в «${inst.name}» (${loaderName(inst.loader)} ${inst.gameVersion})` : 'сначала выберите сборку с загрузчиком'}
          </span>
          <span>
            <IconPackage size={18} />
            <b>.mrpack</b> модпак → новая сборка
          </span>
          <span>
            <IconShirt size={18} />
            <b>.png</b> скин → в библиотеку
          </span>
        </div>
      </div>
    </div>
  )
}

async function importAll(files: DroppedFile[]) {
  const st = useStore.getState()
  const memory = st.system?.recommendedMemoryMb ?? 6144
  let changed = false
  for (const f of files) {
    if (f.kind === 'unknown') {
      st.toast('error', `${f.name}: лаунчер принимает только .jar, .mrpack и .png`)
      continue
    }
    const inst = selectedInstance(useStore.getState())
    try {
      const r = await api.dropImport(f.index, {
        instanceId: f.kind === 'mod' ? inst?.id : undefined,
        variant: 'classic',
        accent: '#ff7a59',
        memoryMb: memory,
      })
      changed = true
      if (r.kind === 'mod') st.toast('success', `${r.name} — в «${r.instance}»`)
      else if (r.kind === 'skin') st.toast('success', `Скин «${r.name}» добавлен в библиотеку`)
      else {
        await st.refreshInstances()
        st.openInstance(r.instance.id, 'mods')
        st.toast('success', `Модпак «${r.instance.name}» установлен — можно играть`)
      }
    } catch (e) {
      st.toast('error', `${f.name}: ${(e as Error).message}`)
    } finally {
      if (f.kind === 'modpack') st.setPack(null)
    }
  }
  if (changed) useStore.setState((s) => ({ dropTick: s.dropTick + 1 }))
}
