import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import type { HolidayInfo } from './holiday'
import { listen } from '@tauri-apps/api/event'
import type {
  LibraryView,
  ShareCode,
  ShareUpdatePlan,
  ShaderPlan,
  TrashedInstance,
  SharedPack,
  CosmeticSet,
  DiskUsage,
  PcReport,
  ActiveSale,
  FriendProfile,
  Account,
  DeviceCode,
  GameExitWithHint,
  GameLog,
  NewsItem,
  PackProgress,
  Screenshot,
  VersionChoice,
  WorldInfo,
  UpdateInfo,
  SavedServer,
  ServerStatus,
  SkinProfile,
  LibrarySkin,
  SharedSkins,
  SharedStatus,
  FeaturesStatus,
  AppUpdate,
  Instance,
  InstancePatch,
  LoaderVersion,
  JavaList,
  JavaRuntime,
  LaunchProgress,
  LocalContent,
  ProjectType,
  CatalogCategory,
  CatalogSource,
  SearchResult,
  SystemInfo,
  VersionsList,
  PackVersion,
  ReferralView,
  RepairReport,
  RepairResult,
  SpeedupPlan,
  SpeedupResult,
  SpeedupMode,
  SharedOptionsView,
  StudioInstall,
  StudioPlan,
  StudioProject,
} from './types'
import { mockCall, mockListen } from './mock'
import { contentSettled } from './contentRevision'
import { overlayKey } from './overlayKey'
import type { CustomBackground } from './appearance'
import type { DropResult, PlaySession, ProfileShot } from './types'
import type { CosmeticDef, CosmeticMesh, CosmeticsState, FriendInvite, FriendsState, FriendStatus, GiftNotice, HytpotchiAuth, Notice, Purchase } from './types'

/** Запущено внутри Tauri (а не в обычном браузере для предпросмотра) */
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
export const supportsGameOverlay = !isTauri || /Windows/i.test(navigator.userAgent)
export const marketDemo = !isTauri && typeof window !== 'undefined' && location.hash==='#market-demo'

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    if (!isTauri) return await mockCall<T>(cmd, args)
    return await invoke<T>(cmd, args)
  } catch (e) {
    throw new Error(typeof e === 'string' ? e : e instanceof Error ? e.message : String(e))
  } finally {
    contentSettled(cmd,args)
  }
}

export function on<T>(event: string, handler: (payload: T) => void): () => void {
  if (!isTauri) return mockListen(event, handler as (p: unknown) => void)
  let disposed = false
  let unlisten: (() => void) | null = null
  listen<T>(event, (e) => handler(e.payload)).then((fn) => {
    if (disposed) fn()
    else unlisten = fn
  })
  return () => {
    disposed = true
    unlisten?.()
  }
}

export const events = {
  progress: (h: (p: LaunchProgress) => void) => on<LaunchProgress>('launch-progress', h),
  gameWindow: (h: (id:string)=>void) => on<string>('game-window-ready',h),
  log: (h: (p: GameLog) => void) => on<GameLog>('game-log', h),
  exit: (h: (p: GameExitWithHint) => void) => on<GameExitWithHint>('game-exit', h),
  notice: (h: (text: string) => void) => on<string>('launch-notice', h),
  pack: (h: (p: PackProgress) => void) => on<PackProgress>('modpack-progress', h),
  friends: (h: (p: FriendsState) => void) => on<FriendsState>('friends-update', h),
  /** Нажали ярлык сборки, а лаунчер уже открыт */
  launchRequest: (h: () => void) => on<null>('launch-request', h),
  friendInvite: (h: (p: FriendInvite) => void) => on<FriendInvite>('friends-invite', h),
}

/** URL локального файла (скриншоты) через asset-протокол Tauri */
export async function fileSrc(path: string): Promise<string> {
  if (!isTauri) return ''
  const { convertFileSrc } = await import('@tauri-apps/api/core')
  return convertFileSrc(path)
}

