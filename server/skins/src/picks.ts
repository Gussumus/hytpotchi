/**
 * «Рекомендуем» (ROADMAP 12): подборка модпаков Modrinth для «Главной». Её собирают владелец и админы.
 *
 * Хранится в хабе одним ключом picks:list (без KV — там суточный лимит записей). Название, описание и
 * значок присылает лаунчер админа, когда добавляет сборку по ссылке; есть ли модпак на Modrinth сейчас,
 * проверяет лаунчер игрока и пропавшие не показывает.
 */
import type { StorageLike } from './hub.ts'
import { ServerError } from './servers.ts'

export const MAX_PICKS = 6
const KEY = 'picks:list'

export interface Pick {
  /** Id проекта на Modrinth */
  projectId: string
  title: string
  description: string
  /** Значок на cdn.modrinth.com или пусто */
  icon: string
}

/** Проверить список из админки: не больше MAX_PICKS, без повторов, значки только с Modrinth */
export function cleanPicks(value: unknown): Pick[] {
  if (!Array.isArray(value)) throw new ServerError('Нужен список сборок')
  if (value.length > MAX_PICKS) throw new ServerError(`В подборке не больше ${MAX_PICKS} сборок`)
  const seen = new Set<string>()
  return value.map((raw) => {
    const v = (raw ?? {}) as Record<string, unknown>
    const text = (x: unknown, max: number) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, max) : '')
    const projectId = typeof v.projectId === 'string' ? v.projectId : ''
    if (!/^[A-Za-z0-9]{8}$/.test(projectId)) throw new ServerError('Неверный id модпака Modrinth')
    if (seen.has(projectId)) throw new ServerError('Эта сборка уже есть в подборке')
    seen.add(projectId)
    const title = text(v.title, 80)
    if (!title) throw new ServerError('У сборки нет названия')
    const icon = typeof v.icon === 'string' && /^https:\/\/cdn\.modrinth\.com\/[^\s"'<>\\]{1,300}$/.test(v.icon) ? v.icon : ''
    return { projectId, title, description: text(v.description, 200), icon }
  })
}

export class Picks {
  private storage: StorageLike

  constructor(storage: StorageLike) {
    this.storage = storage
  }

  async list(): Promise<Pick[]> {
    return (await this.storage.get<Pick[]>(KEY)) ?? []
  }

  async save(value: unknown): Promise<Pick[]> {
    const picks = cleanPicks(value)
    await this.storage.put(KEY, picks)
    return picks
  }
}
