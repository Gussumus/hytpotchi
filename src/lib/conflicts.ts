import { api } from './ipc'

/** Перед экспортом и публикацией (ROADMAP 34): предупредить о конфликтах модов. Решает автор, не мы */
export async function confirmConflicts(id: string, action: string) {
  // Проверка не удалась — это не повод мешать сохранить сборку
  const found = await api.modConflicts(id).catch(() => [])
  if (!found.length) return true
  const shown = found.slice(0, 8).join('\n')
  return window.confirm(`Возможно, игра с такими модами не запустится:\n\n${shown}${found.length > 8 ? `\nи ещё ${found.length - 8}` : ''}\n\n${action}`)
}
