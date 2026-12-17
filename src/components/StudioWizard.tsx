import { useEffect, useState, type ReactNode } from 'react'
import { useStore } from '../store'
import { api } from '../lib/ipc'
import { formatSize, loaderName } from '../lib/format'
import { PRESETS, projectName, useWizard, type WizardStep } from '../lib/studioWizard'
import { useCatalogSearch } from '../lib/useCatalogSearch'
import type { StudioMod, StudioPlan } from '../lib/types'
import { LoaderPicker, VersionSelect } from './GamePicker'
import { IconAlert, IconArrowRight, IconCheck, IconPlus, IconRefresh, IconSearch, IconStudio, IconX } from './Icons'
import { EmptyState, PageHead } from './PageHead'
import { ProjectIcon, ProjectRow } from './ProjectRow'
import { StudioAssistant } from './StudioAssistant'
import { questCount } from '../lib/questCampaign'

const STEPS: { id: WizardStep; title: string }[] = [
  { id: 'game', title: 'Игра' },
  { id: 'mods', title: 'Моды' },
  { id: 'check', title: 'Проверка' },
  { id: 'done', title: 'Готово' },
]

/** Мастер нового проекта: игра → моды → проверка → готово. Версии и зависимости подбираются сами. */
export function StudioWizard() {
  const step = useWizard((s) => s.step)
  const vanilla = useWizard((s) => s.loader === 'vanilla')
  const busy = useWizard((s) => s.busy)
  const close = useWizard((s) => s.close)
  const steps = vanilla ? STEPS.filter((s) => s.id === 'game' || s.id === 'done') : STEPS
  const at = steps.findIndex((s) => s.id === step)

  return (
    <div className="screen wizard" key={step}>
      <PageHead icon={<IconStudio size={22} />} title="Новый проект" subtitle="Соберём сборку по шагам: подходящие версии лаунчер найдёт сам">
        {step !== 'done' && (
          <button className="btn ghost" disabled={busy} onClick={close}>
            Отменить
          </button>
        )}
      </PageHead>
      <ol className="wizard-steps">
        {steps.map((s, i) => (
          <li key={s.id} className={i === at ? 'on' : i < at ? 'past' : ''} aria-current={i === at ? 'step' : undefined}>
            <b>{i < at ? <IconCheck size={13} /> : i + 1}</b> {s.title}
          </li>
        ))}
      </ol>
      {step === 'game' && <GameStep />}
      {step === 'mods' && <ModsStep />}
      {step === 'check' && <CheckStep />}
      {step === 'done' && <DoneStep />}
    </div>
  )
}

function Foot({ note, children }: { note?: ReactNode; children: ReactNode }) {
  return (
    <div className="wizard-foot">
      <span className="muted small">{note}</span>
      {children}
    </div>
  )
}

