import { useCallback, useEffect, useMemo, useState } from 'react'
import { StudioOnline } from '../components/StudioOnline'
import { rememberTab, savedTab, useStore } from '../store'
import { api } from '../lib/ipc'
import { ACCENTS, formatSize, loaderName } from '../lib/format'
import { useCatalogSearch } from '../lib/useCatalogSearch'
import type { CatalogCategory, CatalogSource, Instance, LocalContent, ProjectType, SearchHit, WorldInfo } from '../lib/types'
import { IconCheck, IconCompass, IconDownload, IconPackage, IconSearch } from '../components/Icons'
import { EmptyState, PageHead } from '../components/PageHead'
import { ConfirmDelete } from '../components/ConfirmDelete'
import { ProjectIcon, ProjectRow } from '../components/ProjectRow'
import { VersionPicker } from '../components/VersionPicker'
import { PackVersionPicker } from '../components/PackVersionPicker'

import {Boxes,Puzzle,Layers,Sun,Database,Users,LayoutGrid,List} from 'lucide-react'
const typeIcons=[Boxes,Puzzle,Layers,Sun,Database]
const TYPES: { id: ProjectType; label: string }[] = [
  { id: 'modpack', label: 'Модпаки' },
  { id: 'mod', label: 'Моды' },
  { id: 'resourcepack', label: 'Ресурспаки' },
  { id: 'shader', label: 'Шейдеры' },
  { id: 'datapack', label: 'Датапаки' },
]

/** Названия категорий Modrinth по-русски; остальные — как есть */
const CATEGORY_RU: Record<string, string> = {
  adventure: 'Приключения', cursed: 'Странное', decoration: 'Декор', economy: 'Экономика', equipment: 'Снаряжение',
  food: 'Еда', 'game-mechanics': 'Механики', library: 'Библиотеки', magic: 'Магия', management: 'Управление',
  minigame: 'Мини-игры', mobs: 'Мобы', optimization: 'Оптимизация', social: 'Общение', storage: 'Хранение',
  technology: 'Технологии', transportation: 'Транспорт', utility: 'Утилиты', worldgen: 'Генерация мира',
  combat: 'Бой', challenging: 'Сложные', 'kitchen-sink': 'Всё и сразу', lightweight: 'Лёгкие', multiplayer: 'Для сервера',
  quests: 'Квесты', 'vanilla-like': 'Как ванилла', 'audio': 'Звуки', blocks: 'Блоки', core: 'Основа', entities: 'Существа',
  environment: 'Окружение', fonts: 'Шрифты', gui: 'Интерфейс', items: 'Предметы', locale: 'Перевод', models: 'Модели',
  modded: 'Для модов', realistic: 'Реалистичные', simplistic: 'Простые', themed: 'Тематические', tweaks: 'Правки',
  'utility-pack': 'Утилиты', atmosphere: 'Атмосфера', bloom: 'Свечение', 'colored-lighting': 'Цветной свет',
  foliage: 'Листва', 'path-tracing': 'Трассировка путей', pbr: 'PBR', reflections: 'Отражения', shadows: 'Тени',
  cartoon: 'Мультяшные', fantasy: 'Фэнтези', 'semi-realistic': 'Полуреализм', vanilla: 'Ванильные',
}

const SOURCE_LABEL: Record<CatalogSource, string> = { modrinth: 'Modrinth', curseforge: 'CurseForge' }

const SORTS = [
  ['relevance', 'По релевантности'],
  ['downloads', 'По загрузкам'],
  ['follows', 'По популярности'],
  ['updated', 'Недавно обновлённые'],
] as const

import { ModUpdates } from '../components/ModUpdates'
import { ContentHistory } from '../components/ContentHistory'
import { toggleTask, useDownloads } from '../components/Downloads'