export type ModUpdateReport = {
  checked:number
  skipped:string[]
  updates:{project:string; title:string; version:string; current:string; next:string}[]
}
export type GalleryShot = { instanceId: string; instanceName: string; name: string; path: string; takenAt: number; size: number }
export const api = {
  overlayClose: () => call<void>('overlay_close'),
  overlayChat: (friend:string,nick:string,count:number) => isTauri ? call<boolean>('overlay_chat',{friend,nick,count}) : Promise.resolve(false),
  overlayEnabled: (enabled:boolean, key=overlayKey()) => isTauri ? call<void>('overlay_enabled',{enabled,key}) : Promise.resolve(),
  // Игра
  versionList: () => call<VersionsList>('version_list'),
  systemInfo: () => call<SystemInfo>('system_info'),
  javaList: () => call<JavaList>('java_list'),
  javaInstall: (major: number) => call<JavaRuntime>('java_install', { major }),
  instanceList: () => call<Instance[]>('instance_list'),
  instanceCreate: (p: {
    name: string
    gameVersion: string
    loader: string | null
    /** null — рекомендуемая */
    loaderVersion?: string | null
    memoryMb: number
    memoryAuto?: boolean
    accent: string
  }) => call<Instance>('instance_create', p),
  loaderVersions: (loader: string, gameVersion: string) =>
    call<LoaderVersion[]>('loader_versions', { loader, gameVersion }),
  instanceUpdate: (id: string, patch: InstancePatch) => call<Instance>('instance_update', { id, patch }),
  /** Ярлык на рабочем столе; возвращает его имя */
  instanceShortcut: (id: string) => call<string>('instance_shortcut', { id }),
  /** Сборка, которую просят запустить с ярлыка (один раз) */
  launchRequest: () => call<string | null>('launch_request'),
  // Сборка по коду и «Мои сборки» (ROADMAP 14, 17); прогресс — modpack-progress
  sharePrepare: (instanceId: string) => call<SharedPack>('share_prepare', { instanceId }),
  shareCreate: (instanceId: string, pack: SharedPack) => call<{ code: string; expires: number }>('share_create', { instanceId, pack }),
  shareMine: () => call<{ codes: ShareCode[] }>('share_mine'),
  shareRevoke: (code: string) => call<{ codes: ShareCode[] }>('share_revoke', { code }),
  shareOpen: (code: string) => call<{ from: string; rev: number; pack: SharedPack }>('share_open', { code }),
  shareInstall: (code: string, from: string, rev: number, pack: SharedPack, job: string) =>
    call<{ instance: Instance; failed: string[] }>('share_install', { code, from, rev, pack, job }),
  /** Автор: новый список модов в уже выданный код */
  sharePush: (code: string, pack: SharedPack) => call<{ rev: number; expires: number }>('share_push', { code, pack }),
  shareCheck: (instanceId: string) => call<boolean>('share_check', { instanceId }),
  sharePlan: (instanceId: string) => call<ShareUpdatePlan>('share_plan', { instanceId }),
  shareApply: (instanceId: string, rev: number, pack: SharedPack, job: string) => call<void>('share_apply', { instanceId, rev, pack, job }),
  libraryList: () => call<LibraryView>('library_list'),
  librarySet: (enabled: boolean) => call<void>('library_set', { enabled }),
  librarySync: () => call<number>('library_sync'),
  libraryRestore: (id: string, job: string) => call<{ instance: Instance; failed: string[] }>('library_restore', { id, job }),
  libraryRemove: (id: string) => call<void>('library_remove', { id }),
  /** В корзину на неделю; возвращает ключ для trashRestore */
  instanceRemove: (id: string) => call<string>('instance_remove', { id }),
  trashList: () => call<TrashedInstance[]>('trash_list'),
  trashRestore: (key: string) => call<Instance>('trash_restore', { key }),
  trashRemove: (key: string) => call<void>('trash_remove', { key }),
  shadersPlan: (instanceId: string) => call<ShaderPlan>('shaders_plan', { instanceId }),
  shadersApply: (instanceId: string, slug: string, job: string) => call<void>('shaders_apply', { instanceId, slug, job }),
  shadersUndo: (instanceId: string) => call<void>('shaders_undo', { instanceId }),
  modConflicts: (instanceId: string) => call<string[]>('mod_conflicts', { instanceId }),
  // Modpack Studio (ROADMAP 48)
  studioList: () => call<StudioProject[]>('studio_list'),
  studioTrial: (instanceId:string) => call<Instance>('studio_trial',{instanceId}),
  studioAudit: (instanceId:string) => call<{issues:string[];licenses:string[]}>('studio_audit',{instanceId}),
  studioIcons: (instanceId:string,items:string[]) => call<Record<string,string>>('studio_icons',{instanceId,items}),
  packPause: (job:string,paused:boolean)=>call<void>('pack_pause',{job,paused}),
  creator: <T>(body:Record<string,unknown>)=>call<T>('creator_request',{body}),
  creatorPack: (action:'prepare'|'resume'|'cached'|'install'|'finish',id:string,size?:number,digest?:string,excluded?:string[])=>call<{review?:PackReview;digest?:string;size?:number;name?:string;paused?:boolean;cached?:boolean;stale?:boolean;changedMods?:string[];metadata?:{name:string;version:string;description:string;digest?:string;review?:PackReview;excluded?:string[]}}>('creator_pack',{action,id,size,digest,excluded}),
  studioFiles: (instanceId: string) => call<{path:string; size:number; editable:boolean}[]>('studio_files',{instanceId}),
  studioRead: (instanceId:string,path:string) => call<string>('studio_read_file',{instanceId,path}),
  studioWrite: (instanceId:string,path:string,text:string,expected:string|null) =>
    call<void>('studio_write_file',{instanceId,path,text,expected}),
  studioDelete: (instanceId:string,path:string) => call<void>('studio_remove_file',{instanceId,path}),
  studioAdd: (instanceId:string,folder:string) =>
    call<{added:string[];failed:{name:string;reason:string}[]}>('studio_add_files',{instanceId,folder}),
  studioVersions: (instanceId:string) =>
    call<{id:string;createdAt:string;version:string;changelog:string;auto:boolean;mods:number;own:number}[]>('studio_versions',{instanceId}),
  studioSnapshot: (instanceId:string,version:string,changelog:string) =>
    call<void>('studio_version_save',{instanceId,version,changelog}),
  studioRestore: (instanceId:string,versionId:string) => call<void>('studio_version_restore',{instanceId,versionId}),
  studioSave: (instanceId: string, patch: Partial<Pick<StudioProject, 'version' | 'description' | 'changelog'>>) =>
    call<StudioProject>('studio_save', { instanceId, patch }),
  studioRemove: (instanceId: string) => call<void>('studio_remove', { instanceId }),
  /** Подобрать версии модов и зависимости, ничего не скачивая */
  studioPlan: (gameVersion: string, loader: string, projectIds: string[]) =>
    call<StudioPlan>('studio_plan', { gameVersion, loader, projectIds }),
  /** Поставить версии из подбора (прогресс — событием modpack-progress) */
  studioInstall: (instanceId: string, versionIds: string[], job: string) =>
    call<StudioInstall>('studio_install', { instanceId, versionIds, job }),
  /** Готовый набор с CurseForge: FTB Quests с обязательными зависимостями */
  studioAddPreset: (instanceId: string, preset: 'ftb-quests') =>
    call<{ added: string[]; already: boolean }>('studio_add_preset', { instanceId, preset }),
  instanceOpenFolder: (id: string) => call<void>('instance_open_folder', { id }),
  instanceLaunch: (id: string, server?: string, world?: string, presentation?:Awaited<ReturnType<typeof import('./gamePresentation').gamePresentation>>) =>
    call<number>('instance_launch', { id, server: server ?? null, world: world ?? null, presentation }),
  instanceStop: (id: string) => call<boolean>('instance_stop', { id }),
  launchBytes: (id:string) => call<number|null>('launch_bytes',{id}),
  cancelLaunch: (id:string) => call<boolean>('launch_cancel',{id}),
  gameLogs: (id: string) => call<string[]>('game_logs', { id }),
  openDataFolder: () => call<void>('open_data_folder'),
  playLog: () => call<PlaySession[]>('play_log'),
  // Скриншоты в профиль (ROADMAP 28)
  profileShotSource: (instanceId: string, name: string) => call<string>('profile_shot_source', { instanceId, name }),
  profileShotUpload: (image: string, thumb: string, w: number, h: number) => call<ProfileShot[]>('profile_shot_upload', { image, thumb, w, h }),
  /** Профиль друга: скин, плащ, косметика, Plus, значки, достижения */
  friendProfile: (nick: string) => call<FriendProfile>('friend_profile', { nick }),
  avatarPhoto: (nick: string, cached: boolean) => call<string | null>('avatar_photo', {nick, cached}),
  avatarCache: (clear = false) => call<number>('avatar_cache', {clear}),
  profileShots: (owner?: string) => call<ProfileShot[]>('profile_shots', { owner: owner ?? null }),
  profileShotImage: (owner: string, shot: ProfileShot, kind: 't' | 'f') =>
    call<string>('profile_shot_image', { owner, id: shot.id, kind, parts: kind === 't' ? shot.thumbParts : shot.parts }),
  profileShotRemove: (id: string) => call<ProfileShot[]>('profile_shot_remove', { id }),
  profileShotReport: (owner: string, id: string, reason: string) => call<void>('profile_shot_report', { owner, id, reason }),

  // Аккаунты
  msStart: () => call<DeviceCode>('microsoft_auth_start'),
  msPoll: (deviceCode: string) => call<Account | null>('microsoft_auth_poll', { deviceCode }),
  hytRegister: (nick: string, password: string, replace?: string) =>
    call<HytpotchiAuth>('hytpotchi_register', { nick, password, replace: replace ?? null }),
  hytLogin: (nick: string, password: string, replace?: string) =>
    call<Account>('hytpotchi_login', { nick, password, replace: replace ?? null }),
  hytRecover: (nick: string, recovery: string, password: string) =>
    call<HytpotchiAuth>('hytpotchi_recover', { nick, recovery, password }),
  hytChangePassword: (accountId: string, old: string, password: string) =>
    call<void>('hytpotchi_change_password', { accountId, old, password }),
  /** Лицензия: подключить Hytpotchi автоматически (аккаунт с ником из игры) */
  hytMsConnect: (accountId: string) => call<Account>('hytpotchi_microsoft_connect', { accountId }),
  /** Лицензия: привязать к своему аккаунту Hytpotchi */
  hytMsLink: (accountId: string, nick: string, password: string) =>
    call<Account>('hytpotchi_microsoft_link', { accountId, nick, password }),
  hytMsUnlink: (accountId: string) => call<Account>('hytpotchi_microsoft_unlink', { accountId }),
  accountList: () => call<Account[]>('account_list'),
  accountRemove: (accountId: string) => call<void>('account_remove', { accountId }),
  accountSetActive: (accountId: string) => call<void>('account_set_active', { accountId }),

  // Контент
  search: (p: {
    query: string
    projectType: ProjectType
    gameVersion?: string
    loader?: string
    sort?: string
    offset?: number
    limit?: number
    category?: string
    source?: CatalogSource
  }) => {
    const { source, category, ...rest } = p
    return source === 'curseforge'
      ? call<SearchResult>('cf_search', { ...rest, category: category ? Number(category) : null })
      : call<SearchResult>('modrinth_search', { ...rest, category: category ?? null })
  },
  /** Категории каталога для фильтра */
  categories: async (source: CatalogSource, projectType: ProjectType): Promise<CatalogCategory[]> =>
    source === 'curseforge'
      ? (await call<{ id: number; name: string }[]>('cf_categories', { projectType })).map((c) => ({ id: String(c.id), name: c.name }))
      : (await call<{ name: string; header: string }[]>('modrinth_categories', { projectType }))
          .filter((c) => c.header !== 'resolutions' || projectType === 'resourcepack')
          .map((c) => ({ id: c.name, name: c.name })),
  /** Поставить проект в сборку. `anyVersion` — паки без пометки версии игры; `world` — мир для датапака. */
  install: (projectId: string, instanceId: string, opts: { anyVersion?: boolean; world?: string } = {}) =>
    call<{ installed: string[] }>(projectId.startsWith('cf:') ? 'cf_install' : 'modrinth_install', {
      projectId,
      instanceId,
      anyVersion: opts.anyVersion ?? false,
      world: opts.world ?? null,
    }),
  /** Модпак CurseForge → новая сборка; missing — моды, которые автор не разрешил раздавать */
  cfModpackInstall: (projectId: string, accent: string, memoryMb: number) =>
    call<{ instance: Instance; missing: string[] }>('cf_modpack_install', { projectId, accent, memoryMb }),
  modVersions: (projectId: string, instanceId: string) =>
    call<VersionChoice[]>('modrinth_versions', { projectId, instanceId }),
  installVersion: (versionId: string, instanceId: string) =>
    call<{ installed: string[] }>('modrinth_install_version', { versionId, instanceId }),
  localContent: (instanceId: string) => call<LocalContent[]>('local_mods_scan', { instanceId }),
  contentToggle: (instanceId: string, kind: string, filename: string, enabled: boolean) =>
    call<string>('mod_toggle', { instanceId, kind, filename, enabled }),
  contentRemove: (instanceId: string, kind: string, filename: string) =>
    call<void>('mod_remove', { instanceId, kind, filename }),

  // Ускорить игру и починить сборку
  speedupPlan: (instanceId: string) => call<SpeedupPlan>('speedup_plan', { instanceId }),
  speedupApply: (instanceId: string, projectIds: string[], memoryMb: number | null, mode: SpeedupMode, graphics: boolean) =>
    call<SpeedupResult>('speedup_apply', { instanceId, projectIds, memoryMb, mode, graphics }),
  speedupUndo: (instanceId: string) => call<number>('speedup_undo', { instanceId }),
  repairCheck: (instanceId: string) => call<RepairReport>('repair_check', { instanceId }),
  modUpdates: (instanceId:string) => call<ModUpdateReport>('mod_updates',{instanceId}),
  modUpdatesApply: (instanceId:string,selected:Record<string,string>) => call<string[]>('mod_updates_apply',{instanceId,selected}),
  repairCheckpoint: (instanceId:string) => call<[boolean,boolean]|null>('repair_checkpoint',{instanceId}),
  repairUndo: (instanceId:string) => call<void>('repair_undo',{instanceId}),
  repairApply: (instanceId: string, ids: string[]) => call<RepairResult>('repair_apply', { instanceId, ids }),

  // Миры, скриншоты, новости, модпаки
  worlds: (id: string) => call<WorldInfo[]>('world_list', { id }),
  recentWorld: (id: string) => call<string | null>('recent_world', { id }),
  worldArchives: (id: string) => call<string[]>('world_archives', { id }),
  worldRestore: (id: string, archive: string) => call<string>('world_restore', { id, archive }),
  worldCopiesGet: () => call<number>('world_copies_get'),
  worldCopiesSet: (count: number) => call<number>('world_copies_set', { count }),
  worldCopiesClear: (id: string) => call<number>('world_copies_clear', { id }),
  diskUsage: () => call<DiskUsage>('disk_usage'),
  cacheClear: () => call<number>('cache_clear'),
  pcCheck: () => call<PcReport>('pc_check'),
  worldBackup: (id: string, folder: string) => call<string>('world_backup', { id, folder }),
  worldDelete: (id: string, folder: string) => call<void>('world_delete', { id, folder }),
  openSubfolder: (id: string, sub: string) => call<void>('instance_open_subfolder', { id, sub }),
  gallery: () => call<GalleryShot[]>('gallery_list'),
  galleryReveal: ({ instanceId, name }: GalleryShot) => call<void>('gallery_reveal', { instanceId, name }),
  galleryDelete: ({ instanceId, name }: GalleryShot) => call<void>('gallery_delete', { instanceId, name }),
  galleryBackground: ({ instanceId, name }: GalleryShot) => call<CustomBackground>('gallery_set_background', { instanceId, name }),
  screenshots: (id: string) => call<Screenshot[]>('screenshot_list', { id }),
  screenshotDelete: (id: string, name: string) => call<void>('screenshot_delete', { id, name }),
  openFile: (path: string) => call<void>('open_file', { path }),
  news: () => call<NewsItem[]>('mc_news'),
  modpackVersions: (projectId: string) => call<PackVersion[]>('modpack_versions', { projectId }),
  /** Карточки модпаков по id или имени; пропавших с Modrinth в ответе нет */
  modpackInfos: (ids: string[]) => call<PackPick[]>('modpack_infos', { ids }),
  /** Подборка «Рекомендуем» (ROADMAP 12) */
  picks: () => call<{ picks: PackPick[] }>('picks_list'),
  modpackInstall: (projectId: string, accent: string, memoryMb: number, versionId?: string) =>
    call<Instance>('modpack_install', { projectId, accent, memoryMb, versionId: versionId ?? null }),
  mrpackImport: (accent: string, memoryMb: number) => call<Instance | null>('mrpack_import', { accent, memoryMb }),

  // Обновления, импорт/экспорт, обложки
  checkUpdates: (instanceId: string) => call<UpdateInfo[]>('content_check_updates', { instanceId }),
  importInstance: (accent: string, memoryMb: number) => call<Instance | null>('import_instance', { accent, memoryMb }),
  exportInstance: (id: string, job:string) => call<string | null>('export_instance', { id, job }),
  cancelExport: (job:string) => call<void>('export_cancel',{job}),
  setCover: (id: string) => call<Instance | null>('instance_set_cover', { id }),
  clearCover: (id: string) => call<Instance>('instance_clear_cover', { id }),

  // Серверы
  servers: (id: string) => call<SavedServer[]>('saved_servers', { id }),
  serverAdd: (id: string, name: string, address: string) => call<void>('saved_server_add', { id, name, address }),
  serverRemove: (id: string, address: string) => call<void>('saved_server_remove', { id, address }),
  ping: (address: string) => call<ServerStatus>('server_ping', { address }),

  // Discord
  discordStatus: () => call<{ available: boolean }>('discord_status'),
  discordSetEnabled: (enabled: boolean) => call<void>('discord_set_enabled', { enabled }),

  // Скины
  skinProfile: (accountId: string) => call<SkinProfile>('skin_profile', { accountId }),
  skinLibrary: () => call<LibrarySkin[]>('skin_library'),
  skinLibraryAdd: (variant: string) => call<LibrarySkin | null>('skin_library_add', { variant }),
  /** Установить файл из последнего броска в окно: мод — в сборку, модпак — новой сборкой, скин — в библиотеку */
  dropImport: (index: number, opts: { instanceId?: string; variant?: string; accent?: string; memoryMb?: number }) =>
    call<DropResult>('drop_import', { index, ...opts }),
  skinLibraryRemove: (id: string) => call<void>('skin_library_remove', { id }),

  // Друзья
  friendsState: () => call<FriendsState>('friends_state'),
  /** Общие настройки игры во всех сборках (ROADMAP 33) */
  sharedOptionsGet: () => call<SharedOptionsView>('shared_options_get'),
  sharedOptionsSet: (enabled: boolean) => call<SharedOptionsView>('shared_options_set', { enabled }),
  friendsRefresh: () => call<FriendsState>('friends_refresh'),
  friendsSettings: (p: { enabled?: boolean; status?: FriendStatus; hosting?: boolean }) =>
    call<FriendsState>('friends_settings', p),
  friendsRequest: (nick: string) => call<FriendsState>('friends_request', { nick }),
  /** Туннель в мир друга: адрес для игры (127.0.0.1:порт) */
  friendsJoin: (id: string) => call<string>('friends_join', { id }),
  /** Поставить ту же сборку, что у друга (прогресс — событием modpack-progress) */
  friendsSyncPack: (id: string, memoryMb: number, job: string) => call<Instance>('friends_sync_pack', { id, memoryMb, job }),
  friendsRespond: (id: string, accept: boolean) => call<FriendsState>('friends_respond', { id, accept }),
  friendsRemove: (id: string) => call<FriendsState>('friends_remove', { id }),
  friendsInvite: (p: { to: string; address?: string | null; instanceName?: string; mc?: string; loader?: string | null; note?: string }) =>
    call<FriendsState>('friends_invite', p),
  /** Чат с другом: list {id, after} | send {id, text, after} | block {id, on} | report {id, reason} */
  friendsChat: <T = { ok: true }>(action: 'list' | 'send' | 'block' | 'report', body: Record<string, unknown>) => call<T>('friends_chat', { action, body }),
  friendsDismiss: (id: string) => call<FriendsState>('friends_dismiss', { id }),

  // Внешний вид: свои фоны
  backgroundList: () => call<CustomBackground[]>('background_list'),
  backgroundAdd: () => call<CustomBackground | null>('background_add'),
  backgroundRename: (id: string, name: string) => call<CustomBackground[]>('background_rename', { id, name }),
  backgroundRemove: (id: string) => call<CustomBackground[]>('background_remove', { id }),
  skinApply: (accountId: string, skinId: string, variant: string) =>
    call<SkinProfile>('skin_apply', { accountId, skinId, variant }),
  skinReset: (accountId: string) => call<SkinProfile>('skin_reset', { accountId }),
  skinSaveCurrent: (accountId: string) => call<LibrarySkin>('skin_save_current', { accountId }),
  capeSet: (accountId: string, capeId: string | null) => call<SkinProfile>('cape_set', { accountId, capeId }),
  hytpotchiCapeUpload: (accountId: string) => call<SkinProfile | null>('hytpotchi_cape_upload', { accountId }),
  hytpotchiCapeRemove: (accountId: string) => call<SkinProfile>('hytpotchi_cape_remove', { accountId }),
  cosmeticsCatalog: () => call<{ version: number; shop?: boolean; items: CosmeticDef[]; sales?: ActiveSale[]; sets?: CosmeticSet[]; plusPrice?: number; plusDiscount?: number }>('cosmetics_catalog'),
  /** Партнёрские серверы для «Главной» (ROADMAP 16) */
  partnerServers: () => call<{ servers: PartnerServerCard[]; bot: string | null }>('partner_servers'),
  /** События для «Главной» (ROADMAP 37) */
  eventsList: () => call<{ events: GameEventCard[] }>('events_list'),
  eventImage: (id: string) => call<{ type: string; data: string }>('event_image', { id }),
  /** Сохранить текст в файл через «Сохранить как»; null — отменили */
  saveTextFile: (name: string, text: string) => call<string | null>('save_text_file', { name, text }),
  /** Темы лаунчера в магазине (ROADMAP 20) */
  themesList: () => call<{ themes: ThemeCard[] }>('themes_list'),
  /** Скачать фон купленной темы в свои фоны (уже скачанный вернётся сразу) */
  themeBgInstall: (t: ThemeCard) =>
    call<CustomBackground>('theme_bg_install', { id: t.id, name: t.name, mime: t.bg?.mime ?? '', parts: t.bg?.parts ?? 0 }),
  partnerServerImage: (id: string) => call<{ type: string; data: string }>('partner_server_image', { id }),
  partnerServerPlay: (id: string) => call<void>('partner_server_play', { id }),
  cosmeticsMesh: async (path: string, inline = false) => {
    const data = await call<{ mesh: CosmeticMesh; textures: string[] }>('cosmetics_mesh', { path, inline })
    return { ...data, textures: data.textures.map((file) => (isTauri && !file.startsWith('data:image/png;base64,') ? convertFileSrc(file) : file)) }
  },
  cosmeticsGet: (accountId: string) => call<CosmeticsState>('cosmetics_get', { accountId }),
  cosmeticsSet: (accountId: string, items: string[]) => call<CosmeticsState>('cosmetics_set', { accountId, items }),
  /** Купить предмет: открывает оплату LAVA в браузере */
  /** Купить предмет; to — подарок: ник получателя */
  shopBuy: (accountId: string, item: string, to?: string) => call<{ paymentId: string; url: string }>('shop_buy', { accountId, item, to: to ?? null }),
  /** Статус платежа; у подарка — to (кому) и gift (кому достался предмет) */
  shopPayment: (accountId: string, paymentId: string) =>
    call<{ status: 'pending' | 'succeeded' | 'canceled' | null; item: string; owned: string[]; to?: string | null; gift?: 'to' | 'payer' | 'none' | null }>(
      'shop_payment',
      { accountId, paymentId },
    ),
  /** Мои покупки и подарки, новые первыми */
  shopMine: (accountId: string) => call<{ nick: string; payments: Purchase[] }>('shop_mine', { accountId }),
  /** Колокольчик: последние уведомления и сколько непрочитанных */
  noticesList: (accountId: string) => call<{ items: Notice[]; unread: number; readAt: number }>('notices_list', { accountId }),
  noticesRead: (accountId: string, at: number) => call<{ unread: number; readAt: number }>('notices_read', { accountId, at }),
  /** Уведомление Windows (когда лаунчер свёрнут) */
  desktopNotify: (title: string, body: string) => call<void>('desktop_notify', { title, body }),
  /** Новые подарки (seen — отметить, что показали) */
  shopGifts: (accountId: string, seen = false) => call<{ gifts?: GiftNotice[] }>('shop_gifts', { accountId, seen }),
  /** Админка косметики: без nick — проверка доступа (ошибка, если не админ) */
  cosmeticsAdmin: (accountId: string, nick?: string, grant: string[] = [], revoke: string[] = []) =>
    call<{ admin?: boolean; nick?: string; owned?: string[] }>('cosmetics_admin', { accountId, nick: nick ?? null, grant, revoke }),
  /** Вкладка «Админ»: действие на сервере (me, admins, stats, crashes, player, sales…) */
  adminCall: <T = Record<string, unknown>>(accountId: string, action: string, body: Record<string, unknown> = {}) =>
    call<T>('admin_call', { accountId, action, body }),
  /** Отправить отчёт о вылете; вернёт номер отчёта */
  crashSend: (instanceId: string, accountId: string | null, exitCode: number | null, comment: string) =>
    call<string>('crash_send', { instanceId, accountId, exitCode, comment }),
  /** «Написать админу»: status — админы в сети и переписка; send — сообщение (crashId — приложенный вылет) */
  supportCall: <T = Record<string, unknown>>(accountId: string, action: 'status' | 'send' | 'history', body: Record<string, unknown> = {}) =>
    call<T>('support_call', { accountId, action, body }),
  announcement: () => call<{ announcement: { text: string; at: number } | null }>('announcement_get'),
  holiday: () => call<{ holiday: HolidayInfo | null }>('holiday_get'),
  /** Достижения: отправить заработанные в лаунчере и получить все */
  achievementsSync: (accountId: string, ids: string[]) =>
    call<{ achievements: { id: string; icon: string; name: string; desc: string; at: number }[]; total: number }>('achievements_sync', { accountId, ids }),
  /** «Пригласи друга»: me | enter {code} | device {played} (метку компьютера добавляет лаунчер); код блогера: promo/me | promo/enter {code} */
  referral: <T = ReferralView>(accountId: string, action: 'me' | 'enter' | 'device' | 'promo/me' | 'promo/enter' | 'rate/me' | 'rate/vote' | 'badges/me' | 'badges/main' | 'badges/of' | 'events/going' | 'servers/report' | 'plus/me' | 'plus/cape' | 'plus/avatar' | 'plus/design' | 'shop/wallet' | 'plus/social' | 'plus/portrait' | 'plus/profile' | 'plus/vote' | 'plus/claim' | 'plus/trial' | 'orders/mine' | 'orders/create' | 'orders/accept' | 'orders/cancel' | 'polls/current' | 'polls/vote', body?: Record<string, unknown>) =>
    call<T>('referral_call', { accountId, action, body: body ?? null }),
  holidayGift: (accountId: string) => call<{ gift: { item: string; name: string } | null; granted: boolean }>('holiday_gift', { accountId }),
  sharedSkinsGet: () => call<SharedSkins>('shared_skins_get'),
  sharedSkinsSet: (enabled: boolean, server: string | null) => call<SharedSkins>('shared_skins_set', { enabled, server }),
  skinPublish: (accountId: string) => call<SharedStatus>('skin_publish', { accountId }),

  // Обновления и статус сервисов
  features: () => call<FeaturesStatus>('features_status'),
  updateCheck: () => call<AppUpdate>('update_check'),
  updateInstall: () => call<void>('update_install'),
}

