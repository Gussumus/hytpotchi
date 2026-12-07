// Текст «Что нового» для релиза на GitHub: берётся из src/lib/whatsnew.ts по номеру версии.
// Он же попадает в latest.json (поле notes), откуда сервер берёт его для автопоста в Telegram, Discord и VK.
// Запуск: node --experimental-strip-types .github/scripts/release-notes.mjs 2.10.1
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const version = (process.argv[2] ?? '').replace(/^v/, '')
const { WHATS_NEW } = await import(pathToFileURL(resolve('src/lib/whatsnew.ts')).href)
const entry = WHATS_NEW[version]
if (entry) {
  const lines = ['## Что нового']
  if (entry.title) lines.push(`**${entry.title}**`)
  for (const item of entry.items) lines.push(`- ${item}`)
  process.stdout.write(lines.join('\n') + '\n')
}