function Browse({
  inst,
  type,
  installedIds,
  onInstalled,
}: {
  inst: Instance | null
  type: ProjectType
  installedIds: Set<string>
  onInstalled: () => void
}) {
  const toast = useStore((s) => s.toast)
  const refresh = useStore((s) => s.refreshInstances)
  const openInstance = useStore((s) => s.openInstance)
  const setPack = useStore((s) => s.setPack)
  const system = useStore((s) => s.system)
  const pending = useDownloads(s => s.pending)
  const queueBusy = useDownloads(s => s.running)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<string>(type === 'modpack' ? 'downloads' : 'relevance')
  const [installing, setInstalling] = useState<Record<string, boolean>>({})
  /** Модпак, для которого открыт выбор версии */
  const [choosing, setChoosing] = useState<SearchHit | null>(null)
  /** Фильтр модпаков по версии игры ('' — любая) */
  const [packGame, setPackGame] = useState('')
  const [games, setGames] = useState<string[]>([])
  const isPack = type === 'modpack'
  const isData = type === 'datapack'
  const [source, setSourceState] = useState<CatalogSource>(() => savedTab<CatalogSource>('hyt.catalogProvider', ['modrinth', 'curseforge'], 'modrinth'))
  const setSource = (s: CatalogSource) => {
    setSourceState(s)
    setCategory('')
    rememberTab('hyt.catalogProvider', s)
  }
  const cf = source === 'curseforge'
  const [category, setCategory] = useState('')
  const [categories, setCategories] = useState<CatalogCategory[]>([])
  /** Паки, не помеченные для версии игры сборки (часто работают и на новых версиях) */
  const [allVersions, setAllVersions] = useState(false)
  const canAllVersions = type === 'resourcepack' || type === 'shader' || isData
  const anyVersion = canAllVersions && allVersions
  const [worlds, setWorlds] = useState<WorldInfo[]>([])
  const [world, setWorld] = useState('')
  const { hits, total, loading, more } = useCatalogSearch({
    query,
    type,
    sort,
    gameVersion: isPack ? packGame || undefined : anyVersion ? undefined : inst?.gameVersion,
    loader: type === 'mod' ? (inst?.loader ?? undefined) : undefined,
    category: category || undefined,
    source,
  })

  useEffect(() => {
    let live = true
    setCategories([])
    api
      .categories(source, type)
      .then((c) => live && setCategories(c))
      .catch(() => live && setCategories([]))
    return () => {
      live = false
    }
  }, [source, type])

  // Датапак ставится в мир: список миров сборки
  useEffect(() => {
    if (!isData || !inst) return
    api
      .worlds(inst.id)
      .then((w) => {
        setWorlds(w)
        setWorld((cur) => (w.some((x) => x.folder === cur) ? cur : (w[0]?.folder ?? '')))
      })
      .catch(() => setWorlds([]))
  }, [isData, inst])

  // Версии игры для фильтра модпаков: только релизы, от 1.12
  useEffect(() => {
    if (!isPack) return
    api
      .versionList()
      .then((l) =>
        setGames(l.versions.filter((v) => v.type === 'release' && !/^1\.([0-9]|1[01])(\.|$)/.test(v.id)).map((v) => v.id)),
      )
      .catch(() => setGames([]))
  }, [isPack])

  async function install(hit: SearchHit, versionId?: string) {
    if (isPack && !versionId && !hit.project_id.startsWith('cf:')) return setChoosing(hit)
    setChoosing(null)
    setInstalling((s) => ({ ...s, [hit.project_id]: true }))
    try {
      if (isPack && hit.project_id.startsWith('cf:')) {
        setPack({ label: `Готовим «${hit.title}»`, done: 0, total: 1 })
        const accent = ACCENTS[Math.floor(Math.random() * ACCENTS.length)]
        const res = await api.cfModpackInstall(hit.project_id, accent, system?.recommendedMemoryMb ?? 6144)
        await refresh()
        if (res.missing.length) {
          const failed = res.missing.filter((m) => m.includes('(не скачался')).length
          const reason = failed === res.missing.length
            ? 'они не скачались или не прошли проверку. Переустановите модпак позже'
            : failed
              ? `часть запрещена авторами для лаунчеров, ${failed} не скачались или не прошли проверку`
              : 'авторы запретили скачивание в лаунчерах'
          toast('info', `Модпак «${res.instance.name}» установлен, но без ${res.missing.length} файлов: ${reason} — ${res.missing.slice(0, 5).join(', ')}${res.missing.length > 5 ? '…' : ''}. Недостающее можно скачать с сайта CurseForge в папку mods`)
        } else toast('success', `Модпак «${res.instance.name}» установлен — можно играть`)
        openInstance(res.instance.id, 'mods')
      } else if (isPack) {
        setPack({ label: `Готовим «${hit.title}»`, done: 0, total: 1 })
        const accent = ACCENTS[Math.floor(Math.random() * ACCENTS.length)]
        const created = await api.modpackInstall(hit.project_id, accent, system?.recommendedMemoryMb ?? 6144, versionId)
        await refresh()
        toast('success', `Модпак «${created.name}» установлен — можно играть`)
        openInstance(created.id, 'mods')
      } else if (inst) {
        const res = await api.install(hit.project_id, inst.id, { anyVersion, world: isData ? world : undefined })
        const extra = res.installed.length > 1 ? ` + зависимости: ${res.installed.length - 1}` : ''
        if (res.installed.length === 0) toast('info', `${hit.title} уже стоит`)
        else toast('success', isData ? `${hit.title} добавлен в мир «${world}»` : `${hit.title} установлен${extra}`)
        onInstalled()
      }
    } catch (e) {
      toast('error', `${hit.title}: ${(e as Error).message}`)
    } finally {
      setPack(null)
      setInstalling((s) => ({ ...s, [hit.project_id]: false }))
    }
  }

  const needsLoader = type === 'mod' && !inst?.loader
  const [tileMode,setTileMode]=useState(()=>savedTab('hyt.catalogView',['tiles','list'],'tiles')==='tiles')
  const needsWorld = isData && !world

  return (
    <>
      <div className="toolbar">
        <div className="search-input grow">
          <IconSearch size={15} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isPack ? `Поиск модпаков на ${SOURCE_LABEL[source]}` : `Поиск на ${SOURCE_LABEL[source]}${anyVersion ? '' : ` для ${inst?.gameVersion ?? ''}`}`}
          />
        </div>
        <div className="segmented" role="group" aria-label="Источник">
          {(['modrinth', 'curseforge'] as const).map((s) => (
            <button key={s} className={source === s ? 'on' : ''} onClick={() => setSource(s)}>
              {SOURCE_LABEL[s]}
            </button>
          ))}
        </div>
        {categories.length > 0 && (
          <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Категория">
            <option value="">Все категории</option>
            {[...categories]
              .map((c) => ({ ...c, label: cf ? c.name : (CATEGORY_RU[c.id] ?? c.name.replace(/-/g, ' ')) }))
              .sort((a, b) => a.label.localeCompare(b.label, 'ru'))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
          </select>
        )}
        {isData && (
          <select value={world} onChange={(e) => setWorld(e.target.value)} aria-label="Мир">
            {worlds.length === 0 && <option value="">Нет миров</option>}
            {worlds.map((w) => (
              <option key={w.folder} value={w.folder}>
                Мир: {w.folder}
              </option>
            ))}
          </select>
        )}
        {canAllVersions && (
          <label className="check-inline" title="Показать и паки, которые не отмечены для вашей версии игры">
            <input type="checkbox" checked={allVersions} onChange={(e) => setAllVersions(e.target.checked)} /> Все версии
          </label>
        )}
        {isPack && (
          <select value={packGame} onChange={(e) => setPackGame(e.target.value)} aria-label="Версия игры">
            <option value="">Любая версия</option>
            {games.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        )}
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Сортировка">
          {SORTS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>

      {needsLoader && (
        <div className="info-box warn">
          <strong>Это ванильная сборка</strong>
          <span>Моды работают с Fabric, Forge, NeoForge или Quilt. Ресурспаки и шейдеры ставить можно.</span>
        </div>
      )}
      {anyVersion && (
        <div className="info-box warn">
          <strong>Показаны все версии</strong>
          <span>Автор не отметил эти паки для {inst?.gameVersion}. Обычно они работают, но часть текстур или эффектов может не сработать.</span>
        </div>
      )}
      {isData && worlds.length === 0 && (
        <div className="info-box warn">
          <strong>В сборке пока нет миров</strong>
          <span>Датапак ставится в мир. Запустите игру и создайте мир, потом возвращайтесь сюда.</span>
        </div>
      )}
      {isData && worlds.length > 0 && (
        <div className="info-box">
          <strong>Датапак ставится в выбранный мир</strong>
          <span>Он заработает при следующем входе в мир. Датапаки меняют рецепты, генерацию и правила игры без модов.</span>
        </div>
      )}
      {cf && (
        <div className="info-box">
          <strong>Каталог CurseForge</strong>
          <span>Лаунчер проверит каждый файл. Если автор запретил скачивание в сторонних лаунчерах, такой проект можно взять только с сайта CurseForge.</span>
        </div>
      )}
      {isPack && (
        <div className="info-box">
          <strong>Модпак ставится как новая сборка</strong>
          <span>Перед установкой можно выбрать версию игры и версию модпака. Лаунчер сам скачает игру, загрузчик, все моды и подходящую Java.</span>
        </div>
      )}
      {choosing && (
        <PackVersionPicker
          hit={choosing}
          preferGame={packGame || undefined}
          onClose={() => setChoosing(null)}
          onPick={(id) => install(choosing, id)}
        />
      )}

      <div className="ct-results">
        <h2 className="ux-caption">{TYPES.find(t=>t.id===type)?.label}<span>{loading?'…':total.toLocaleString('ru-RU')}</span></h2>
        <div className="segmented" role="group" aria-label="Вид каталога">{[LayoutGrid,List].map((Icon,i)=>{
          const label=i?'Список':'Плитки'
          return <button key={label} aria-label={label} title={label} aria-pressed={tileMode===(i===0)} className={tileMode===(i===0)?'on':''} onClick={()=>{setTileMode(i===0);rememberTab('hyt.catalogView',i?'list':'tiles')}}><Icon size={16}/></button>
        })}</div>
      </div>
      <div className={'project-list '+(tileMode?'ct-tiles':'ct-rows')}>
        {hits.map((hit) => {
          const installed = !isPack && !isData && (installedIds.has(hit.project_id) || (!cf && installedIds.has(hit.slug)))
          const locked = hit.distribution === false
          const busy = installing[hit.project_id]
          return (
            <ProjectRow
              key={hit.project_id}
              hit={hit}
              tags={
                isPack &&
                hit.categories
                  .filter((c) => ['fabric', 'forge', 'neoforge', 'quilt'].includes(c))
                  .map((c) => (
                    <span key={c} className="mini-tag">
                      {loaderName(c)}
                    </span>
                  ))
              }
              action={<div className="ct-actions">
                {inst && type === 'mod' && !installed && !locked && !needsLoader &&
                  <button className="btn ghost sm" disabled={busy || queueBusy || inst.running}
                    onClick={() => toggleTask({id:hit.project_id, title:hit.title, instance:inst.id, pack:inst.name})}>
                    {pending.some(t=>t.id===hit.project_id && t.instance===inst.id) ? 'Убрать из очереди' : 'В очередь'}
                  </button>}
                <button
                  className={`btn ${installed ? 'ghost' : 'primary'} install-btn`}
                  disabled={queueBusy || installed || busy || needsLoader || needsWorld || locked || Object.values(installing).some(Boolean)}
                  title={locked ? 'Автор разрешил скачивание только с сайта CurseForge' : undefined}
                  onClick={() => install(hit)}
                >
                  {installed ? (
                    <>
                      <IconCheck size={15} /> Установлен
                    </>
                  ) : locked ? (
                    'Только с сайта'
                  ) : busy ? (
                    <>
                      <span className="spinner xs dark" /> Ставим…
                    </>
                  ) : (
                    <>
                      {isPack ? <IconPackage size={15} /> : <IconDownload size={15} />} {isPack ? 'Создать сборку' : isData ? 'В мир' : 'Установить'}
                    </>
                  )}
                </button>
              </div>}
            />
          )
        })}
        {loading && hits.length === 0 && (
          <div className="empty">
            <span className="spinner" />
          </div>
        )}
        {!loading && hits.length === 0 && (
          <EmptyState small icon={<IconSearch size={26} />} title="Ничего не нашлось">
            Попробуйте другое название или сортировку
          </EmptyState>
        )}
        {hits.length > 0 && hits.length < total && (
          <button className="btn ghost wide" disabled={loading} onClick={more}>
            {loading ? 'Загружаем…' : 'Показать ещё'}
          </button>
        )}
      </div>
    </>
  )
}

type Show = 'all' | 'on' | 'off'
const KIND_LABEL = { mod: 'Мод', resourcepack: 'Ресурспак', shader: 'Шейдер' } as const

export function InstalledList({ inst, items, reload }: { inst: Instance; items: LocalContent[]; reload: () => void }) {
  const toast = useStore((s) => s.toast)
  const [picking, setPicking] = useState<LocalContent | null>(null)
  const [query, setQuery] = useState('')
  const [show, setShow] = useState<Show>('all')
  const [kind, setKind] = useState<LocalContent['kind'] | 'all'>('all')

  async function toggle(item: LocalContent) {
    try {
      await api.contentToggle(inst.id, item.kind, item.filename, !item.enabled)
      reload()
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }
  async function remove(item: LocalContent) {
    try {
      await api.contentRemove(inst.id, item.kind, item.filename)
      toast('success', `${item.title} удалён`)
      reload()
    } catch (e) {
      toast('error', (e as Error).message)
    }
  }

  const kinds = useMemo(() => [...new Set(items.map((i) => i.kind))], [items])
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter(
      (i) =>
        (show === 'all' || (show === 'on') === i.enabled) &&
        (kind === 'all' || i.kind === kind) &&
        (!q || i.title.toLowerCase().includes(q) || i.filename.toLowerCase().includes(q)),
    )
  }, [items, query, show, kind])

  if (items.length === 0) {
    return (
      <EmptyState small icon={<IconPackage size={26} />} title="Пока пусто">
        Моды, ресурспаки и шейдеры для этой сборки — во вкладке «Каталог»
      </EmptyState>
    )
  }
  const off = items.filter((i) => !i.enabled).length
  return (
    <>
      {inst.loader && items.some(i=>i.kind==='mod') && <ModUpdates key={'updates-'+inst.id} inst={inst} reload={reload}/>}
      <ContentHistory key={inst.id} id={inst.id} items={items}/>
      <div className="toolbar installed-filters">
        <div className="search-input grow">
          <IconSearch size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Поиск среди ${items.length}`} />
        </div>
        <div className="segmented">
          {(
            [
              ['all', 'Все'],
              ['on', 'Включённые'],
              ['off', `Выключенные${off ? ` · ${off}` : ''}`],
            ] as [Show, string][]
          ).map(([id, label]) => (
            <button key={id} className={show === id ? 'on' : ''} onClick={() => setShow(id)}>
              {label}
            </button>
          ))}
        </div>
        {kinds.length > 1 && (
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Тип">
            <option value="all">Любой тип</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="project-list">
        {picking && (
          <VersionPicker instanceId={inst.id} item={picking} onClose={() => setPicking(null)} onChanged={reload} />
        )}
        {visible.map((item) => (
          <div key={`${item.kind}/${item.filename}`} className={`project compact ${item.enabled ? '' : 'disabled'}`}>
            <ProjectIcon url={item.iconUrl} title={item.title} />
            <div className="project-text">
              <div className="project-title">
                <strong>{item.title}</strong>
                <span className="mini-tag">{KIND_LABEL[item.kind]}</span>
                {item.versionType && item.versionType !== 'release' && (
                  <span className={`type-badge ${item.versionType}`}>{item.versionType === 'beta' ? 'Бета' : 'Альфа'}</span>
                )}
              </div>
              <span className="muted small">
                {item.versionNumber ?? item.filename} · {formatSize(item.size)}
              </span>
            </div>
            {item.projectId && !item.projectId.startsWith('cf:') && (
              <button className="btn ghost sm" onClick={() => setPicking(item)}>
                Версия
              </button>
            )}
            <label className="switch" title={item.enabled ? 'Выключить' : 'Включить'}>
              <input type="checkbox" checked={item.enabled} onChange={() => toggle(item)} />
              <span />
            </label>
            <ConfirmDelete label={item.title} onConfirm={() => void remove(item)} />
          </div>
        ))}
        {visible.length === 0 && (
          <EmptyState
            small
            icon={<IconSearch size={26} />}
            title="Ничего не нашлось"
            action={
              <button
                className="btn ghost sm"
                onClick={() => {
                  setQuery('')
                  setShow('all')
                  setKind('all')
                }}
              >
                Сбросить фильтры
              </button>
            }
          />
        )}
      </div>
    </>
  )
}

export function Content() {
  const instances = useStore((s) => s.instances)
  const selectedId = useStore((s) => s.selectedId)
  const select = useStore((s) => s.select)
  const inst = instances.find((i) => i.id === selectedId) ?? instances[0] ?? null
  const [community,showCommunity]=useState(()=>savedTab('hyt.catalogSource',['main','community'],'main')==='community')
  const [type, setTypeState] = useState<ProjectType>(() => {
    const saved = savedTab<ProjectType>('hyt.catalogType', ['modpack', 'mod', 'resourcepack', 'shader', 'datapack'], inst?.loader ? 'mod' : 'modpack')
    // Моды в ванильную сборку не ставятся — тогда открываем модпаки
    return !inst || (saved === 'mod' && !inst.loader) ? 'modpack' : saved
  })
  const setType = (t: ProjectType) => {
    showCommunity(false)
    rememberTab('hyt.catalogSource','main')
    setTypeState(t)
    rememberTab('hyt.catalogType', t)
  }
  const [items, setItems] = useState<LocalContent[]>([])

  const dropTick = useStore((s) => s.dropTick)
  const revision = useDownloads(s=>s.revision)
  const reload = useCallback(() => {
    void dropTick
    void revision
    if (inst) api.localContent(inst.id).then(setItems).catch(() => setItems([]))
  }, [inst, dropTick, revision])
  useEffect(() => reload(), [reload])

  const installedIds = useMemo(() => new Set(items.map((i) => i.projectId).filter(Boolean) as string[]), [items])
  const isPack = type === 'modpack'

  return (
    <div className="screen catalog-hub">
      <PageHead
        icon={<IconCompass size={20} />}
        title="Каталог"
        subtitle={community?'Бесплатная установка в отдельный профиль':isPack ? 'Готовые модпаки ставятся в один клик' : 'Подбираем совместимые версии и ставим зависимости автоматически'}
      >
        {!community && !isPack && inst && (
          <label className="instance-picker">
            <span className="muted small">Ставить в</span>
            <select value={inst.id} onChange={(e) => select(e.target.value)} aria-label="Сборка">
              {instances.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} — {loaderName(i.loader)} {i.gameVersion}
                </option>
              ))}
            </select>
          </label>
        )}
      </PageHead>
      <div className="tabs">
        {TYPES.map((t,i) => {const Icon=typeIcons[i];return (
          <button key={t.id} className={!community && type === t.id ? 'on' : ''} onClick={() => setType(t.id)} disabled={!inst && t.id !== 'modpack'}>
            <Icon size={16}/>{t.label}
          </button>
        )})}
        <button className={community?'on':''} onClick={()=>{showCommunity(true);rememberTab('hyt.catalogSource','community')}}><Users size={16}/>Сборки сообщества</button>
      </div>
      {community?<div className="sa"><StudioOnline view="catalog"/></div>:!inst && !isPack ? null : (
        <Browse key={`${type}-${isPack ? '' : inst?.id}`} inst={inst} type={type} installedIds={installedIds} onInstalled={reload} />
      )}
    </div>
  )
}
