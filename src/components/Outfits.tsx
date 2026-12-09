/**
 * Образы Plus (ROADMAP 26): список с «Надеть» и сохранение надетого — во вкладке «Plus» (полный вид)
 * и быстрый выбор над каталогом в «Косметике» (compact). Логика и хранение — src/lib/outfits.ts.
 */
import { useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { loadOutfits, outfitLocked, outfitsLimit, outfitSummary, saveOutfits, wearOutfit, type Outfit, type WearResult } from '../lib/outfits'
import type { Account, CosmeticDef, LibrarySkin, PlusView } from '../lib/types'
import { useStore } from '../store'

/** Образы аккаунта; меняются в одном месте — обновляются и в другом (вкладка «Plus» и «Косметика») */
function useOutfits(accountId: string): [Outfit[], (list: Outfit[]) => void] {
  const [list, setList] = useState(() => loadOutfits(accountId))
  useEffect(() => {
    setList(loadOutfits(accountId))
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === accountId) setList(loadOutfits(accountId))
    }
    window.addEventListener('hyt-outfits', on)
    return () => window.removeEventListener('hyt-outfits', on)
  }, [accountId])
  return [list, (next) => saveOutfits(accountId, next)]
}

export function Outfits({
  account,
  plus,
  catalog,
  owned,
  worn,
  compact = false,
  onWorn,
  onOpenAll,
}: {
  account: Account
  plus: PlusView | null
  catalog: CosmeticDef[]
  owned: string[]
  /** Надетая сейчас косметика — её сохраняет «Сохранить надетое» */
  worn: string[]
  /** Быстрый выбор в «Косметике»: одна строка кнопок */
  compact?: boolean
  onWorn: (r: WearResult) => void
  /** compact: перейти ко всем образам (вкладка «Plus») */
  onOpenAll?: () => void
}) {
  const toast = useStore((s) => s.toast)
  const [outfits, store] = useOutfits(account.id)
  const [library, setLibrary] = useState<LibrarySkin[] | null>(null)
  const [busy, setBusy] = useState<number | 'save' | null>(null)
  const [saving, setSaving] = useState(!compact)
  const [name, setName] = useState('')
  /** Скин в образ: '' — не менять, иначе id из библиотеки */
  const [skinId, setSkinId] = useState('')
  const [withCape, setWithCape] = useState(true)
  const active = !!plus?.active
  const nameOf = (id: string) => catalog.find((c) => c.id === id)?.name ?? id

  // Библиотека скинов — для выбора скина в образ (в «Косметике» — когда открыли сохранение)
  useEffect(() => {
    if (!saving || library) return
    let alive = true
    api
      .skinLibrary()
      .then((l) => alive && setLibrary(l))
      .catch(() => alive && setLibrary([]))
    return () => {
      alive = false
    }
  }, [saving, library])
  // По умолчанию в образ — надетый скин из библиотеки (у аккаунта Hytpotchi он известен)
  useEffect(() => {
    if (library && account.offlineSkinId && library.some((s) => s.id === account.offlineSkinId)) setSkinId(account.offlineSkinId)
  }, [library, account.offlineSkinId])

  async function wear(i: number) {
    setBusy(i)
    try {
      const r = await wearOutfit(account.id, outfits[i], { catalog, owned, plus, library: library ?? undefined })
      onWorn(r)
      toast(r.missing.length ? 'info' : 'success', r.missing.length ? `Образ «${outfits[i].name}» надет, но ${r.missing.join(', ')}` : `Образ «${outfits[i].name}» надет`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  function save() {
    const title = name.trim() || `Образ ${outfits.length + 1}`
    const skin = library?.find((s) => s.id === skinId)
    const o: Outfit = { name: title, items: worn }
    if (skin) o.skin = { id: skin.id, variant: skinId === account.offlineSkinId && account.offlineVariant ? account.offlineVariant : skin.variant, name: skin.name }
    if (active && withCape && plus) o.cape = plus.capeMode
    store([...outfits, o])
    setName('')
    if (compact) setSaving(false)
    toast('success', `Образ «${title}» сохранён`)
  }

  const full = outfits.length >= outfitsLimit(active)
  const form = (
    <form
      className="outfit-save"
      onSubmit={(e) => {
        e.preventDefault()
        if (!full) save()
      }}
    >
      <input value={name} maxLength={24} placeholder="Название образа" onChange={(e) => setName(e.target.value)} />
      <label className="outfit-opt">
        <span className="muted small">Скин</span>
        <select value={skinId} onChange={(e) => setSkinId(e.target.value)} disabled={!library}>
          <option value="">не менять</option>
          {(library ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.id === account.offlineSkinId ? ' (надет)' : ''}
            </option>
          ))}
        </select>
      </label>
      {active && (
        <label className="outfit-opt check">
          <input type="checkbox" checked={withCape} onChange={(e) => setWithCape(e.target.checked)} />
          <span className="small">Плащ: {plus?.capeMode === 'own' ? 'мой' : 'Plus'}</span>
        </label>
      )}
      <button className="btn primary sm" type="submit" disabled={full}>
        Сохранить надетое
      </button>
      {compact && (
        <button className="btn ghost sm" type="button" onClick={() => setSaving(false)}>
          Отмена
        </button>
      )}
    </form>
  )

  if (compact) {
    return (
      <div className="outfit-bar">
        <span className="muted small">Образы</span>
        {outfits.map((o, i) => (
          <button
            key={`${o.name}-${i}`}
            className="chip"
            disabled={busy !== null || outfitLocked(i, active)}
            title={outfitLocked(i, active) ? 'Нужен Plus' : outfitSummary(o, nameOf)}
            onClick={() => void wear(i)}
          >
            {busy === i ? 'Надеваем…' : o.name}
          </button>
        ))}
        {!saving && !full && (
          <button className="chip" onClick={() => setSaving(true)}>
            + Сохранить надетое
          </button>
        )}
        {!saving && full && !active && <span className="muted small">Больше образов — с Plus</span>}
        {onOpenAll && outfits.length > 0 && (
          <button className="btn ghost sm" onClick={onOpenAll}>
            Все образы
          </button>
        )}
        {saving && form}
      </div>
    )
  }

  return (
    <section className="plus-box">
      <strong>Образы</strong>
      <span className="muted small">Скин, косметика и плащ — переключайте в один клик здесь или в «Косметике». Без Plus — один образ.</span>
      {outfits.length > 0 && (
        <ul className="plus-outfits">
          {outfits.map((o, i) => (
            <li key={`${o.name}-${i}`} className={outfitLocked(i, active) ? 'locked' : ''}>
              <div>
                <strong>{o.name}</strong>
                <span className="muted small">{outfitSummary(o, nameOf)}</span>
              </div>
              <button className="btn ghost sm" disabled={busy !== null || outfitLocked(i, active)} title={outfitLocked(i, active) ? 'Нужен Plus' : undefined} onClick={() => void wear(i)}>
                {busy === i ? 'Надеваем…' : 'Надеть'}
              </button>
              <button className="btn ghost sm" disabled={busy !== null} onClick={() => store(outfits.filter((_, j) => j !== i))}>
                Удалить
              </button>
            </li>
          ))}
        </ul>
      )}
      {form}
      {!active && outfits.length >= 1 && <span className="muted small">Больше образов — с Plus</span>}
    </section>
  )
}
