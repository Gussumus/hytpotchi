import { useEffect, useMemo, useRef, useState } from 'react'
import { activeAccount, useStore } from '../store'
import { api } from '../lib/ipc'
import type { CosmeticDef, CosmeticMeshPart } from '../lib/types'
import { buildCosmetic, DEFAULT_SETTINGS, loadModel, naturalScale, type ImportResult, type ImportSettings, type LoadedModel } from '../lib/meshImport'
import { ConfirmButton, Empty, Failed, Loading, PanelHead, RefreshButton } from './AdminUi'
import { SkinViewer3D } from './SkinViewer3D'
import { IconCheck, IconPackage, IconPencil, IconPlus, IconSend, IconShirt, IconTrash, IconUpload, IconX } from './Icons'
import '../styles-models.css'

/** Загруженная модель, как её хранит сервер (cosmetics-custom.ts) */
interface StoredModel {
  id: string
  name: string
  slot: string
  spot?: string
  price: number
  meshes: CosmeticMeshPart[]
  rev: number
  by: string
  at: number
  /** Черновик 3D-модельера: draft — у автора, review — ждёт админа, rejected — вернули; нет — в магазине */
  status?: 'draft' | 'review' | 'rejected'
  /** Автор черновика (ник строчными) */
  author?: string
  /** Что исправить — комментарий админа при отклонении */
  note?: string
}

const STATUS: Record<NonNullable<StoredModel['status']>, { label: string; cls: string }> = {
  draft: { label: 'черновик', cls: 'pending' },
  review: { label: 'на рассмотрении', cls: 'pending' },
  rejected: { label: 'отклонён', cls: 'canceled' },
}

type V3 = [number, number, number]

const SLOTS: { id: string; label: string }[] = [
  { id: 'head', label: 'Голова' },
  { id: 'face', label: 'Лицо' },
  { id: 'back', label: 'Спина' },
  { id: 'tail', label: 'Хвост' },
  { id: 'float', label: 'Над головой' },
]

const SPOTS: { id: string; label: string }[] = [
  { id: 'auto', label: 'Как у слота' },
  { id: '', label: 'Ни с чем не спорит' },
  { id: 'hat', label: 'Шляпа' },
  { id: 'ears', label: 'Уши / рога' },
  { id: 'eyes', label: 'Очки' },
  { id: 'mouth', label: 'Рот' },
  { id: 'above', label: 'Над головой' },
  { id: 'back', label: 'Спина' },
  { id: 'tail', label: 'Хвост' },
]

/** Готовые посадки: куда и какой стороной сажать модель */
const PRESETS: { id: string; label: string; slot: string; spot?: string; words: RegExp; set: Pick<ImportSettings, 'bone' | 'anchor' | 'at' | 'fit'> }[] = [
  { id: 'hat', label: 'На голову', slot: 'head', words: /^(hats?|caps?|crowns?|helmets?|hoods?)$|^(шап|корон|шлем)/, set: { bone: 'head', anchor: [0.5, 1, 0.5], at: [0, -8, 0], fit: { axis: 'x', size: 9 } } },
  // Уши и рога чуть утоплены в голову, спорят с другими ушами и рогами
  { id: 'ears', label: 'Уши / рога', slot: 'head', spot: 'ears', words: /^(ears?|horns?|antlers?|уш|рог)/, set: { bone: 'head', anchor: [0.5, 1, 0.5], at: [0, -7.5, 0], fit: { axis: 'x', size: 9 } } },
  { id: 'face', label: 'На лицо', slot: 'face', words: /^(glass|mask|eyes?|beard|mustache|очк|маск|бород)/, set: { bone: 'head', anchor: [0.5, 0.5, 1], at: [0, -4, -4.3], fit: { axis: 'x', size: 8.4 } } },
  { id: 'back', label: 'На спину', slot: 'back', words: /^(wings?|back|cape|bag|sword|крыл|рюкз|спин)/, set: { bone: 'body', anchor: [0.5, 0.5, 0], at: [0, 5, 2.1], fit: { axis: 'y', size: 8.5 } } },
  { id: 'tail', label: 'Хвост', slot: 'tail', words: /^(tails?|хвост)/, set: { bone: 'body', anchor: [0.5, 0, 0], at: [0, 10.5, 2], fit: { axis: 'max', size: 9 } } },
  { id: 'float', label: 'Над головой', slot: 'float', words: /^(halo|orbs?|float|нимб|сфер)/, set: { bone: 'head', anchor: [0.5, 0.5, 0.5], at: [0, -13, 0], fit: { axis: 'max', size: 6 } } },
]

