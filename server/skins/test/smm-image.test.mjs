// Картинка в автопосте об обновлении (Telegram sendPhoto, Discord embed). Без картинки — как раньше
import assert from 'node:assert/strict'

const { publishPost } = await import(new URL('../src/smm-publish.ts', import.meta.url).href)
const { UPDATE_IMAGE } = await import(new URL('../src/smm.ts', import.meta.url).href)

const config = {
  telegram: { chat: '@hytpotchi' },
  discord: { webhook: 'https://discord.com/api/webhooks/1/token' },
}
const base = { id: 'p1', author: 'авто', text: 'Вышла Hytpotchi 2.12.0!', link: 'https://example.com/r', status: 'publishing', created: 0, updated: 0 }

function recorder() {
  const calls = []
  const f = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) })
    return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { calls, f }
}

// С картинкой: Telegram шлёт фото с подписью, Discord — embed с картинкой
{
  const { calls, f } = recorder()
  const post = { ...base, channels: ['telegram', 'discord'], image: UPDATE_IMAGE }
  const out = await publishPost(post, ['telegram', 'discord'], config, 'test-token', f)
  assert.equal(out.telegram.ok, true)
  assert.equal(out.discord.ok, true)
  const tg = calls.find((c) => c.url.includes('/sendPhoto'))
  assert.ok(tg, 'Telegram должен звать sendPhoto')
  assert.equal(tg.body.photo, UPDATE_IMAGE)
  assert.ok(tg.body.caption.startsWith('Вышла Hytpotchi 2.12.0!'))
  assert.ok(tg.body.caption.length <= 1024)
  const ds = calls.find((c) => c.url.includes('discord.com'))
  assert.equal(ds.body.embeds[0].image.url, UPDATE_IMAGE)
}

// Без картинки: как раньше — обычное сообщение и без embed
{
  const { calls, f } = recorder()
  const post = { ...base, channels: ['telegram', 'discord'] }
  await publishPost(post, ['telegram', 'discord'], config, 'test-token', f)
  const tg = calls.find((c) => c.url.includes('/sendMessage'))
  assert.ok(tg, 'Telegram должен звать sendMessage')
  assert.ok(tg.body.text.startsWith('Вышла Hytpotchi 2.12.0!'))
  const ds = calls.find((c) => c.url.includes('discord.com'))
  assert.equal(ds.body.embeds, undefined)
}

console.log('OK: картинка в автопосте')