function GameStep() {
  const { name, version, loader, busy, set, create } = useWizard()
  const [supported, setSupported] = useState(true)
  const vanilla = loader === 'vanilla'

  // Загрузчик может не поддерживать эту версию игры. Нет сети — не мешаем, как в окне новой сборки.
  useEffect(() => {
    let alive = true
    setSupported(true)
    if (vanilla || !version) return
    api
      .loaderVersions(loader, version)
      .then((l) => alive && setSupported(l.length > 0))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [loader, version, vanilla])

  return (
    <>
      <div className="create-grid">
        <div className="create-left">
          <label className="field">
            <span>Название</span>
            <input
              value={name}
              onChange={(e) => set({ name: e.target.value })}
              placeholder={projectName({ name: '', version, loader }) || 'Моя сборка'}
              maxLength={48}
            />
          </label>
          <LoaderPicker value={loader} onChange={(l) => set({ loader: l })} />
          {!supported && (
            <div className="info-box warn">
              <strong>
                {loaderName(loader)} не поддерживает Minecraft {version}
              </strong>
              <span>Выберите другую версию игры или загрузчик.</span>
            </div>
          )}
          <p className="muted small">
            {vanilla
              ? 'Vanilla — чистая игра: моды в неё не ставятся, проект создадим сразу.'
              : 'Загрузчик нужен, чтобы моды работали. Не знаете, какой выбрать, — оставьте Fabric.'}
          </p>
        </div>
        <VersionSelect value={version} onChange={(v) => set({ version: v })} />
      </div>
      <Foot note={version ? `${vanilla ? 'Vanilla' : loaderName(loader)} · Minecraft ${version}` : ''}>
        {vanilla ? (
          <button className="btn primary" disabled={!version || busy} onClick={create}>
            {busy ? 'Создаём…' : 'Создать проект'}
          </button>
        ) : (
          <button className="btn primary" disabled={!version || !supported} onClick={() => set({ step: 'mods' })}>
            Выбрать моды <IconArrowRight size={15} />
          </button>
        )}
      </Foot>
    </>
  )
}

function ModsStep() {
  const { version, loader, picked, set, toggle, togglePreset, check } = useWizard()
  const [query, setQuery] = useState('')
  const { hits, total, loading, more } = useCatalogSearch({
    query,
    type: 'mod',
    gameVersion: version ?? undefined,
    loader,
    // Без запроса — самые популярные, чтобы новичку было с чего начать
    sort: query.trim() ? 'relevance' : 'downloads',
  })
  const has = (key: string) => picked.some((p) => p.key === key)

  return (
    <>
      <details className="wizard-assist" open={!!useWizard.getState().assistantPrompt}>
        <summary>Помощник Studio · собрать по описанию</summary>
        <StudioAssistant key={version+'-'+loader}/>
      </details>
      <div className="wizard-presets">
        {PRESETS.map((preset) => {
          const mods = preset.mods(loader)
          const on = mods.every((m) => has(m.key))
          return (
            <button
              key={preset.id}
              className={`studio-source ${on ? 'on' : ''}`}
              aria-pressed={on}
              title={mods.map((m) => m.title).join(', ')}
              onClick={() => togglePreset(mods)}
            >
              {on ? <IconCheck size={18} /> : <IconPlus size={18} />}
              <span>
                <strong>{preset.title}</strong>
                <small>{preset.about}</small>
              </span>
            </button>
          )
        })}
      </div>
      {picked.length > 0 && (
        <div className="wizard-picked" role="group" aria-label="Выбранные моды">
          {picked.map((p) => (
            <button key={p.key} onClick={() => toggle(p)} title="Убрать из списка" aria-label={`Убрать ${p.title}`}>
              {p.title} <IconX size={12} />
            </button>
          ))}
        </div>
      )}
      <div className="search-input">
        <IconSearch size={15} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Найти мод для ${loaderName(loader)} ${version ?? ''}`} />
      </div>
      <div className="project-list">
        {hits.map((hit) => {
          const on = has(hit.slug)
          return (
            <ProjectRow
              key={hit.project_id}
              hit={hit}
              action={
                <button
                  className={`btn ${on ? 'ghost' : 'primary'} install-btn`}
                  aria-pressed={on}
                  onClick={() => toggle({ key: hit.slug, title: hit.title })}
                >
                  {on ? <IconCheck size={15} /> : <IconPlus size={15} />} {on ? 'Выбран' : 'Добавить'}
                </button>
              }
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
            Попробуйте другое название
          </EmptyState>
        )}
        {hits.length > 0 && hits.length < total && (
          <button className="btn ghost wide" disabled={loading} onClick={more}>
            {loading ? 'Загружаем…' : 'Показать ещё'}
          </button>
        )}
      </div>
      <Foot note={picked.length ? `Выбрано модов: ${picked.length}` : 'Можно продолжить без модов и добавить их потом'}>
        <button className="btn ghost" onClick={() => set({ step: 'game' })}>
          Назад
        </button>
        <button className="btn primary" onClick={check}>
          {picked.length ? 'Проверить' : 'Без модов'} <IconArrowRight size={15} />
        </button>
      </Foot>
    </>
  )
}

function ModGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="wizard-group">
      <h3>{title}</h3>
      {hint && <p className="muted small">{hint}</p>}
      <div className="project-list">{children}</div>
    </section>
  )
}

function ModLine({ mod, note, bad }: { mod: StudioMod; note?: string; bad?: boolean }) {
  return (
    <div className="project compact">
      <ProjectIcon url={mod.iconUrl} title={mod.title} />
      <div className="project-text">
        <div className="project-title">
          <strong>{mod.title}</strong>
          {mod.versionType !== 'release' && (
            <span className={`type-badge ${mod.versionType}`}>{mod.versionType === 'alpha' ? 'Альфа' : 'Бета'}</span>
          )}
        </div>
        <span className={`small ${bad ? 'wizard-reason' : 'muted'}`}>{note ?? `${mod.versionNumber} · ${formatSize(mod.size)}`}</span>
      </div>
    </div>
  )
}

function RejectedGroup({ rejected }: { rejected: StudioPlan['rejected'] }) {
  const picked = useWizard((s) => s.picked)
  if (!rejected.length) return null
  return (
    <ModGroup title={`Не подошли: ${rejected.length}`} hint="Эти моды не ставим, причина под каждым.">
      {rejected.map((r) => (
        <div key={r.key} className="project compact">
          <span className="wizard-bad">
            <IconAlert size={18} />
          </span>
          <div className="project-text">
            <div className="project-title">
              <strong>{picked.find((p) => p.key === r.key)?.title ?? r.title}</strong>
            </div>
            <span className="small wizard-reason">{r.reason}</span>
          </div>
        </div>
      ))}
    </ModGroup>
  )
}

const neededBy = (mod: StudioMod) => (mod.requiredBy.length ? `нужен для: ${mod.requiredBy.join(', ')}` : '')

function CheckStep() {
  const { plan, planError, busy, name, version, loader, set, check, create, chapters } = useWizard()
  const own = plan?.mods.filter((m) => !m.dependency) ?? []
  const extra = plan?.mods.filter((m) => m.dependency) ?? []
  const size = plan?.mods.reduce((sum, m) => sum + m.size, 0) ?? 0

  return (
    <>
      <div className="info-box">
        <strong>{projectName({ name, version, loader })}</strong>
        <span>
          {loaderName(loader)} · Minecraft {version}. Игру и Java лаунчер скачает при первом запуске.
        </span>
      </div>
      {planError && (
        <EmptyState
          small
          icon={<IconAlert size={26} />}
          title="Не получилось подобрать моды"
          action={
            <button className="btn ghost sm" onClick={check}>
              <IconRefresh size={14} /> Повторить
            </button>
          }
        >
          {planError}
        </EmptyState>
      )}
      {!plan && !planError && (
        <EmptyState small icon={<span className="spinner" />} title="Подбираем версии">
          Ищем совместимые версии и моды, без которых выбранные не работают
        </EmptyState>
      )}
      {!!chapters.length && <div className="info-box">
        <strong>FTB Quests · {chapters.length} глав · {questCount(chapters)} заданий</strong>
        <span>После установки модов запишем книгу и главы SNBT, добавим FTB Quests с зависимостями через CurseForge.</span>
        <button className="btn ghost sm" disabled={busy} onClick={()=>useWizard.setState({chapters:[]})}>Убрать квесты</button>
      </div>}
      {plan && !chapters.length && plan.mods.length + plan.rejected.length === 0 && (
        <EmptyState small icon={<IconStudio size={26} />} title="Проект без модов">
          Моды можно добавить позже из «Каталога»
        </EmptyState>
      )}
      {plan && <RejectedGroup rejected={plan.rejected} />}
      {own.length > 0 && (
        <ModGroup title={`Поставим: ${own.length}`}>
          {own.map((m) => (
            <ModLine key={m.versionId} mod={m} />
          ))}
        </ModGroup>
      )}
      {extra.length > 0 && (
        <ModGroup title={`Добавим сами: ${extra.length}`} hint="Без этих модов выбранные не запустятся.">
          {extra.map((m) => (
            <ModLine key={m.versionId} mod={m} note={`${m.versionNumber} · ${formatSize(m.size)} · ${neededBy(m)}`} />
          ))}
        </ModGroup>
      )}
      <Foot note={plan?.mods.length ? `Модов: ${plan.mods.length} · скачаем ${formatSize(size)}` : ''}>
        <button className="btn ghost" disabled={busy} onClick={() => set({ step: 'mods' })}>
          Назад
        </button>
        <button className="btn primary" disabled={!plan || busy} onClick={create}>
          {busy ? 'Создаём…' : plan && !own.length && plan.rejected.length ? 'Создать без модов' : 'Создать проект'}
        </button>
      </Foot>
    </>
  )
}

function DoneStep() {
  const { result, busy, retry, close, chapters, retryQuests } = useWizard()
  const openInstance = useStore((s) => s.openInstance)
  if (!result) return null
  const { inst, saved, installed, failed, rejected } = result
  return (
    <>
      <div className={`info-box ${failed.length || !saved ? 'warn' : ''}`}>
        <strong>{saved ? `Проект «${inst.name}» создан` : `Сборка «${inst.name}» создана, но в Studio не записалась`}</strong>
        <span>
          {installed.length > 0 && `Поставлено модов: ${installed.length}. `}
          {failed.length > 0 && 'Часть модов не скачалась, но проект сохранён. Докачайте их: без них игра может не запуститься. '}
          {!saved && 'Добавьте сборку в Studio кнопкой «Из моей сборки»: моды останутся на месте.'}
          {saved && !failed.length && !result.questError && `Можно играть${inst.loader ? ', добавлять моды' : ''} и сохранить проект файлом .mrpack.`}
        </span>
      </div>
      {!!chapters.length && <div className={'info-box '+(result.questError?'warn':'')}>
        {result.questError?<><span>Настройка квестов не завершена. {result.questError}</span>
          <button className="btn ghost sm" disabled={busy} onClick={retryQuests}>Повторить установку квестов</button></>:
          <span>FTB Quests · записано глав {chapters.length}, заданий {questCount(chapters)}. Книга доступна в продвинутом режиме.</span>}
      </div>}
      {failed.length > 0 && (
        <ModGroup title={`Не скачались: ${failed.length}`}>
          {failed.map(({ mod, reason }) => (
            <ModLine key={mod.versionId} mod={mod} bad note={[reason, neededBy(mod)].filter(Boolean).join(' · ')} />
          ))}
          <button className="btn primary wide" disabled={busy} onClick={retry}>
            <IconRefresh size={15} /> {busy ? 'Скачиваем…' : 'Скачать ещё раз'}
          </button>
        </ModGroup>
      )}
      <RejectedGroup rejected={rejected} />
      {installed.length > 0 && (
        <ModGroup title={`Поставлены: ${installed.length}`}>
          {installed.map((m) => (
            <ModLine key={m.versionId} mod={m} />
          ))}
        </ModGroup>
      )}
      <Foot>
        <button className="btn ghost" disabled={busy} onClick={close}>
          К проектам
        </button>
        <button
          className="btn primary"
          disabled={busy}
          onClick={() => {
            close()
            openInstance(inst.id, 'mods')
          }}
        >
          Моды и запуск <IconArrowRight size={15} />
        </button>
      </Foot>
    </>
  )
}
