/**
 * Образы Plus (ROADMAP 26): скин + косметика + плащ, переключение в один клик — во вкладке «Plus» и в «Косметике».
 * До 5 на аккаунт, без Plus — только первый (остальные остаются сохранёнными). Хранятся на компьютере
 * (localStorage, ключ hyt.outfits.<аккаунт>); старые образы (только косметика) читаются как есть.
 *
 * Скин — из библиотеки «Скинов» (id файла): так он переживает перезапуск и не занимает место на сервере.
 * Скин удалили из библиотеки — образ надевается без него. Плащ — режим «Плащ Plus / мой плащ» (сервер, plus/cape).
 */
import { api } from './ipc'
import type { CosmeticDef, LibrarySkin, PlusView } from './types'

export const OUTFITS_MAX = 5

export interface OutfitSkin {
  id: string
  variant: 'classic' | 'slim'
  /** Подпись из библиотеки — показать, даже если скин потом удалили */
  name?: string
}

export interface Outfit {
  name: string
  items: string[]
  /** Скин из библиотеки; нет — скин не меняется */
  skin?: OutfitSkin | null
  /** Плащ Plus или свой; нет — не меняется */
  cape?: 'plus' | 'own' | null
}

const key = (accountId: string) => `hyt.outfits.${accountId}`
const SKIN_ID = /^[A-Za-z0-9]{1,64}$/

function clean(o: unknown): Outfit | null {
  if (!o || typeof o !== 'object') return null
  const v = o as Record<string, unknown>
  if (typeof v.name !== 'string' || !Array.isArray(v.items)) return null
  const out: Outfit = { name: v.name.slice(0, 24), items: v.items.filter((x): x is string => typeof x === 'string').slice(0, 10) }
  const s = v.skin as Record<string, unknown> | null | undefined
  if (s && typeof s.id === 'string' && SKIN_ID.test(s.id)) {
    out.skin = { id: s.id, variant: s.variant === 'slim' ? 'slim' : 'classic', ...(typeof s.name === 'string' ? { name: s.name.slice(0, 40) } : {}) }
  }
  if (v.cape === 'plus' || v.cape === 'own') out.cape = v.cape
  return out
}

export function loadOutfits(accountId: string): Outfit[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(accountId)) ?? '[]') as unknown
    return Array.isArray(v) ? v.map(clean).filter((o): o is Outfit => !!o).slice(0, OUTFITS_MAX) : []
  } catch {
    return []
  }
}

export function saveOutfits(accountId: string, list: Outfit[]) {
  try {
    localStorage.setItem(key(accountId), JSON.stringify(list.slice(0, OUTFITS_MAX)))
  } catch {
    /* хранилище недоступно — образ живёт до перезапуска */
  }
  window.dispatchEvent(new CustomEvent('hyt-outfits', { detail: accountId }))
}

/** Без Plus доступен только первый образ */
export const outfitLocked = (index: number, plusActive: boolean) => index > 0 && !plusActive
/** Сколько образов можно сохранить */
export const outfitsLimit = (plusActive: boolean) => (plusActive ? OUTFITS_MAX : 1)

/** Коротко, что в образе: «Скин Alex · Корона, Крылья · Плащ Plus» */
export function outfitSummary(o: Outfit, nameOf: (id: string) => string): string {
  const parts: string[] = []
  if (o.skin) parts.push(`скин ${o.skin.name ?? ''}`.trim())
  parts.push(o.items.length ? o.items.map(nameOf).join(', ') : 'без косметики')
  if (o.cape) parts.push(o.cape === 'plus' ? 'плащ Plus' : 'свой плащ')
  return parts.join(' · ')
}

export interface WearResult {
  /** Что надето после образа (ответ сервера) */
  worn: string[]
  /** Скин сменили — экрану обновить 3D-модель и аватар */
  skinChanged: boolean
  /** Чего не вышло: «скин удалён из библиотеки», «часть вещей недоступна» */
  missing: string[]
}

/**
 * Надеть образ: скин (если есть в библиотеке), косметику (только свою и бесплатную), режим плаща (только с Plus).
 * Косметика — главное: её ошибка бросается; скин и плащ — по возможности, недоделанное — в missing.
 */
export async function wearOutfit(
  accountId: string,
  o: Outfit,
  ctx: { catalog: CosmeticDef[]; owned: string[]; plus: PlusView | null; library?: LibrarySkin[] },
): Promise<WearResult> {
  const missing: string[] = []
  let skinChanged = false
  if (o.skin) {
    try {
      const library = ctx.library ?? (await api.skinLibrary())
      if (library.some((s) => s.id === o.skin!.id)) {
        await api.skinApply(accountId, o.skin.id, o.skin.variant)
        skinChanged = true
      } else missing.push('скин удалён из библиотеки')
    } catch (e) {
      missing.push(`скин не надет: ${(e as Error).message}`)
    }
  }
  const has = (id: string) => ctx.catalog.some((c) => c.id === id && (c.price === 0 || ctx.owned.includes(id)))
  const mine = o.items.filter(has).slice(0, 10)
  if (mine.length < o.items.length) missing.push('часть вещей больше недоступна')
  const state = await api.cosmeticsSet(accountId, mine)
  if (o.cape && ctx.plus?.active && ctx.plus.capeMode !== o.cape) {
    try {
      await api.referral(accountId, 'plus/cape', { mode: o.cape })
    } catch (e) {
      missing.push(`плащ не переключён: ${(e as Error).message}`)
    }
  }
  return { worn: state.items, skinChanged, missing }
}
