export const questPath = 'config/hytpotchi/quests.json'
export const shapes = ['circle', 'diamond', 'square'] as const
export type Goal = { item: string; count: number; kind?:string; ftbId?:string }
export type Quest = {
  id: string
  title: string
  description: string
  x: number
  y: number
  shape: typeof shapes[number]
  size: number
  requires: string[]
  tasks: Goal[]
  rewards: Goal[]
  icon?: string
}
export type Chapter = { id: string; title: string; color: string; quests: Quest[]; source?:string; originX?:number; originY?:number; campaignId?:string }
export type QuestBook = { format: 1; chapters: Chapter[] }

export function newChapter(n: number): Chapter {
  return { id: crypto.randomUUID(), title: 'Глава ' + n, color: '#62e4b7', quests: [] }
}

export function newQuest(x: number, y: number): Quest {
  return {
    id: crypto.randomUUID(), title: 'Новый квест', description: '', x, y,
    shape: 'diamond', size: 48, requires: [],
    tasks: [{item: 'minecraft:iron_ingot', count: 4}], rewards: [{item: 'xp', count: 10}],
  }
}

// Каждая связь идёт от обязательного квеста к следующему.
export function link(quests: Quest[], from: string, to: string) {
  const target = quests.find(q => q.id === to)
  if (!target || !quests.some(q => q.id === from)) throw Error('Квест не найден')
  if (target.requires.includes(from)) return quests
  const updated = quests.map(q => q === target ? {...q, requires: [...q.requires, from]} : q)
  checkGraph(updated)
  return updated
}

function checkGraph(quests: Quest[]) {
  const remaining = new Map(quests.map(q => [q.id, q.requires.length]))
  const edges = new Map(quests.map(q => [q.id, [] as string[]]))
  for (const q of quests) {
    for (const pre of q.requires) {
      const next = edges.get(pre)
      if (!next || next.includes(q.id)) throw Error('Повторная или потерянная связь')
      next.push(q.id)
    }
  }
  const queue = quests.filter(q => !q.requires.length).map(q => q.id)
  for (const id of queue) {
    for (const next of edges.get(id)!) {
      const left = remaining.get(next)! - 1
      remaining.set(next, left)
      if (!left) queue.push(next)
    }
  }
  if (queue.length !== quests.length) throw Error('Циклическая зависимость квестов')
  return queue
}

/** Располагаем квесты после всех обязательных предшественников. */
export function arrangeQuests(quests: Quest[]): Quest[] {
  const nodes = new Map(quests.map(q => [q.id,q]))
  const depth = new Map<string,number>()
  const rows = new Map<number,number>()
  const positions = new Map<string,{x:number;y:number}>()
  for (const id of checkGraph(quests)) {
    const q = nodes.get(id)!
    const col = q.requires.reduce((n, pre) => Math.max(n, depth.get(pre)! + 1),0)
    depth.set(id,col)
    const row = rows.get(col) ?? 0
    rows.set(col,row+1)
    const x = 96 + col * 184
    const y = 80 + row * 136
    if (x > 10000 || y > 10000) throw Error('Слишком много квестов в одном ряду. Разделите главу.')
    positions.set(id,{x,y})
  }
  return quests.map(q => ({...q,...positions.get(q.id)!}))
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

export function readBook(raw: string): QuestBook {
  const book: QuestBook = JSON.parse(raw)
  if (book?.format !== 1 || !Array.isArray(book.chapters) || !book.chapters.length)
    throw Error('Нужен проект квестов Hytpotchi формата 1')
  const ids = new Set<string>()
  function register(id: string) {
    if (!validName(id) || ids.has(id)) throw Error('Некорректный идентификатор')
    ids.add(id)
  }
  for (const c of book.chapters) {
    register(c.id)
    if(c.campaignId!==undefined&&!validName(c.campaignId))throw Error('Неверная кампания')
    if(c.source!==undefined && (typeof c.source!=='string'|| !/^config\/ftbquests\/quests\/chapters\/[^/\\:]+\.snbt$/i.test(c.source))) throw Error('Неверный путь главы')
    for (const origin of [c.originX,c.originY]) {
      if(origin!==undefined && (!Number.isFinite(origin)||Math.abs(origin)>1e8))throw Error('Неверное начало координат главы')
    }
    if (!validName(c.title) || !/^#[0-9a-f]{6}$/i.test(c.color) || !Array.isArray(c.quests))
      throw Error('Проверьте название и цвет главы')
    for (const q of c.quests) {
      register(q.id)
      if(q.icon!==undefined && typeof q.icon!=='string') throw Error('Некорректная иконка')
      if (!validName(q.title) || typeof q.description !== 'string' || !shapes.includes(q.shape)
        || ![36,48,64].includes(q.size) || ![q.x,q.y].every(n => Number.isFinite(n) && n >= 0 && n <= 10000)
        || !Array.isArray(q.requires) || !Array.isArray(q.tasks) || !Array.isArray(q.rewards))
        throw Error('Проверьте поля квеста «' + q.title + '»')
      for (const g of [...q.tasks,...q.rewards]) {
        if (!validName(g.item) || !Number.isSafeInteger(g.count) || g.count < 1 || (g.kind!==undefined && typeof g.kind!=='string'))
          throw Error('Укажите предмет и целое количество от 1 в «' + q.title + '»')
      }
    }
    checkGraph(c.quests)
  }
  return book
}
