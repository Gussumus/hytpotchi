export type Loader = 'fabric' | 'forge' | 'neoforge' | 'quilt'

export interface Instance {
  id: string
  name: string
  gameVersion: string
  loader: Loader | null
  loaderVersion: string | null
  /** Версию загрузчика выбрал игрок (иначе лаунчер ставит рекомендуемую) */
  loaderPinned?: boolean
  versionId: string | null
  memoryMb: number
  jvmArgs: string
  accent: string | null
  createdAt: string
  lastPlayed: string | null
  playtimeSecs: number
  running: boolean
  group?: string | null
  cover?: string | null
  coverPath?: string | null
  /** Память подбирает лаунчер; memoryMb — сколько получится сейчас */
  memoryAuto?: boolean
  /** Закреплена наверху списка */
  pinned?: boolean
}

/** Опись сборки: по коду или из аккаунта (engine/profiles/share.rs) */
export interface SharedPack {
  name: string
  mc: string
  loader: Loader | null
  loaderVersion: string | null
  accent: string | null
  files: { kind: 'mod' | 'resourcepack' | 'shader'; name: string; sha1: string; size: number; url: string }[]
  /** Файлы, которых нет ни на Modrinth, ни на CurseForge */
  missing: string[]
}
/** Что изменится при обновлении сборки, поставленной по коду */
export interface ShareUpdatePlan {
  code: string
  rev: number
  from: string
  pack: SharedPack
  added: string[]
  updated: [string, string][]
  removed: string[]
  /** Другая версия игры или загрузчик: ставим рядом */
  separate: boolean
}
export interface ShaderPlan {
  /** Почему нельзя */
  unsupported: string | null
  options: { slug: string; title: string; level: string; about: string; available: boolean }[]
  active: string | null
  /** Мод, который включает шейдеры: Iris или Oculus */
  core: string
}
export interface TrashedInstance {
  key: string
  name: string
  gameVersion: string
  loader: Loader | null
  at: number
  expires: number
  size: number
}
export interface ShareCode {
  code: string
  /** Id сборки автора, из которой создан код */
  source?: string | null
  name: string
  mc: string
  loader: Loader | null
  files: number
  at: number
  expires: number
}
export interface LibraryView {
  enabled: boolean
  packs: { id: string; name: string; mc: string; loader: Loader | null; accent: string | null; files: number; missing: number; at: number; local: boolean }[]
}

/** Проект Modpack Studio (ROADMAP 48): описание поверх обычной сборки */
export interface StudioProject {
  instanceId: string
  /** Версия проекта, не игры */
  version: string
  description: string
  changelog: string
  createdAt: string
  updatedAt: string
}

/** Мод, подобранный мастером Studio до скачивания */
export interface StudioMod {
  projectId: string
  versionId: string
  title: string
  iconUrl: string | null
  versionNumber: string
  versionType: string
  size: number
  /** Добавлен автоматически: нужен другим модам */
  dependency: boolean
  requiredBy: string[]
}

export interface StudioPlan {
  mods: StudioMod[]
  /** Не подошли: key — то, что выбрал игрок */
  rejected: { key: string; title: string; reason: string }[]
}

export interface StudioInstall {
  /** versionId поставленных */
  installed: string[]
  failed: { versionId: string; reason: string }[]
}

export interface InstancePatch {
  name?: string
  memoryMb?: number
  jvmArgs?: string
  accent?: string
  /** Пустая строка — убрать из группы */
  group?: string
  /** Версия загрузчика; пустая строка — рекомендуемая */
  loaderVersion?: string
  memoryAuto?: boolean
  pinned?: boolean
}

/** Версия загрузчика (Forge, NeoForge, Fabric, Quilt) в списке для выбора */
export interface LoaderVersion {
  version: string
  stable: boolean
  recommended: boolean
}

export interface UpdateInfo {
  projectId: string
  title: string
  current: string | null
  latest: string
  versionId: string
  versionType: string
}

export interface SavedServer {
  name: string
  address: string
  icon: string | null
}

export interface ServerStatus {
  online: boolean
  players: number | null
  maxPlayers: number | null
  version: string | null
  motd: string | null
  pingMs: number | null
  favicon: string | null
}

export interface CapeView {
  id: string
  name: string
  active: boolean
  image: string | null
}

/** Деталь косметики: кубы одного цвета на части тела (координаты модели Minecraft) */
export interface CosmeticPart {
  bone: 'head' | 'body' | 'left_arm' | 'right_arm'
  color: string
  pivot?: [number, number, number]
  rot?: [number, number, number]
  anim?: 'flap_left' | 'flap_right' | 'sway' | 'spin'
  cubes: [number, number, number, number, number, number][]
}

