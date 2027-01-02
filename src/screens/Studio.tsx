import { useCallback, useEffect, useState } from 'react'
import { useStore } from '../store'
import { confirmConflicts } from '../lib/conflicts'
import { api,marketDemo } from '../lib/ipc'
import { loaderName, timeAgo } from '../lib/format'
import { useWizard } from '../lib/studioWizard'
import type { Instance, StudioProject } from '../lib/types'
import { ConfirmDelete } from '../components/ConfirmDelete'
import { InstanceArt } from '../components/InstanceArt'
import { Modal } from '../components/Modal'
import { EmptyState, PageHead } from '../components/PageHead'
import { StudioWizard } from '../components/StudioWizard'
import { StudioAdvanced } from '../components/StudioAdvanced'
import { StudioOnline } from '../components/StudioOnline'
import { IconArchive, IconArrowRight, IconFolder, IconPencil, IconPlus, IconStudio, IconUpload } from '../components/Icons'

export function Studio() {
  const wizard = useWizard((s) => s.open)
  return wizard ? <StudioWizard /> : <Projects />
}

/**
 * Modpack Studio (ROADMAP 48): проекты своих сборок. Проект — обычная сборка с версией и описанием,
 * поэтому играть в неё, ставить моды и чинить можно как всегда. Всё хранится на компьютере.
 */
