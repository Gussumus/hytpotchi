/**
 * Тихий режим во время игры (ROADMAP 45).
 *
 * Пока запущена хотя бы одна игра, лаунчер не мешает ей: откладывает фоновые проверки
 * (обновление лаунчера, объявления, праздник), останавливает видео и анимации фона и, по выбору
 * игрока, сворачивается в трей или на панель задач. Игра закрылась — всё возвращается,
 * отложенное выполняется один раз.
 *
 * Модуль без React и без ipc: его проверяют тесты (tools/quiet-mode.test.mjs).
 * Другая фоновая работа лаунчера тоже может спросить isQuietNow() или отложить себя через whenAwake().
 */

/** Куда убрать окно на время игры */
export type QuietMinimize = 'tray' | 'taskbar' | 'none'

export const MINIMIZE_OPTIONS: { value: QuietMinimize; label: string }[] = [
  { value: 'tray', label: 'В трей' },
  { value: 'taskbar', label: 'На панель задач' },
  { value: 'none', label: 'Не сворачивать' },
]

export interface QuietPrefs {
  quietMode: boolean
  quietMinimize: QuietMinimize
}

/** Тихий режим нужен: включён в настройках и идёт игра */
export function quietWanted(prefs: Pick<QuietPrefs, 'quietMode'>, instances: readonly { running?: boolean }[]): boolean {
  return prefs.quietMode && instances.some((i) => i.running)
}

/**
 * Настройки из старой версии: была галочка «Скрывать лаунчер во время игры» (hideOnLaunch).
 * Она означала «в трей» — переносим её в новый выбор. Новые игроки: тихий режим включён, окно не сворачивается.
 */
export function migrateQuietPrefs(saved: Record<string, unknown>): QuietPrefs {
  const quietMode = typeof saved.quietMode === 'boolean' ? saved.quietMode : true
  const choice = saved.quietMinimize
  const quietMinimize: QuietMinimize =
    choice === 'tray' || choice === 'taskbar' || choice === 'none' ? choice : saved.hideOnLaunch === true ? 'tray' : 'none'
  return { quietMode, quietMinimize }
}

/** Что сделать с окном при запуске игры: спрятать в трей, свернуть на панель или ничего */
export function windowActionOnLaunch(minimize: QuietMinimize): 'hide' | 'minimize' | null {
  if (minimize === 'tray') return 'hide'
  if (minimize === 'taskbar') return 'minimize'
  return null
}

/** Вернуть окно, когда игра закрылась: только если его убирали и игр больше нет (или игра упала) */
export function shouldRestoreWindow(hidden: boolean, crashed: boolean, anyRunning: boolean): boolean {
  return hidden && (crashed || !anyRunning)
}

// ---------- Отложенная фоновая работа ----------

let quiet = false
const deferred = new Map<string, () => void>()

export function isQuietNow(): boolean {
  return quiet
}

/**
 * Выполнить фоновую задачу сейчас, а в тихом режиме — отложить до выхода из игры.
 * Одинаковый key не копится: после игры задача выполнится один раз (последний вариант).
 */
export function whenAwake(key: string, task: () => void): void {
  if (quiet) deferred.set(key, task)
  else task()
}

/** Включить или выключить тихий режим. При выключении выполняет отложенное. */
export function setQuiet(on: boolean): void {
  if (on === quiet) return
  quiet = on
  if (typeof document !== 'undefined') {
    if (on) document.documentElement.dataset.quiet = '1'
    else delete document.documentElement.dataset.quiet
  }
  if (on) return
  const tasks = [...deferred.values()]
  deferred.clear()
  for (const task of tasks) {
    try {
      task()
    } catch {
      // Одна сломанная задача не мешает остальным
    }
  }
}

/** Сколько задач ждёт конца игры (для тестов) */
export function deferredCount(): number {
  return deferred.size
}
