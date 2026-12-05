/**
 * Подтверждение лицензии Minecraft через релей в России (server/relay/mojang.ts).
 *
 * Mojang отвечает страницей блокировки Cloudflare (403) на любые запросы с серверов Cloudflare Workers —
 * проверено 2026-12-04 на api.minecraftservices.com, api.mojang.com и sessionserver. Поэтому сервер
 * Hytpotchi не может сам спросить профиль по токену. Проверка — как у обычных серверов Minecraft
 * (join / hasJoined), только «сервер» — релей на VPS, а токен не покидает компьютер игрока:
 *
 *   1. Лаунчер придумывает секрет, hash = sha256(секрет) в hex, serverId = первые 40 знаков hash.
 *   2. Лаунчер сам (HTTPS) сообщает Mojang: sessionserver …/join {accessToken, selectedProfile, serverId}.
 *   3. Лаунчер → релей: {username, hash}. Релей спрашивает Mojang hasJoined(username, serverId из hash)
 *      и выдаёт подтверждение {id, name, exp, hash, sig}, sig = hex HMAC-SHA256(RELAY_KEY, "mc.<id>.<name>.<exp>.<hash>").
 *   4. Лаунчер → сервер Hytpotchi (HTTPS): {proof, secret}. Сервер проверяет подпись и sha256(secret) = hash.
 *
 * До релея запрос может идти без шифрования (ws:// → http://): посредник увидит ник, hash и подтверждение,
 * но без секрета подтверждение бесполезно, а свой hash подставить нельзя — serverId не совпадёт.
 */

export interface McProof {
  id: string
  name: string
  exp: number
  hash: string
  sig: string
}

/** Сколько действует подтверждение */
export const PROOF_TTL = 5 * 60_000

const enc = new TextEncoder()
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const HASH_RE = /^[0-9a-f]{64}$/

export const sha256Hex = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)))
/** serverId для join/hasJoined — из hash секрета */
export const serverIdOf = (hash: string) => hash.slice(0, 40)

async function mac(key: string, id: string, name: string, exp: number, hash: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(`mc.${id}.${name}.${exp}.${hash}`)))
}

export async function signProof(key: string, profile: { id: string; name: string }, hash: string, now = Date.now()): Promise<McProof> {
  const exp = now + PROOF_TTL
  return { id: profile.id, name: profile.name, exp, hash, sig: await mac(key, profile.id, profile.name, exp, hash) }
}

/**
 * Подтверждение «лицензия с таким ником есть» — для админки (привязать лицензию к аккаунту по нику).
 * Mojang не отвечает Cloudflare, а до релея сервер не достаёт, поэтому лаунчер админа спрашивает релей
 * (POST /mojang/name) и передаёт подписанный ответ. Другая приставка подписи (mcname.) — для входа
 * такое подтверждение не годится.
 */
export interface McNameProof {
  id: string
  name: string
  exp: number
  sig: string
}

async function nameMac(key: string, id: string, name: string, exp: number): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(`mcname.${id}.${name}.${exp}`)))
}

export async function signNameProof(key: string, profile: { id: string; name: string }, now = Date.now()): Promise<McNameProof> {
  const exp = now + PROOF_TTL
  return { id: profile.id, name: profile.name, exp, sig: await nameMac(key, profile.id, profile.name, exp) }
}

/** Подтверждение ника подписано этим ключом и ещё действует → профиль; иначе null */
export async function verifyNameProof(key: string, raw: unknown, now = Date.now()): Promise<{ id: string; name: string } | null> {
  const p = raw as Partial<McNameProof> | null
  if (!p || typeof p !== 'object') return null
  const { id, name, exp, sig } = p
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return null
  if (typeof name !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(name)) return null
  if (typeof exp !== 'number' || !(exp > now) || exp > now + PROOF_TTL + 60_000) return null
  if (typeof sig !== 'string' || !HASH_RE.test(sig)) return null
  const expected = await nameMac(key, id, name, exp)
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i)
  return diff === 0 ? { id, name } : null
}

/** Подтверждение подписано этим ключом, ещё действует и выдано на этот секрет → профиль; иначе null */
export async function verifyProof(key: string, raw: unknown, secret: unknown, now = Date.now()): Promise<{ id: string; name: string } | null> {
  const p = raw as Partial<McProof> | null
  if (!p || typeof p !== 'object' || typeof secret !== 'string' || secret.length < 32 || secret.length > 128) return null
  const { id, name, exp, hash, sig } = p
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return null
  if (typeof name !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(name)) return null
  if (typeof exp !== 'number' || !(exp > now) || exp > now + PROOF_TTL + 60_000) return null
  if (typeof hash !== 'string' || !HASH_RE.test(hash) || typeof sig !== 'string' || !HASH_RE.test(sig)) return null
  if ((await sha256Hex(secret)) !== hash) return null
  const expected = await mac(key, id, name, exp, hash)
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i)
  return diff === 0 ? { id, name } : null
}