function Projects() {
  const instances = useStore((s) => s.instances)
  const system = useStore((s) => s.system)
  const toast = useStore((s) => s.toast)
  const startWizard = useWizard((s) => s.start)
  const setPack = useStore((s) => s.setPack)
  const refresh = useStore((s) => s.refreshInstances)
  const openInstance = useStore((s) => s.openInstance)
  const [projects, setProjects] = useState<StudioProject[] | null>(null)
  const [picking, setPicking] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [advanced, setAdvanced] = useState<string | null>(marketDemo?'demo-1':null)
  const [market, setMarket] = useState(false)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(
    () =>
      api
        .studioList()
        .then(setProjects)
        .catch((e) => {
          setProjects((p) => p ?? [])
          toast('error', (e as Error).message)
        }),
    [toast],
  )
  // Сборку создали, переименовали или удалили — список проектов тоже мог измениться
  useEffect(() => {
    void reload()
  }, [reload, instances])

  const memory = system?.recommendedMemoryMb ?? 6144

  /** Действие с окном прогресса установки или упаковки; второе одновременно не запускаем */
  async function run(action: () => Promise<void>) {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      setPack(null)
      setBusy(false)
    }
  }

  const importAs = (load: () => Promise<Instance | null>) =>
    run(async () => {
      const inst = await load()
      if (!inst) return
      try {
        await api.studioSave(inst.id, {})
        setEditing(inst.id)
      } finally {
        await refresh()
      }
    })

  const exportPack = (id: string) =>
    run(async () => {
      if (!(await confirmConflicts(id, 'Всё равно сохранить файл?'))) return
      const job = 'export-' + crypto.randomUUID()
      setPack({job,label:'Выберите файл',done:0,total:1})
      const path = await api.exportInstance(id,job)
      if (path) toast('success', `Модпак сохранён: ${path}`)
    })

  async function add(inst: Instance) {
    setPicking(false)
    await run(async () => {
      await api.studioSave(inst.id, {})
      await reload()
      setEditing(inst.id)
    })
  }

  async function remove(inst: Instance) {
    await run(async () => {
      await api.studioRemove(inst.id)
      await reload()
      toast('success', `«${inst.name}» убрана из Studio, сама сборка осталась`)
    })
  }

  const [query, search] = useState('')
  const [sort, order] = useState('recent')
  const rows = (projects ?? []).flatMap((project) => {
    const inst = instances.find((i) => i.id === project.instanceId)
    return inst ? [{ project, inst }] : []
  })
  const visible = rows.filter(({inst,project}) =>
    [inst.name,inst.gameVersion,loaderName(inst.loader),project.description].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a,b)=>sort==='recent' ? Date.parse(b.project.updatedAt)-Date.parse(a.project.updatedAt) : a.inst.name.localeCompare(b.inst.name,'ru'))
  const free = instances.filter((i) => !projects?.some((p) => p.instanceId === i.id))
  const edited = rows.find((r) => r.inst.id === editing)
  const active = rows.find((r) => r.inst.id === advanced)
  if(market)return <div className="screen sa"><button className="btn ghost sm" onClick={()=>setMarket(false)}>← Проекты</button><StudioOnline/></div>
  if (active) return <StudioAdvanced {...active} onClose={() => { setAdvanced(null); void reload() }} />

  return (
    <div className="screen studio-home">
      <PageHead icon={<IconStudio size={22} />} title="Modpack Studio" subtitle="Создавайте сборки бесплатно. Проекты хранятся на этом компьютере.">
        <button className="btn ghost sm" onClick={()=>setMarket(true)}>Creator Market</button>
        <button className="btn primary" onClick={startWizard}>
          <IconPlus size={16} /> Новый проект
        </button>
      </PageHead>

      <h2 className="ux-caption">Импорт проекта</h2>
      <div className="studio-sources">
        <button className="studio-source" disabled={!projects || free.length === 0} onClick={() => setPicking(true)}>
          <IconStudio size={20} />
          <span>
            <strong>Из моей сборки</strong>
            <small>{free.length ? 'Выбрать установленную сборку' : 'Свободных сборок нет'}</small>
          </span>
        </button>
        <button className="studio-source" disabled={busy} onClick={() => importAs(() => api.mrpackImport('#ff7a59', memory))}>
          <IconUpload size={20} />
          <span>
            <strong>Файл .mrpack</strong>
            <small>Модпак в формате Modrinth</small>
          </span>
        </button>
        <button className="studio-source" disabled={busy} onClick={() => importAs(() => api.importInstance('#4f8cff', memory))}>
          <IconFolder size={20} />
          <span>
            <strong>Из другого лаунчера</strong>
            <small>Prism, MultiMC, CurseForge, .minecraft</small>
          </span>
        </button>
      </div>

      {!projects && (
        <div className="center-fill">
          <span className="spinner" />
        </div>
      )}
      {projects && rows.length === 0 && (
        <EmptyState icon={<IconStudio size={34} />} title="Проектов пока нет">
          Создайте новый проект или возьмите готовую сборку: она останется на месте и будет работать как раньше.
        </EmptyState>
      )}
      {!!rows.length && <div className="studio-tools">
        <h2 className="ux-caption">Мои проекты <span>{query?visible.length+' / ':''}{rows.length}</span></h2>
        <input type="search" aria-label="Поиск проектов" placeholder="Название, версия или загрузчик" value={query} onChange={e=>search(e.target.value)}/>
        <select aria-label="Порядок проектов" value={sort} onChange={e=>order(e.target.value)}>
          <option value="recent">Сначала недавние</option><option value="name">По названию</option>
        </select>
        {!!query && <button className="btn ghost sm" onClick={()=>search('')}>Сбросить</button>}
      </div>}
      {!!rows.length && !visible.length && <p className="muted">По запросу ничего не нашлось.</p>}
      <div className="studio-list">
        {visible.map(({ project, inst }) => (
          <article key={inst.id} className="studio-card">
            <div className="studio-art">
              <InstanceArt inst={inst} cols={14} rows={14} />
              <span>{loaderName(inst.loader)} · {inst.gameVersion}</span>
            </div>
            <div className="studio-text">
              <div className="studio-title">
                <h3>{inst.name}</h3>
                <span className="tag strong">v{project.version}</span>
              </div>
              <span className="muted small">
                Изменён {timeAgo(project.updatedAt)}
              </span>
              <p className={project.description ? '' : 'muted'}>{project.description || 'Описания пока нет'}</p>
            </div>
            <div className="studio-actions">
              <button className="btn primary sm" disabled={busy} onClick={() => setAdvanced(inst.id)}>
                <IconStudio size={15} /> Продвинутый режим
              </button>
              <button className="btn ghost sm" onClick={() => openInstance(inst.id, 'mods')}>
                Моды и запуск <IconArrowRight size={14} />
              </button>
              <button className="btn ghost sm" onClick={() => setEditing(inst.id)}>
                <IconPencil size={14} /> Описание
              </button>
              <button className="btn ghost sm" disabled={busy} onClick={() => exportPack(inst.id)} title="Сохранить проект файлом .mrpack">
                <IconArchive size={14} /> .mrpack
              </button>
              <ConfirmDelete label={`${inst.name} из Studio`} question="Убрать из Studio?" disabled={busy} onConfirm={() => void remove(inst)} />
            </div>
          </article>
        ))}
      </div>

      {picking && (
        <Modal title="Из моей сборки" subtitle="Моды, миры и настройки останутся на месте" onClose={() => setPicking(false)}>
          <div className="studio-pick">
            {free.map((inst) => (
              <button key={inst.id} disabled={busy} onClick={() => void add(inst)}>
                <span className="side-thumb">
                  <InstanceArt inst={inst} cols={10} rows={10} />
                </span>
                <span>
                  <strong>{inst.name}</strong>
                  <small className="muted">
                    {loaderName(inst.loader)} {inst.gameVersion}
                  </small>
                </span>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {edited && (
        <ProjectModal
          key={edited.inst.id}
          inst={edited.inst}
          project={edited.project}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void reload()
          }}
        />
      )}
    </div>
  )
}

function ProjectModal({ inst, project, onClose, onSaved }: { inst: Instance; project: StudioProject; onClose: () => void; onSaved: () => void }) {
  const toast = useStore((s) => s.toast)
  const [version, setVersion] = useState(project.version)
  const [description, setDescription] = useState(project.description)
  const [changelog, setChangelog] = useState(project.changelog)
  const [busy, setBusy] = useState(false)

  async function save() {
    setBusy(true)
    try {
      await api.studioSave(inst.id, { version, description, changelog })
      toast('success', 'Проект сохранён')
      onSaved()
    } catch (e) {
      toast('error', (e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={inst.name}
      subtitle="Версия и первая строка описания попадут в файл .mrpack"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Отмена
          </button>
          <button className="btn primary" disabled={busy || !version.trim()} onClick={save}>
            {busy ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </>
      }
    >
      <div className="studio-form">
        <label className="field">
          <span>Версия проекта</span>
          <input value={version} onChange={(e) => setVersion(e.target.value)} maxLength={32} placeholder="1.0.0" />
        </label>
        <label className="field">
          <span>Описание</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={5} placeholder="О чём сборка и кому подойдёт" />
        </label>
        <label className="field">
          <span>Что изменилось в этой версии</span>
          <textarea value={changelog} onChange={(e) => setChangelog(e.target.value)} maxLength={4000} rows={4} placeholder="Например: добавлены карта и новые биомы" />
        </label>
      </div>
    </Modal>
  )
}
