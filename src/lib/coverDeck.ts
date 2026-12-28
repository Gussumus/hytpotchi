/** Keep existing assignments even when the library gets sorted or filtered. */
export function dealCovers(ids: string[], choices: string[], previous: Map<string,string>, random = Math.random) {
  const counts = new Map(choices.map(id => [id, 0]))
  const result = new Map<string,string>()
  if (!choices.length) return result
  for (const id of ids) {
    const saved = previous.get(id)
    if (saved && counts.has(saved)) {
      result.set(id, saved)
      counts.set(saved, counts.get(saved)! + 1)
    }
  }
  for (const id of ids) {
    if (result.has(id)) continue
    const min = Math.min(...counts.values())
    const pool = choices.filter(key => counts.get(key) === min)
    const key = pool[Math.floor(random() * pool.length)]
    result.set(id,key)
    counts.set(key,min+1)
  }
  return result
}