const BONES: { id: ImportSettings['bone']; label: string }[] = [
  { id: 'head', label: 'Голова' },
  { id: 'body', label: 'Тело' },
  { id: 'left_arm', label: 'Левая рука' },
  { id: 'right_arm', label: 'Правая рука' },
]

interface Draft {
  id: string
  name: string
  slot: string
  spot: string
  price: number
  settings: ImportSettings
  /** Изменяем уже загруженную модель: можно сохранить без нового файла */
  existing: StoredModel | null
}

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.round(n / 1024)} КБ` : `${(n / 1024 / 1024).toFixed(1)} МБ`)
const date = (ms: number) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

type Preset = (typeof PRESETS)[number]

/**
 * Куда сажать модель — по словам в имени файла (fox_tail.glb → хвост, cat_ears.glb → уши, а bear_tail —
 * хвост, хоть в «bear» и есть «ear»); не понятно — на голову
 */
function presetFor(fileName: string): Preset {
  const words = fileName.toLowerCase().replace(/\.(glb|gltf)$/, '').split(/[^a-zа-яё]+/)
  return PRESETS.find((p) => words.some((w) => p.words.test(w))) ?? PRESETS[0]
}

/**
 * Настройки посадки: место из пресета, размер — родной для Minecraft-моделей (в блоках),
 * иначе — подогнать под размер пресета
 */
function applyPreset(p: Preset, settings: ImportSettings, model: LoadedModel | null): ImportSettings {
  const scale = model && naturalScale(model)
  return { ...settings, ...p.set, ...(scale && { fit: { axis: 'scale' as const, size: scale } }) }
}

/** Файлы уже загруженной модели — чтобы поменять цену или название без повторной загрузки */
async function filesFromServer(m: StoredModel) {
  const files: Record<string, unknown> = {}
  const parts = []
  for (const part of m.meshes) {
    const { mesh, textures } = await api.cosmeticsMesh(part.mesh)
    const names = textures.map((_, k) => `tex${k}.png`)
    textures.forEach((url, k) => (files[names[k]] = url.slice(url.indexOf(',') + 1)))
    const file = part.mesh.endsWith('-left.json') ? 'mesh-left.json' : part.mesh.endsWith('-right.json') ? 'mesh-right.json' : 'mesh.json'
    files[file] = { ...mesh, textures: names }
    parts.push({ bone: part.bone, pivot: part.pivot ?? [0, 0, 0], ...(part.rot && { rot: part.rot }), ...(part.anim && { anim: part.anim }), file })
  }
  return { files, parts }
}

/**
 * Вкладка «Админ» → «3D-модели»: свои модели косметики из .glb / .gltf.
 * staff — владелец или админ: модели сразу в магазине, черновики модельеров одобряет или отклоняет.
 * Иначе 3D-модельер: только свои черновики — проверить в игре и отправить на рассмотрение.
 */
export function ModelsAdmin({ accountId, staff }: { accountId: string; staff: boolean }) {
  const toast = useStore((s) => s.toast)
  const [items, setItems] = useState<StoredModel[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [listBusy, setListBusy] = useState(false)
  const [catalog, setCatalog] = useState<CosmeticDef[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [model, setModel] = useState<LoadedModel | null>(null)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [building, setBuilding] = useState(false)
  const [buildError, setBuildError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  // Модельер: какие черновики сейчас надеты (видны в игре)
  const [worn, setWorn] = useState<string[]>([])
  // Админ: решение по модели на рассмотрении
  const [review, setReview] = useState<{ id: string; mode: 'approve' | 'reject'; name: string; price: number; note: string } | null>(null)
  const checkAdmin = useStore((s) => s.checkAdmin)
  // Админ: новую модель можно сохранить черновиком (ROADMAP 5) — в магазине её нет, пока не опубликует
  const [asDraft, setAsDraft] = useState(false)
  const account = useStore(activeAccount)
  // Ник, под которым сервер записывает автора черновика (строчными)
  const me = (account?.kind === 'microsoft' ? account.hytpotchi : account?.username)?.toLowerCase() ?? ''
  const ownDraft = (m: StoredModel) => !!m.status && !!me && m.author === me

  async function loadList() {
    setListBusy(true)
    try {
      setItems((await api.adminCall<{ items: StoredModel[] }>(accountId, 'models')).items)
      setListError(null)
    } catch (e) {
      if (items) toast('error', (e as Error).message)
      else setListError((e as Error).message)
    } finally {
      setListBusy(false)
    }
  }
  const loadCatalog = () => api.cosmeticsCatalog().then((c) => setCatalog(c.items)).catch(() => {})

  useEffect(() => {
    void loadList()
    void loadCatalog()
    // Что надето — чтобы показать «Снять» у своих черновиков (у модельера и у админа)
    api.cosmeticsGet(accountId).then((c) => setWorn(c.items)).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- один раз при открытии
  }, [accountId])

  // Пересобрать предмет при смене модели или настроек (с паузой — чтобы не на каждую цифру)
  const settingsKey = draft ? JSON.stringify(draft.settings) : ''
  useEffect(() => {
    if (!model || !draft) {
      setResult(null)
      return
    }
    let cancelled = false
    setBuilding(true)
    const timer = window.setTimeout(() => {
      buildCosmetic(model, draft.settings)
        .then((r) => {
          if (cancelled) return
          setResult(r)
          setBuildError(null)
        })
        .catch((e: Error) => {
          if (cancelled) return
          setResult(null)
          setBuildError(e.message)
        })
        .finally(() => !cancelled && setBuilding(false))
    }, 350)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- настройки задаёт settingsKey
  }, [model, settingsKey])

  function startNew() {
    setDraft({ id: '', name: '', slot: 'head', spot: 'auto', price: 0, settings: { ...DEFAULT_SETTINGS, ...PRESETS[0].set }, existing: null })
    setAsDraft(false)
    setModel(null)
    setResult(null)
    setBuildError(null)
  }

  function startEdit(m: StoredModel) {
    const part = m.meshes[0]
    setDraft({
      id: m.id,
      name: m.name,
      slot: m.slot,
      spot: m.spot === undefined ? 'auto' : m.spot,
      price: m.price,
      settings: {
        ...DEFAULT_SETTINGS,
        bone: part?.bone ?? 'head',
        at: (part?.pivot ?? [0, 0, 0]) as V3,
        anim: (m.meshes.length === 1 && part?.anim) || '',
        split: m.meshes.length > 1,
      },
      existing: m,
    })
    setModel(null)
    setResult(null)
    setBuildError(null)
  }

  async function pickFiles(list: FileList | null) {
    if (!list?.length || !draft) return
    setReading(true)
    setBuildError(null)
    try {
      const m = await loadModel([...list])
      setModel(m)
      // Посадка и размер — по имени файла и размеру модели (потом можно поправить)
      const preset = presetFor(m.name)
      const placed = {
        ...draft,
        slot: preset.slot,
        ...(preset.spot && { spot: preset.spot }),
        settings: { ...applyPreset(preset, draft.settings, m), excludeNodes: [] },
      }
      // Новый предмет без id — подставим из имени файла
      if (!draft.id && !draft.existing) {
        const id = m.name
          .replace(/\.(glb|gltf)$/i, '')
          .toLowerCase()
          .replace(/[^a-z_]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 30)
        setDraft(id.length >= 2 ? { ...placed, id } : placed)
      } else setDraft(placed)
    } catch (e) {
      setModel(null)
      setBuildError((e as Error).message)
    } finally {
      setReading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const base = draft ? catalog.find((c) => c.id === draft.id && !items?.some((m) => m.id === c.id)) : undefined
  // Модельер не заменяет встроенные и опубликованные предметы — только новые id
  const idTaken = !!draft && !draft.existing && (!!items?.some((m) => m.id === draft.id) || (!staff && !!base))
  const idOk = !!draft && /^[a-z_]{2,30}$/.test(draft.id)
  const hasModel = !!result || (!!draft?.existing && !model)
  const problem = !draft
    ? ''
    : !idOk
      ? 'id: 2–30 символов, строчная латиница и _'
      : idTaken
        ? staff
          ? 'Модель с таким id уже есть — нажмите «Изменить» у неё'
          : 'Такой id уже занят — придумайте другой'
        : !base && !draft.existing && !draft.name.trim()
          ? 'Введите название'
          : !hasModel
            ? 'Выберите файл модели'
            : building
              ? 'Собираем модель…'
              : ''

  async function save() {
    if (!draft || problem) return
    setSaving(true)
    try {
      const payload = result
        ? { files: result.files, parts: result.parts }
        : await filesFromServer(draft.existing!)
      const body = {
        id: draft.id,
        name: draft.name.trim(),
        slot: draft.slot,
        ...(draft.spot !== 'auto' && { spot: draft.spot }),
        price: Math.max(0, Math.round(draft.price) || 0),
        ...(staff && asDraft && !draft.existing && { draft: true }),
        ...payload,
      }
      setItems((await api.adminCall<{ items: StoredModel[] }>(accountId, 'models/save', body)).items)
      toast(
        'success',
        staff && !draft.existing?.status && !(asDraft && !draft.existing)
          ? 'Модель сохранена. Лаунчер и игра подхватят её в течение минуты'
          : staff && (draft.existing ? ownDraft(draft.existing) : asDraft)
            ? 'Черновик сохранён. В магазине его нет — наденьте его и проверьте в игре, потом нажмите «Опубликовать»'
            : staff
              ? 'Черновик модельера сохранён'
              : 'Черновик сохранён. В магазине его нет — проверьте в игре и отправьте на рассмотрение',
      )
      setDraft(null)
      setModel(null)
      setResult(null)
      void loadCatalog()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function remove(m: StoredModel) {
    setSaving(true)
    try {
      setItems((await api.adminCall<{ items: StoredModel[] }>(accountId, 'models/delete', { id: m.id })).items)
      toast('success', catalog.some((c) => c.id === m.id && c.parts.length > 0) ? 'Модель удалена — у предмета снова прежний вид' : 'Предмет удалён')
      void loadCatalog()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  /** Действие над моделью из списка: отправить, одобрить, отклонить */
  async function act(action: string, body: Record<string, unknown>, done: string) {
    setSaving(true)
    try {
      setItems((await api.adminCall<{ items: StoredModel[] }>(accountId, action, body)).items)
      toast('success', done)
      setReview(null)
      void loadCatalog()
      void checkAdmin()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  /** Модельер: надеть или снять свой черновик — он сразу виден в игре */
  async function wear(m: StoredModel, on: boolean) {
    setSaving(true)
    try {
      setWorn((await api.adminCall<{ items: string[] }>(accountId, 'models/wear', { id: m.id, on })).items)
      toast('success', on ? `«${m.name}» надет — зайдите в игру (обновится в течение минуты)` : `«${m.name}» снят`)
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  // Предмет для предпросмотра: только что собранная модель
  // (или та, что сейчас на сервере, если файл ещё не выбран)
  const preview = useMemo<CosmeticDef[] | undefined>(() => {
    if (result) return [{ id: 'preview', name: 'preview', slot: 'head', price: 0, parts: [], meshes: result.preview.meshes }]
    const ex = draft?.existing
    return ex && !model ? [{ id: ex.id, name: ex.name, slot: ex.slot, price: 0, parts: [], meshes: ex.meshes }] : undefined
  }, [result, draft?.existing, model])

  const s = draft?.settings
  const setS = (patch: Partial<ImportSettings>) => draft && setDraft({ ...draft, settings: { ...draft.settings, ...patch } })
  const vec = (key: 'at' | 'rotate' | 'anchor', k: number, v: number) => {
    if (!s) return
    const next = [...s[key]] as V3
    next[k] = v
    setS({ [key]: next })
  }

  return (
    <section className="settings-block">
      <PanelHead
        icon={<IconPackage size={18} />}
        title={staff ? '3D-модели косметики' : 'Мои 3D-модели'}
        hint={
          staff
            ? 'Загрузите модель .glb или .gltf (например, из Blockbench: File → Export → glTF). Можно добавить новый предмет или заменить модель у существующего. Модели 3D-модельеров приходят сюда на рассмотрение.'
            : 'Загрузите модель .glb или .gltf (например, из Blockbench: File → Export → glTF). Это черновик: в магазине его нет, но вы можете надеть его и проверить в игре. Готово — нажмите «Отправить на рассмотрение», админ одобрит или вернёт с комментарием.'
        }
      >
        <RefreshButton busy={listBusy} onClick={() => void loadList()} />
        <button className="btn primary sm" onClick={startNew} disabled={!!draft}>
          <IconPlus size={15} /> Новая модель
        </button>
      </PanelHead>

      {draft && s && (
        <form
          className="admin-form models-form"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="admin-form-title admin-form-wide">{draft.existing ? `Изменить «${draft.existing.name}»` : 'Новая модель'}</div>

          <div className="models-preview admin-form-wide">
            <div className="models-stage">
              <SkinViewer3D src={null} slim={false} cosmetics={preview} meshLoader={result?.preview.load} height={300} />
              {(reading || building) && (
                <span className="models-stage-busy">
                  <span className="spinner xs" /> {reading ? 'Читаем файл…' : 'Собираем…'}
                </span>
              )}
              {!model && !reading && (
                <span className="models-stage-hint">{draft.existing ? 'Сейчас на сервере — выберите файл, чтобы заменить модель' : 'Выберите файл модели'}</span>
              )}
            </div>
            <div className="models-file">
              <input
                ref={fileInput}
                type="file"
                accept=".glb,.gltf,.bin,.png,.jpg,.jpeg"
                multiple
                hidden
                onChange={(e) => void pickFiles(e.target.files)}
              />
              <button type="button" className="btn sm" disabled={reading} onClick={() => fileInput.current?.click()}>
                <IconUpload size={15} /> {model ? 'Другой файл' : 'Выбрать файл'}
              </button>
              {model && <span className="muted small models-file-name">{model.name}</span>}
              {result && (
                <span className="muted small">
                  {result.triangles.after} треуг.{result.triangles.after < result.triangles.before && ` (было ${result.triangles.before})`} ·{' '}
                  {result.size.join(' × ')} px · {kb(result.bytes)}
                </span>
              )}
              {buildError && <Failed error={buildError} />}
            </div>
          </div>

          <label className="field">
            <span>id (латиница и _)</span>
            <input
              value={draft.id}
              maxLength={30}
              disabled={!!draft.existing}
              list={staff ? 'models-catalog-ids' : undefined}
              placeholder="например, cool_hat"
              onChange={(e) => {
                const id = e.target.value.toLowerCase()
                const known = staff ? catalog.find((c) => c.id === id) : undefined
                setDraft({ ...draft, id, ...(known && { name: known.name, slot: known.slot, price: known.basePrice ?? known.price }) })
              }}
            />
            <datalist id="models-catalog-ids">
              {catalog.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </datalist>
          </label>
          <label className="field">
            <span>Название{base && ' (пусто — как было)'}</span>
            <input value={draft.name} maxLength={40} placeholder={base?.name ?? 'Например, «Ледяная корона»'} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="field">
            <span>{staff ? 'Цена, ₽ (0 — бесплатно)' : 'Предлагаемая цена, ₽ (0 — бесплатно)'}</span>
            <input type="number" min={0} max={10000} value={draft.price} onChange={(e) => setDraft({ ...draft, price: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>С чем не надеть вместе</span>
            <select value={draft.spot} onChange={(e) => setDraft({ ...draft, spot: e.target.value })}>
              {SPOTS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          {base && staff && <div className="muted small admin-form-wide">Это встроенный предмет «{base.name}»: модель заменит прежнюю, старые версии игры покажут его кубами, как раньше.</div>}
          {staff && !draft.existing && !base && (
            <label className="models-node admin-form-wide">
              <input type="checkbox" checked={asDraft} onChange={(e) => setAsDraft(e.target.checked)} />
              Сохранить черновиком — в магазине не появится, пока не нажмёте «Опубликовать». Можно надеть и проверить в игре
            </label>
          )}

          {draft.existing && !model ? (
            <div className="muted small admin-form-wide">Сохраним с новыми названием, ценой и местом. Чтобы поменять саму модель или её посадку — выберите файл заново.</div>
          ) : (
          <>
          <div className="field admin-form-wide">
            <span>Куда надеть</span>
            <div className="models-presets">
              {PRESETS.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className={`btn ghost sm ${draft.slot === p.slot && s.bone === p.set.bone && s.at[1] === p.set.at[1] ? 'on' : ''}`}
                  onClick={() => setDraft({ ...draft, slot: p.slot, spot: p.spot ?? 'auto', settings: applyPreset(p, s, model) })}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <label className="field">
            <span>Слот в магазине</span>
            <select value={draft.slot} onChange={(e) => setDraft({ ...draft, slot: e.target.value })}>
              {SLOTS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Кость</span>
            <select value={s.bone} onChange={(e) => setS({ bone: e.target.value as ImportSettings['bone'] })}>
              {BONES.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          <div className="field">
            <span>Размер, px (голова — 8)</span>
            <div className="models-row">
              <select value={s.fit.axis} onChange={(e) => setS({ fit: { ...s.fit, axis: e.target.value as ImportSettings['fit']['axis'] } })}>
                <option value="x">по ширине</option>
                <option value="y">по высоте</option>
                <option value="z">по глубине</option>
                <option value="max">по большей стороне</option>
                <option value="scale">множитель</option>
              </select>
              <input type="number" step={0.1} min={0.1} max={64} value={s.fit.size} onChange={(e) => setS({ fit: { ...s.fit, size: Number(e.target.value) || 1 } })} />
            </div>
          </div>
          <div className="field">
            <span>Сдвиг: x · y (вниз +) · z (назад +)</span>
            <div className="models-row">
              {[0, 1, 2].map((k) => (
                <input key={k} type="number" step={0.1} min={-32} max={32} value={s.at[k]} aria-label={'xyz'[k]} onChange={(e) => vec('at', k, Number(e.target.value) || 0)} />
              ))}
            </div>
          </div>
          <div className="field">
            <span>Поворот модели, °: x · y · z</span>
            <div className="models-row">
              {[0, 1, 2].map((k) => (
                <input key={k} type="number" step={15} min={-360} max={360} value={s.rotate[k]} aria-label={'xyz'[k]} onChange={(e) => vec('rotate', k, Number(e.target.value) || 0)} />
              ))}
            </div>
          </div>
          <div className="field">
            <span>Точка посадки, доли габарита: x · y · z</span>
            <div className="models-row">
              {[0, 1, 2].map((k) => (
                <input key={k} type="number" step={0.1} min={0} max={1} value={s.anchor[k]} aria-label={'xyz'[k]} onChange={(e) => vec('anchor', k, Number(e.target.value) || 0)} />
              ))}
            </div>
          </div>
          <label className="field">
            <span>Анимация</span>
            <select value={s.split ? 'wings' : s.anim} onChange={(e) => (e.target.value === 'wings' ? setS({ split: true, anim: '' }) : setS({ split: false, anim: e.target.value as ImportSettings['anim'] }))}>
              <option value="">Нет</option>
              <option value="sway">Покачивание</option>
              <option value="spin">Вращение</option>
              <option value="wings">Крылья машут (модель режется пополам)</option>
            </select>
          </label>
          <div className="field">
            <span>Треугольников до · текстура до, px</span>
            <div className="models-row">
              <input type="number" step={100} min={50} max={6000} value={s.maxTriangles} onChange={(e) => setS({ maxTriangles: Number(e.target.value) || 2500 })} />
              <select value={s.textureSize} onChange={(e) => setS({ textureSize: Number(e.target.value) })}>
                {[64, 128, 256, 512].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {model && model.nodes.length > 1 && (
            <div className="field admin-form-wide">
              <span>Части модели — снимите лишнее (например, персонажа, на котором показан предмет)</span>
              <div className="models-nodes">
                {model.nodes.map((n) => (
                  <label key={n.path} className="models-node">
                    <input
                      type="checkbox"
                      checked={!s.excludeNodes.includes(n.path)}
                      onChange={(e) => setS({ excludeNodes: e.target.checked ? s.excludeNodes.filter((x) => x !== n.path) : [...s.excludeNodes, n.path] })}
                    />
                    <span title={n.path}>{n.path.split('/').slice(-2).join(' / ')}</span>
                    <span className="muted small">{n.triangles}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          </>
          )}

          <div className="admin-form-foot admin-form-wide">
            <span className="muted small">{problem}</span>
            <span className="spacer" />
            <button
              className="btn ghost sm"
              type="button"
              onClick={() => {
                setDraft(null)
                setModel(null)
              }}
            >
              Отмена
            </button>
            <button className="btn primary sm" type="submit" disabled={saving || !!problem}>
              {saving ? <span className="spinner xs dark" /> : <IconCheck size={15} />}
              Сохранить
            </button>
          </div>
        </form>
      )}

      {!items ? (
        listError && !listBusy ? <Failed error={listError} onRetry={() => void loadList()} /> : <Loading />
      ) : items.length === 0 && !draft ? (
        <Empty icon={<IconPackage size={20} />} title={staff ? 'Своих моделей пока нет' : 'Черновиков пока нет'} text="Нажмите «Новая модель» и выберите файл .glb." />
      ) : (
        <div className="admin-list">
          {/* Сначала то, что ждёт решения */}
          {[...items].sort((a, b) => Number(b.status === 'review') - Number(a.status === 'review')).map((m) => {
            const builtIn = catalog.find((c) => c.id === m.id && c.parts.length > 0)
            const st = m.status ? STATUS[m.status] : null
            const deciding = review?.id === m.id ? review : null
            return (
              <div key={m.id} className="admin-item models-item">
                <div className="admin-item-main">
                  <div className="admin-item-title">
                    <strong>{m.name}</strong>
                    <span className="tag">{m.price > 0 ? `${m.price} ₽` : 'бесплатно'}</span>
                    {st ? <span className={`admin-status ${st.cls}`}>{st.label}</span> : staff && <span className="admin-status succeeded">в магазине</span>}
                    {builtIn && <span className="tag">замена модели</span>}
                  </div>
                  <div className="muted small">
                    <span className="admin-mono">{m.id}</span> · {SLOTS.find((x) => x.id === m.slot)?.label ?? m.slot} · версия {m.rev}
                    {m.author && staff && <> · автор {m.author}</>} · {m.by}, {date(m.at)}
                  </div>
                  {m.status === 'rejected' && m.note && <div className="small models-note">Что исправить: {m.note}</div>}
                </div>
                <div className="admin-item-actions">
                  {staff && m.status === 'review' && !deciding && (
                    <>
                      <button className="btn primary sm" disabled={saving || !!draft} onClick={() => setReview({ id: m.id, mode: 'approve', name: m.name, price: m.price, note: '' })}>
                        <IconCheck size={14} /> Одобрить
                      </button>
                      <button className="btn ghost sm" disabled={saving || !!draft} onClick={() => setReview({ id: m.id, mode: 'reject', name: m.name, price: m.price, note: '' })}>
                        <IconX size={14} /> Отклонить
                      </button>
                    </>
                  )}
                  {!staff && (m.status === 'draft' || m.status === 'rejected') && (
                    <button className="btn primary sm" disabled={saving || !!draft} onClick={() => void act('models/submit', { id: m.id }, 'Отправлено на рассмотрение — админ увидит модель во вкладке «3D-модели»')}>
                      <IconSend size={14} /> На рассмотрение
                    </button>
                  )}
                  {staff && ownDraft(m) && (
                    <button className="btn primary sm" disabled={saving || !!draft} onClick={() => void act('models/publish', { id: m.id }, `«${m.name}» опубликован — в магазине в течение минуты`)}>
                      <IconSend size={14} /> Опубликовать
                    </button>
                  )}
                  {(staff ? ownDraft(m) : !!m.status) && (
                    <button className="btn ghost sm" disabled={saving} onClick={() => void wear(m, !worn.includes(m.id))}>
                      <IconShirt size={14} /> {worn.includes(m.id) ? 'Снять' : 'Надеть в игре'}
                    </button>
                  )}
                  {(staff || m.status) && (
                    <button className="btn ghost sm" disabled={saving || !!draft} onClick={() => startEdit(m)}>
                      <IconPencil size={14} /> Изменить
                    </button>
                  )}
                  <ConfirmButton
                    question={m.status ? 'Удалить черновик?' : builtIn ? 'Вернуть прежнюю модель?' : 'Удалить предмет? Купившие его потеряют предмет'}
                    yes="Удалить"
                    disabled={saving}
                    onConfirm={() => void remove(m)}
                  >
                    <IconTrash size={14} /> Удалить
                  </ConfirmButton>
                </div>
                {deciding && (
                  <form
                    className="admin-form models-decide"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (deciding.mode === 'approve') {
                        void act('models/approve', { id: m.id, name: deciding.name.trim(), price: Math.max(0, Math.round(deciding.price) || 0) }, `«${deciding.name.trim() || m.name}» теперь в магазине`)
                      } else void act('models/reject', { id: m.id, note: deciding.note }, 'Модель возвращена автору')
                    }}
                  >
                    {deciding.mode === 'approve' ? (
                      <>
                        <label className="field">
                          <span>Название в магазине</span>
                          <input value={deciding.name} maxLength={40} onChange={(e) => setReview({ ...deciding, name: e.target.value })} />
                        </label>
                        <label className="field">
                          <span>Цена, ₽ (автор предложил {m.price})</span>
                          <input type="number" min={0} max={10000} value={deciding.price} onChange={(e) => setReview({ ...deciding, price: Number(e.target.value) })} />
                        </label>
                        <div className="muted small admin-form-wide">Предмет сразу появится в магазине, автору {m.author} он выдаётся бесплатно.</div>
                      </>
                    ) : (
                      <label className="field admin-form-wide">
                        <span>Что исправить — автор увидит этот текст</span>
                        <textarea rows={2} maxLength={300} value={deciding.note} autoFocus onChange={(e) => setReview({ ...deciding, note: e.target.value })} />
                      </label>
                    )}
                    <div className="admin-form-foot admin-form-wide">
                      <span className="spacer" />
                      <button className="btn ghost sm" type="button" onClick={() => setReview(null)}>
                        Отмена
                      </button>
                      <button className="btn primary sm" type="submit" disabled={saving || (deciding.mode === 'reject' && !deciding.note.trim())}>
                        {saving ? <span className="spinner xs dark" /> : deciding.mode === 'approve' ? <IconCheck size={15} /> : <IconX size={15} />}
                        {deciding.mode === 'approve' ? 'Одобрить и выложить' : 'Вернуть автору'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
