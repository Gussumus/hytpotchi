/**
 * Отправка одобренного поста SMM (ROADMAP 31) в каналы Hytpotchi. Вызывается из админки воркера
 * (smm/publish), настройки каналов — из хаба (smm.ts), бот Telegram — секрет TELEGRAM_TOKEN.
 *
 *   Telegram — бот должен быть администратором канала (право «Публикация сообщений»).
 *   Discord  — вебхук канала: «Настройки канала» → «Интеграция» → «Вебхуки» → «Скопировать URL».
 *   VK       — wall.post от имени группы; нужен ключ доступа администратора группы с правами wall, offline
 *              (ключ сообщества VK для wall.post не подходит).
 */
import type { Channel, ChannelConfig, ChannelResult, Post } from './smm.ts'

export type Fetch = typeof fetch

const short = (s: string) => s.replace(/\s+/g, ' ').slice(0, 300)

/** Текст поста со ссылкой в конце, не длиннее max */
export function postText(post: Pick<Post, 'text' | 'link'>, max: number): string {
  const tailText = post.link ? `\n\n${post.link}` : ''
  const room = max - tailText.length
  const body = post.text.length > room ? `${post.text.slice(0, Math.max(0, room - 1))}…` : post.text
  return body + tailText
}

async function telegramPost(f: Fetch, token: string | undefined, chat: string, post: Post): Promise<Omit<ChannelResult, 'at'>> {
  if (!token) return { ok: false, error: 'Бот Telegram не подключён (секрет TELEGRAM_TOKEN)' }
  // С картинкой — sendPhoto: текст уходит подписью (до 1024 символов), иначе обычное сообщение
  const r = await f(`https://api.telegram.org/bot${token}/${post.image ? 'sendPhoto' : 'sendMessage'}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(post.image ? { chat_id: chat, photo: post.image, caption: postText(post, 1024) } : { chat_id: chat, text: postText(post, 4096) }),
  })
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: { message_id?: number } }
  if (!j.ok) return { ok: false, error: short(`Telegram: ${j.description ?? r.status}`) }
  const id = j.result?.message_id
  return { ok: true, ...(chat.startsWith('@') && id ? { url: `https://t.me/${chat.slice(1)}/${id}` } : {}) }
}

async function discordPost(f: Fetch, webhook: string, post: Post): Promise<Omit<ChannelResult, 'at'>> {
  const r = await f(`${webhook}?wait=true`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(post.image
      ? { content: postText(post, 2000), embeds: [{ image: { url: post.image } }], allowed_mentions: { parse: [] } }
      : { content: postText(post, 2000), allowed_mentions: { parse: [] } }),
  })
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { message?: string }
    return { ok: false, error: short(`Discord: ${j.message ?? r.status}`) }
  }
  return { ok: true }
}

/**
 * VK сам строит превью ссылки из вложения и отклоняет весь пост, если картинка страницы ему не
 * подходит («link_photo_sizing_rule», «No photo given»). Тогда шлём ещё раз: ссылка — в тексте.
 */
const VK_PREVIEW_REJECTED = /link_photo|no photo given|attachments/i

async function vkPost(f: Fetch, group: string, token: string, post: Post): Promise<Omit<ChannelResult, 'at'>> {
  const send = async (attachLink: boolean) => {
    const params = new URLSearchParams({
      owner_id: `-${group}`,
      from_group: '1',
      message: attachLink ? post.text.slice(0, 15_000) : postText(post, 15_000),
      v: '5.199',
      access_token: token,
    })
    if (attachLink && post.link) params.set('attachments', post.link)
    const r = await f('https://api.vk.com/method/wall.post', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    })
    const j = (await r.json().catch(() => ({}))) as { response?: { post_id?: number }; error?: { error_msg?: string } }
    return { status: r.status, id: j.response?.post_id, error: j.error?.error_msg }
  }
  let res = await send(true)
  if (!res.id && post.link && res.error && VK_PREVIEW_REJECTED.test(res.error)) res = await send(false)
  if (!res.id) return { ok: false, error: short(`VK: ${res.error ?? res.status}`) }
  return { ok: true, url: `https://vk.com/wall-${group}_${res.id}` }
}

/** Отправить пост в указанные каналы. Ошибка одного канала не мешает остальным */
export async function publishPost(
  post: Post,
  channels: Channel[],
  config: ChannelConfig,
  telegramToken: string | undefined,
  f: Fetch = fetch,
): Promise<Partial<Record<Channel, Omit<ChannelResult, 'at'>>>> {
  const out: Partial<Record<Channel, Omit<ChannelResult, 'at'>>> = {}
  for (const c of channels) {
    try {
      if (c === 'telegram') out.telegram = config.telegram ? await telegramPost(f, telegramToken, config.telegram.chat, post) : { ok: false, error: 'Канал Telegram не настроен' }
      if (c === 'discord') out.discord = config.discord ? await discordPost(f, config.discord.webhook, post) : { ok: false, error: 'Discord не настроен' }
      if (c === 'vk') out.vk = config.vk ? await vkPost(f, config.vk.group, config.vk.token, post) : { ok: false, error: 'VK не настроен' }
    } catch (e) {
      out[c] = { ok: false, error: short(`Нет связи: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }
  return out
}
