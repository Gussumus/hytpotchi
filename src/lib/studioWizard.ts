import { create } from 'zustand'
import { useStore } from '../store'
import { api } from './ipc'
import {questPath,type Chapter} from './studioQuests'
import {campaignFiles} from './questCampaign'
import { ACCENTS, loaderName } from './format'
import type { LoaderChoice } from '../components/GamePicker'
import type { Instance, StudioInstall, StudioMod, StudioPlan } from './types'

/**
 * Мастер нового проекта Studio (ROADMAP 48, этап 2). Состояние живёт вне экрана: можно уйти в другой раздел
 * и вернуться, а результат установки не потеряется, даже если экран закрыли.
 */
export type WizardStep = 'game' | 'mods' | 'check' | 'done'

/** Выбранный мод: key — короткое имя на Modrinth */
export interface PickedMod {
  key: string
  title: string
}

/** Наборы для новичка. Проверены на Modrinth 2026-12-13; чего нет под версию игры, покажет проверка. */
export const PRESETS: { id: string; title: string; about: string; mods: (loader: LoaderChoice) => PickedMod[] }[] = [
  {
    id: 'fps',
    title: 'Больше FPS',
    about: 'Игра плавнее, вид не меняется',
    mods: (loader) => [
      ...(loader === 'forge'
        ? [
            { key: 'embeddium', title: 'Embeddium' },
            { key: 'modernfix', title: 'ModernFix' },
          ]
        : [
            { key: 'sodium', title: 'Sodium' },
            { key: 'lithium', title: 'Lithium' },
          ]),
      { key: 'ferrite-core', title: 'FerriteCore' },
      { key: 'entityculling', title: 'Entity Culling' },
      { key: 'immediatelyfast', title: 'ImmediatelyFast' },
    ],
  },
  {
    id: 'handy',
    title: 'Карта и удобство',
    about: 'Карты, рецепты и подсказки',
    mods: () => [
      { key: 'xaeros-minimap', title: "Xaero's Minimap" },
      { key: 'xaeros-world-map', title: "Xaero's World Map" },
      { key: 'jei', title: 'Just Enough Items' },
      { key: 'appleskin', title: 'AppleSkin' },
      { key: 'mouse-tweaks', title: 'Mouse Tweaks' },
    ],
  },
  {
    id: 'biomes',
    title: 'Новые биомы',
    about: 'Красивый мир и компас биомов',
    mods: () => [
      { key: 'terralith', title: 'Terralith' },
      { key: 'tectonic', title: 'Tectonic' },
      { key: 'natures-compass', title: "Nature's Compass" },
    ],
  },
]

interface Result {
  questError?:string
  inst: Instance
  /** false — сборка создана, но в Studio не записалась */
  saved: boolean
  installed: StudioMod[]
  failed: { mod: StudioMod; reason: string }[]
  rejected: StudioPlan['rejected']
}

interface WizardData {
  chapters:Chapter[]
  assistantPrompt: string
  description:string
  open: boolean
  step: WizardStep
  name: string
  version: string | null
  loader: LoaderChoice
  picked: PickedMod[]
  plan: StudioPlan | null
  planError: string | null
  busy: boolean
  result: Result | null
}

interface Wizard extends WizardData {
  start: () => void
  close: () => void
  set: (patch: Partial<Pick<WizardData, 'step' | 'name' | 'version' | 'loader' | 'description'>>) => void
  toggle: (mod: PickedMod) => void
  /** Добавить весь набор, а если он уже выбран целиком — убрать */
  togglePreset: (mods: PickedMod[]) => void
  check: () => Promise<void>
  create: () => Promise<void>
  retry: () => Promise<void>
  retryQuests: () => Promise<void>
}

const empty: WizardData = {
  chapters:[],
  assistantPrompt: '',
  description:'',
  open: false,
  step: 'game',
  name: '',
  version: null,
  loader: 'fabric',
  picked: [],
  plan: null,
  planError: null,
  busy: false,
  result: null,
}

/** Номер подбора: ответ на устаревший не показываем */
let planId = 0

async function install(inst: Instance, mods: StudioMod[]): Promise<Pick<Result, 'installed' | 'failed'>> {
  if (!mods.length) return { installed: [], failed: [] }
  const { setPack } = useStore.getState()
  const job = `studio-${Date.now()}`
  setPack({ label: 'Готовим моды', done: 0, total: 1, job })
  let report: StudioInstall
  try {
    report = await api.studioInstall(inst.id, mods.map((m) => m.versionId), job)
  } catch (e) {
    // Не вышло совсем (например, нет сети): проект уже создан, моды можно докачать
    const reason = (e as Error).message
    report = { installed: [], failed: mods.map((m) => ({ versionId: m.versionId, reason })) }
  } finally {
    setPack(null)
  }
  return {
    installed: mods.filter((m) => report.installed.includes(m.versionId)),
    failed: mods.flatMap((mod) => {
      const f = report.failed.find((x) => x.versionId === mod.versionId)
      return f ? [{ mod, reason: f.reason }] : []
    }),
  }
}