/** Что надето и что куплено (платное надевается только купленным) */
export interface CosmeticsState {
  items: string[]
  owned: string[]
}

/** Деталь-сетка (3D-модель): mesh — путь к mesh.json на сервере */
export interface CosmeticMeshPart {
  bone: CosmeticPart['bone']
  pivot?: [number, number, number]
  rot?: [number, number, number]
  anim?: CosmeticPart['anim']
  mesh: string
}

/** Файл 3D-модели: группы треугольников, у каждой своя текстура (−1 — без текстуры) */
export interface CosmeticMesh {
  format: number
  textures: string[]
  groups: { texture: number; v: number[]; i: number[] }[]
}

/** Предмет косметики из каталога сервера Hytpotchi */
export interface CosmeticDef {
  id: string
  name: string
  slot: string
  /** Место на теле: два предмета с одним местом вместе не надеть (новый снимает старый) */
  spot?: string
  /** Цена в рублях (уже со скидкой акции), 0 — бесплатно */
  price: number
  /** Цена без скидки — есть, только когда предмет в акции */
  basePrice?: number
  /** Модель из кубов (ей же пользуются старые версии мода) */
  parts: CosmeticPart[]
  /** 3D-модель: если есть, рисуется вместо parts */
  meshes?: CosmeticMeshPart[]
  /** Снят с продажи: не купить, но у кого он есть — носят (виден только им) */
  retired?: boolean
  /** Продаётся только до этого времени, мс (ROADMAP 13) */
  saleUntil?: number
  /** Эксклюзив месяца Plus: не продаётся, его получают подписчики */
  plusOnly?: boolean
}

/** Hytpotchi Plus (ROADMAP 26): ответ /api/plus/me */
export interface PlusView {
  active: boolean
  until: number | null
  paid: boolean
  trialOnly: boolean
  price: number
  discount: number
  monthItem: string | null
  months: string[]
  capeMode: 'plus' | 'own'
  cape: boolean
  everHad: boolean
  trial: { canGive: boolean; pending: { from: string; at: number } | null }
  vote: { month: string; open: boolean; options: string[]; my: string | null } | null
  profile: { bg: string; caption: string } | null
  bgs: string[]
}

export interface SkinProfile {
  username: string
  uuid: string
  skin: string | null
  variant: 'classic' | 'slim'
  capes: CapeView[]
  shared?: SharedStatus
}

export interface SharedStatus {
  state: 'published' | 'failed' | 'not_configured'
  message: string
}

export interface SharedSkins {
  enabled: boolean
  customServer: string | null
  server: string | null
}

export interface LibrarySkin {
  id: string
  name: string
  variant: 'classic' | 'slim'
  image: string
}

/** «Общие настройки» игры: включены ли и из какой сборки запомнены */
export interface SharedOptionsView {
  enabled: boolean
  from: string | null
  at: string | null
}

export interface Account {
  id: string
  username: string
  uuid: string
  /** offline — старый офлайн-аккаунт: играть им нельзя, только перенести ник в Hytpotchi */
  kind: 'microsoft' | 'hytpotchi' | 'offline'
  active: boolean
  skinUrl: string | null
  offlineSkin?: string | null
  /** Надетый скин из библиотеки «Скинов» (аккаунт Hytpotchi): id и вид — образы его запоминают */
  offlineSkinId?: string | null
  offlineVariant?: 'classic' | 'slim' | null
  /** Microsoft: ник привязанного аккаунта Hytpotchi (друзья, косметика, поддержка) */
  hytpotchi?: string | null
}