export async function showWindow(visible: boolean) {
  if (!isTauri) return
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  const w = getCurrentWindow()
  if (visible) {
    await w.show()
    await w.unminimize()
    await w.setFocus()
  } else {
    await w.hide()
  }
}

export async function openExternal(url: string) {
  if (!isTauri) {
    window.open(url, '_blank', 'noopener')
    return
  }
  const { openUrl } = await import('@tauri-apps/plugin-opener')
  await openUrl(url)
}

export async function copyText(text: string) {
  if (isTauri) {
    const { writeText } = await import('@tauri-apps/plugin-clipboard-manager')
    await writeText(text)
  } else {
    await navigator.clipboard?.writeText(text)
  }
}

export async function windowAction(action: 'minimize' | 'maximize' | 'close') {
  if (!isTauri) return
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  const w = getCurrentWindow()
  if (action === 'minimize') await w.minimize()
  else if (action === 'maximize') await w.toggleMaximize()
  else await w.close()
}

/** Карточка партнёрского сервера, как её отдаёт сервер Hytpotchi (servers.ts → publicView) */
/** Модпак в «Рекомендуем» */
export type PackReview={size:number;local:number;external:number;dependencies?:Record<string,string>;files:{path:string;bytes:number;source:string;warning?:boolean}[]}
export interface PackPick {
  projectId: string
  title: string
  description: string
  icon: string
}

export interface PartnerServerCard {
  id: string
  name: string
  address: string
  version: string
  loader: 'vanilla' | 'fabric' | 'forge' | 'neoforge' | 'quilt'
  description: string
  discord: string
  news: string
  image: boolean
  online: boolean
  players: number | null
  max: number | null
  /** Не отвечает (меньше суток) */
  down: boolean
}

/** Тема лаунчера в магазине (themes.ts → publicTheme) */
export interface ThemeCard {
  id: string
  name: string
  author: string
  colors: { accent: string; bg: string; surface: string; text: string }
  dim: number
  blur: number
  bg: { mime: string; parts: number; size: number } | null
  price: number
}

/** Событие на «Главной» (events.ts → publicEvent) */
export interface GameEventCard {
  id: string
  title: string
  description: string
  start: number
  end: number
  where:
    | { kind: 'server'; serverId: string; name: string; address: string; version: string; loader: string }
    | { kind: 'world'; host: string }
    | { kind: 'any' }
  prizes: string[]
  author: string
  going: number
  winners: { nick: string; item: string }[]
  /** Есть картинка — api.eventImage(id) */
  image?: boolean
}