export const projectName = (s: Pick<WizardData, 'name' | 'version' | 'loader'>) =>
  s.name.trim() || (s.version ? `${s.loader === 'vanilla' ? 'Minecraft' : loaderName(s.loader)} ${s.version}` : '')

export async function writeCampaign(id:string,chapters:Chapter[],existingProjectOffset?:number){
  if(!chapters.length)return
  try{
    const files=campaignFiles(chapters,existingProjectOffset)
    if(existingProjectOffset===undefined)files.unshift({path:questPath,text:JSON.stringify({format:1,chapters},null,2)})
    const existing=new Set((await api.studioFiles(id)).map(f=>f.path))
    for(const {path,text} of files){
      if(existing.has(path)&&await api.studioRead(id,path)!==text)throw Error('Файл изменён, перезапись отменена: '+path)
    }
    for(const {path,text} of files)if(!existing.has(path))await api.studioWrite(id,path,text,null)
    await api.studioAddPreset(id,'ftb-quests')
  }catch(e){return (e as Error).message||String(e)}
}

export const useWizard = create<Wizard>((set, get) => ({
  ...empty,
  start: () => set({ ...empty, open: true }),
  close: () => {
    planId++
    set({ ...empty })
  },
  set: (patch) => {
    if('version' in patch||'loader' in patch){planId++;set({...patch,plan:null,planError:null})}
    else set(patch)
  },
  toggle: (mod) =>
    set((s) => ({
      picked: s.picked.some((p) => p.key === mod.key) ? s.picked.filter((p) => p.key !== mod.key) : [...s.picked, mod],
    })),
  togglePreset: (mods) =>
    set((s) => {
      const fresh = mods.filter((m) => !s.picked.some((p) => p.key === m.key))
      return { picked: fresh.length ? [...s.picked, ...fresh] : s.picked.filter((p) => !mods.some((m) => m.key === p.key)) }
    }),

  check: async () => {
    const { version, loader, picked } = get()
    if (!version) return
    const id = ++planId
    set({ step: 'check', plan: null, planError: null })
    if (!picked.length) return set({ plan: { mods: [], rejected: [] } })
    try {
      const plan = await api.studioPlan(version, loader, picked.map((p) => p.key))
      if (id === planId) set({ plan })
    } catch (e) {
      if (id === planId) set({ planError: (e as Error).message })
    }
  },

  create: async () => {
    const s = get()
    if (!s.version || s.busy) return
    // Vanilla: моды не выбирают, даже если их отметили до смены загрузчика
    const plan: StudioPlan = (s.loader !== 'vanilla' && s.plan) || { mods: [], rejected: [] }
    const { toast, refreshInstances, select, system } = useStore.getState()
    set({ busy: true })
    try {
      const inst = await api.instanceCreate({
        name: projectName(s),
        gameVersion: s.version,
        loader: s.loader === 'vanilla' ? null : s.loader,
        memoryMb: system?.recommendedMemoryMb ?? 4096,
        accent: ACCENTS[Math.floor(Math.random() * ACCENTS.length)],
      })
      // Сначала проект, потом скачивание: обрыв сети его уже не затронет
      const saved = await api.studioSave(inst.id, s.description?{description:s.description}:{}).then(
        () => true,
        () => false,
      )
      await refreshInstances()
      select(inst.id)
      const done = await install(inst, plan.mods)
      const chapters=s.loader==='vanilla'?[]:s.chapters
      const questError=await writeCampaign(inst.id,chapters)
      set({ step: 'done', chapters, result: { inst, saved, questError, rejected: plan.rejected, ...done } })
    } catch (e) {
      toast('error', (e as Error).message)
    } finally {
      set({ busy: false })
    }
  },

  retryQuests:async()=>{
    const {result,busy,chapters}=get()
    if(!result||busy)return
    set({busy:true})
    const questError=await writeCampaign(result.inst.id,chapters)
    set({busy:false,result:{...result,questError}})
  },
  retry: async () => {
    const { result, busy } = get()
    if (!result || busy) return
    set({ busy: true })
    const done = await install(result.inst, result.failed.map((f) => f.mod))
    set({ busy: false, result: { ...result, installed: [...result.installed, ...done.installed], failed: done.failed } })
  },
}))