export interface DeviceCode {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export interface VersionInfo {
  id: string
  type: 'release' | 'snapshot' | 'old_beta' | 'old_alpha'
  releaseTime: string
}

export interface VersionsList {
  latestRelease: string
  latestSnapshot: string
  versions: VersionInfo[]
}

export interface JavaRuntime {
  version: string
  majorVersion: number
  path: string
  executable: string
  vendor: string
  managed: boolean
}

export interface JavaList {
  managed: JavaRuntime[]
  system: JavaRuntime[]
}

export interface DiskUsage {
  free: number | null
  instances: { id: string; name: string; total: number; mods: number; worlds: number; copies: number }[]
  shared: number
  cache: number
}

export interface PcReport {
  os: string | null
  cpu: string | null
  cores: number
  memoryMb: number
  recommendedMemoryMb: number
  gpus: { name: string; driver: string | null; driverDate: string | null }[]
  java: number[]
  free: number | null
  level: 'weak' | 'medium' | 'strong'
  summary: string
  advice: string[]
}

export interface SystemInfo {
  totalMemoryMb: number
  recommendedMemoryMb: number
  dataDir: string
}

export type LaunchStage =
  | 'loader'
  | 'version'
  | 'java'
  | 'client'
  | 'libraries'
  | 'assets'
  | 'natives'
  | 'account'
  | 'worlds'
  | 'starting'
  | 'running'

export interface LaunchProgress {
  instanceId: string
  stage: LaunchStage
  label: string
  done: number
  total: number
}

export interface GameLog {
  instanceId: string
  line: string
  stderr: boolean
}

export interface GameExit {
  instanceId: string
  exitCode: number | null
  crashed: boolean
  killed: boolean
  playedSecs: number
}

export type ProjectType = 'mod' | 'resourcepack' | 'shader' | 'modpack' | 'datapack'
/** Откуда каталог: Modrinth или CurseForge (через сервер Hytpotchi) */
export type CatalogSource = 'modrinth' | 'curseforge'
export interface CatalogCategory {
  /** Modrinth — имя тега, CurseForge — номер категории */
  id: string
  name: string
}

/** «Пригласи друга» (ROADMAP 22) — вид для «Аккаунтов» */
export interface ReferralView {
  /** false — награды не выбраны, раздел скрыт */
  enabled: boolean
  code: string | null
  rewards: { friend: { id: string; name: string } | null; three: { id: string; name: string } | null }
  forThree: number
  maxInvited: number
  invited: { nick: string; at: number; done: number | null; blocked: boolean }[]
  done: number
  inviter: string | null
  /** Своя награда: ждёт первого запуска игры / получена / не положена (с этого компьютера уже играли) */
  mine: 'waiting' | 'done' | 'blocked' | null
  canEnter: boolean
  enterUntil: number
}

/** Версия модпака на Modrinth (выбор перед установкой) */
export interface PackVersion {
  id: string
  name: string
  number: string
  gameVersions: string[]
  loaders: string[]
  versionType: 'release' | 'beta' | 'alpha'
  date: string
}

export interface SearchHit {
  /** У CurseForge — «cf:<номер>» */
  project_id: string
  source?: CatalogSource
  /** CurseForge: автор разрешил скачивание в сторонних лаунчерах */
  distribution?: boolean
  slug: string
  title: string
  description: string
  author: string
  downloads: number
  follows: number
  icon_url: string | null
  project_type: string
  categories: string[]
  date_modified: string
}

export interface SearchResult {
  hits: SearchHit[]
  offset: number
  limit: number
  total_hits: number
}

/** Файл, брошенный в окно лаунчера (commands/drop.rs) */
export interface DroppedFile {
  index: number
  name: string
  kind: 'mod' | 'modpack' | 'skin' | 'unknown'
}

export type DropResult =
  | { kind: 'mod'; name: string; instance: string }
  | { kind: 'modpack'; instance: Instance }
  | { kind: 'skin'; id: string; name: string }

export interface LocalContent {
  filename: string
  title: string
  enabled: boolean
  size: number
  kind: 'mod' | 'resourcepack' | 'shader'
  projectId: string | null
  iconUrl: string | null
  versionNumber?: string | null
  versionType?: string | null
}

export interface VersionChoice {
  id: string
  name: string
  number: string
  versionType: 'release' | 'beta' | 'alpha' | string
  date: string
  current: boolean
  recommended: boolean
}

/** Одно действие под объяснением вылета: поднять ОЗУ, починить сборку или открыть моды */
export interface CrashAction {
  kind: 'memory' | 'repair' | 'mods'
  label: string
}

export interface CrashHint {
  title: string
  hint: string
  action: CrashAction | null
}

export interface GameExitWithHint extends GameExit {
  hint: CrashHint | null
}

export interface WorldInfo {
  folder: string
  size: number
  lastPlayed: string | null
  icon: string | null
}

export interface Screenshot {
  name: string
  path: string
  takenAt: string | null
  size: number
}

export interface NewsItem {
  title: string
  version: string
  kind: string
  image: string
  date: string | null
  summary: string | null
  url: string
}

export interface PackProgress {
  label: string
  done: number
  total: number
  /** Метка задачи (сборка друга, мастер Studio): события чужих и завершённых задач игнорируются */
  job?: string
}

export interface FeaturesStatus {
  version: string
  microsoft: boolean
  skinServer: boolean
  discord: boolean
  updater: boolean
}

export interface AppUpdate {
  supported: boolean
  currentVersion: string
  version: string | null
  notes: string | null
}

// ---------- Друзья ----------

export type FriendStatus = 'online' | 'busy' | 'invisible'

export interface FriendActivity {
  since?: number
  instance: string
  mc: string
  loader: string | null
  server?: string | null
}

/** Мир, открытый для друзей: адрес e4mc или туннель через лаунчер (relay) */
export interface FriendHost {
  address?: string | null
  relay?: boolean
  world?: string | null
  mc: string
  loader: string | null
  /** Хеш описи сборки хозяина — лаунчер поставит такую же */
  pack?: string | null
  /** Сколько модов в сборке */
  mods?: number | null
}

export interface Friend {
  id: string
  nick: string
  online: boolean
  status: FriendStatus | 'offline'
  activity: FriendActivity | null
  host: FriendHost | null
  lastSeen: number | null
}

/** Профиль друга в лаунчере (GET /api/profile/<ник>/card): как страница ?u=<ник> на сайте */
export interface FriendProfile {
  design?: ProfileDesign
  nick: string
  registered: boolean
  /** Скин и плащ — data: URL (лаунчер скачал их сам) */
  skin: { url: string; slim: boolean } | null
  cape: string | null
  /** id надетой косметики */
  worn: string[]
  /** Сколько предметов в коллекции */
  owned: number
  /** Оформление Plus: фон (aurora, sunset, night, forest, nether, end) и подпись; null — нет подписки */
  plus: { bg: string | null; caption: string } | null
  badges: { id: string; icon: string; name: string; desc: string }[]
  mainBadge: { id: string; icon: string; name: string; desc: string } | null
  achievements: { id: string; icon: string; name: string; desc: string; at: number }[]
  achievementsTotal: number
  /** Когда зарегистрирован в Hytpotchi */
  created: number | null
}

export interface ProfileDesign {
  effect?: string
  showcase?: string[]
  title?: string
  banner: string
  status: string
  bio: string
  pose?: 'idle'|'walk'|'run'|'crouch'|'fly'|'dance'
  stage?: 'lake'|'north'|'valley'
  emblem?: string
  emblemName?: string
  signature?: string
  signatureColor?: string
  awardBadge?: string
  awardTitle?: string
  nickGlow?: string
  useBanner?: boolean
  useFrame?: boolean
  useTitle?: boolean
  staffDisplay?: boolean
  displayBadge?: string
  displayItems?: string[]
  frame: string
  pins: string[]
  packs: { name: string; version:string; hours:number }[]
}

export interface FriendPerson {
  id: string
  nick: string
  at: number
}

export interface FriendInvite {
  id: string
  from: string
  fromNick: string
  at: number
  /** Адрес сервера/e4mc; null — мир друга через туннель лаунчера */
  address: string | null
  relay: boolean
  instance: { name: string; mc: string; loader: string | null } | null
  /** Хеш сборки хозяина на момент приглашения */
  pack: string | null
  note: string | null
}

/** Чат с другом (ROADMAP 8) */
export interface ChatMessage {
  id: string
  from: string
  text: string
  at: number
}
export interface ChatView {
  messages: ChatMessage[]
  /** Я не принимаю сообщения от этого друга */
  blocked: boolean
}

/** Опрос на «Главной» (ROADMAP 49); votes — только после своего голоса */
export interface PollView {
  id: string
  question: string
  options: string[]
  end: number | null
  mine: number | null
  votes: number[] | null
}

export interface FriendsSnapshot {
  me: { id: string; nick: string }
  friends: Friend[]
  requests: FriendPerson[]
  outgoing: FriendPerson[]
  invites: FriendInvite[]
  /** Колокольчик: непрочитанные уведомления и время последнего (мс) */
  inbox?: { unread: number; last: number }
  /** Чат: непрочитанные по id друга. Поля нет — сервер чата не знает */
  chat?: { unread: Record<string, number> }
}

/** Уведомление с сервера (server/skins/src/inbox.ts) */
export type ServerNoticeKind = 'gift' | 'support' | 'friend_request' | 'friend_accept' | 'announce' | 'smm'
/** Свои события лаунчера: приглашение в мир, друг зашёл в игру */
export type NoticeKind = ServerNoticeKind | 'invite' | 'playing' | 'chat'

export interface Notice {
  id: string
  kind: NoticeKind
  text: string
  at: number
  from?: string
  /** Кнопка: куда ведёт и надпись (напоминание о конце Plus → «Продлить») */
  action?: { go: 'plus'; label: string }
}

/** Мой открытый мир */
export interface LocalHost {
  instanceId: string
  instance: string
  mc: string
  loader: string | null
  address: string
  world: string | null
  /** Открыт без e4mc — друзья заходят через туннель лаунчера */
  relay: boolean
  /** Сколько модов друзья получат вместе со сборкой */
  mods: number | null
  /** Моды не с Modrinth — их друзья не получат */
  missing: string[]
}

export interface FriendsState {
  enabled: boolean
  configured: boolean
  /** Ник аккаунта Hytpotchi, от которого работают друзья */
  account: string | null
  /** Хозяин мира вошёл через Microsoft — друзьям тоже нужна лицензия */
  hostOnlineMode: boolean
  status: FriendStatus
  hosting: boolean
  snapshot: FriendsSnapshot | null
  error: string | null
  hosted: LocalHost[]
  syncing: boolean
}

/** Результат регистрации/восстановления аккаунта Hytpotchi */
export interface HytpotchiAuth {
  account: Account
  /** Код восстановления — показывается один раз */
  recovery: string | null
}

/** Акция, которая идёт сейчас: предметы дешевле, их можно купить набором (bundle) */
export interface ActiveSale {
  id: string
  name: string
  discount: number
  items: string[]
  /** Конец акции, мс */
  until: number
  /** id покупки набора: bundle_<акция> */
  bundle: string
}

/** Постоянный набор: вместе дешевле (ROADMAP 12). bundle — id покупки */
export type CosmeticSet = Omit<ActiveSale, 'until'>

/** Строка «Моих покупок» (ROADMAP 14): to — я подарил, from — мне подарили */
export interface Purchase {
  coins?:boolean
  id: string
  item: string
  items: string[]
  sum: number
  status: 'pending' | 'succeeded' | 'canceled' | 'refunding' | 'refunded'
  created: string
  to?: string
  from?: string
  /** Кому достался подарок: получателю, мне (у него уже был) или никому (был у обоих) */
  gift?: 'to' | 'payer' | 'none' | null
}

/** Новый подарок — «X подарил вам …» */
export interface GiftNotice {
  id: string
  from: string
  item: string
  at: string
}

/** «Ускорить игру» (ROADMAP 31) */
export interface SpeedupMod {
  projectId: string
  slug: string
  title: string
  about: string
  iconUrl: string | null
  /** add — поставим; have — уже есть; conflict — мешает другой мод; none — нет для этой версии */
  status: 'add' | 'have' | 'conflict' | 'none'
  note: string | null
  /** В какие режимы входит */
  modes: SpeedupMode[]
}
/** super — всё на минимум, medium — обычное ускорение, pretty — красиво, только незаметные моды */
export type SpeedupMode = 'super' | 'medium' | 'pretty'
/** Строка настроек игры, которую поменяет режим */
export interface SpeedupSetting {
  key: string
  label: string
  from: string
  to: string
}
export interface SpeedupPlan {
  unsupported: string | null
  mods: SpeedupMod[]
  modCount: number
  memory: { currentMb: number; suggestedMb: number; totalMb: number }
  canUndo: boolean
  settings: Record<SpeedupMode, SpeedupSetting[]>
  /** В сборку ещё не играли — графику настроить пока нельзя */
  noOptions: boolean
}
export interface SpeedupResult {
  installed: string[]
  failed: string[]
  memoryMb: number
  settingsChanged: number
}

/** «Починить сборку» (ROADMAP 35) */
export interface RepairProblem {
  id: string
  group: 'files' | 'java' | 'mods' | 'config'
  title: string
  detail: string
  fix: string
  recommended: boolean
}
export interface RepairReport {
  crash?: {title:string; hint:string} | null
  problems: RepairProblem[]
  checked: string[]
}
export interface RepairResult {
  done: string[]
  failed: string[]
  backupDir: string | null
  after: RepairReport
}

/** Игровая сессия из локального журнала («Моя статистика») */
export interface PlaySession {
  instanceId: string
  instanceName: string
  gameVersion: string
  loader: Loader | null
  /** Начало, ISO UTC */
  started: string
  secs: number
  withFriends: boolean
}

/** Скриншот в профиле (ROADMAP 28): виден только друзьям */
export interface ProfileShot {
  id: string
  /** Когда добавлен, мс */
  at: number
  w: number
  h: number
  parts: number
  thumbParts: number
}
