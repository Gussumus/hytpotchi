// Демо-бэкенд для предпросмотра интерфейса в обычном браузере (без Tauri).
import { ALL_ACHIEVEMENTS } from './achievements'
import { APP_VERSION } from './whatsnew'
import type { CustomOrder } from './orders'
import type {
  LibraryView,
  ShareCode,
  SharedPack, Friend, FriendInvite, FriendPerson, FriendsState, FriendStatus } from './types'
import type { Account, CrashHint, Instance, LaunchStage, LocalContent, SearchHit, StudioProject } from './types'
import cosmeticsDemo from './cosmetics-demo.json'

type Handler = (payload: unknown) => void
const listeners = new Map<string, Set<Handler>>()

export function mockListen(event: string, handler: Handler) {
  if (!listeners.has(event)) listeners.set(event, new Set())
  listeners.get(event)!.add(handler)
  return () => listeners.get(event)?.delete(handler)
}

function emit(event: string, payload: unknown) {
  listeners.get(event)?.forEach((h) => h(payload))
}

/** Демо: файлы, брошенные в окно браузера, — как событие бэкенда files-dropped */
let droppedNames: string[] = []
export function mockDrop(names: string[]) {
  droppedNames = names.slice(0, 20)
  const kindOf = (n: string) => {
    const ext = n.toLowerCase().split('.').pop()
    return ext === 'jar' ? 'mod' : ext === 'mrpack' ? 'modpack' : ext === 'png' ? 'skin' : 'unknown'
  }
  emit('files-dropped', droppedNames.map((name, index) => ({ index, name, kind: kindOf(name) })))
}

/** Демо: имитация вылета игры с объяснением (hint = null — причина неизвестна) */
export function mockCrash(instanceId: string, hint: CrashHint | null) {
  emit('game-exit', { instanceId, exitCode: 1, crashed: true, killed: false, playedSecs: 42, hint })
}
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { hytCrashDemo: typeof mockCrash }).hytCrashDemo = mockCrash
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const transfers=new Map<string,{paused:boolean}>()
const demoMedia=new Map<string,unknown[]>()
let demoPaused=false
const demoMine:Record<string,unknown>[]=[{id:'example',pack:'example',name:'Выживание с друзьями',version:'1.2.0',nick:'Demo',owner:'demo',description:'Пример заявки для проверки модерации',digest:'example',state:'review',price:199,report:'Демо · 32 части приняты',size:96*1048576,time:Date.now(),rating:0,count:0}]
let demoBio=''
const now = Date.now()
let studio: StudioProject[] = [
  {
    instanceId: 'demo-1',
    version: '1.2.0',
    description: 'Спокойное выживание для компании: карта, новые биомы и быстрая игра на слабых компьютерах.',
    changelog: 'Добавлена карта',
    createdAt: new Date(now - 864e5 * 5).toISOString(),
    updatedAt: new Date(now - 36e5 * 2).toISOString(),
  },
]
let instances: Instance[] = [
  {
    id: 'demo-1',
    name: 'Выживание с друзьями',
    gameVersion: '1.21.4',
    loader: 'fabric',
    loaderVersion: '0.16.9',
    versionId: 'fabric-loader-0.16.9-1.21.4',
    memoryMb: 4096,
    jvmArgs: '',
    accent: '#3ddc84',
    createdAt: new Date(now - 864e5 * 9).toISOString(),
    lastPlayed: new Date(now - 36e5 * 3).toISOString(),
    playtimeSecs: 3600 * 27 + 1200,
    running: false,
    group: 'С друзьями',
  },
  {
    id: 'demo-2',
    name: 'Ванилла 1.20.1',
    gameVersion: '1.20.1',
    loader: null,
    loaderVersion: null,
    versionId: null,
    memoryMb: 3072,
    jvmArgs: '',
    accent: '#4f8cff',
    createdAt: new Date(now - 864e5 * 30).toISOString(),
    lastPlayed: new Date(now - 864e5 * 4).toISOString(),
    playtimeSecs: 3600 * 5,
    running: false,
  },
  {
    id: 'demo-3',
    name: 'Техно-сборка',
    gameVersion: '1.12.2',
    loader: null,
    loaderVersion: null,
    versionId: null,
    memoryMb: 6144,
    jvmArgs: '',
    accent: '#b06cff',
    createdAt: new Date(now - 864e5 * 60).toISOString(),
    lastPlayed: null,
    playtimeSecs: 0,
    running: false,
    group: 'Эксперименты',
  },
]

/** Демо: что поменяют режимы ускорения в настройках игры */
function demoSpeedupSettings(applied: boolean) {
  if (applied) return { super: [], medium: [], pretty: [] }
  const row = (key: string, label: string, from: string, to: string) => ({ key, label, from, to })
  return {
    super: [
      row('renderDistance', 'Дальность прорисовки', '16 чанков', '6 чанков'),
      row('simulationDistance', 'Дальность симуляции', '12 чанков', '5 чанков'),
      row('graphicsMode', 'Графика', 'превосходная', 'быстрая'),
      row('particles', 'Частицы', 'все', 'минимум'),
      row('renderClouds', 'Облака', 'детальные', 'выкл'),
      row('entityShadows', 'Тени существ', 'вкл', 'выкл'),
      row('enableVsync', 'Вертикальная синхронизация', 'вкл', 'выкл'),
    ],
    medium: [
      row('renderDistance', 'Дальность прорисовки', '16 чанков', '12 чанков'),
      row('graphicsMode', 'Графика', 'превосходная', 'детальная'),
      row('particles', 'Частицы', 'все', 'меньше'),
      row('renderClouds', 'Облака', 'детальные', 'быстрые'),
    ],
    pretty: [],
  }
}
/** Демо: «Общие настройки игры» */
let demoSharedOptions = false
let demoWorldCopies = 5
const demoChatUnread: Record<string, number> = { f1: 2 }
const demoChatBlocked = new Set<string>()
const demoChats: Record<string, { id: string; from: string; text: string; at: number }[]> = {
  f1: [
    { id: 'm1', from: 'me', text: 'Нашёл деревню рядом со спавном', at: Date.now() - 26 * 3600_000 },
    { id: 'm2', from: 'f1', text: 'Супер, координаты кинь', at: Date.now() - 25 * 3600_000 },
    { id: 'm3', from: 'f1', text: 'Я уже в мире, заходи', at: Date.now() - 5 * 60_000 },
  ],
}
let demoPolls = [{ id: 'p1', question: 'Что добавить в лаунчер следующим?', options: ['Мини-игры', 'Каталог карт', 'Записи игры'], votes: [12, 31, 9], by: 'Hytpotchi', at: Date.now() - 86_400_000, end: Date.now() + 6 * 86_400_000 as number | null, closed: false }]
let demoPollMine: number | null = null
const demoWindows: Record<string, { from: number | null; to: number | null }> = { santa_hat: { from: null, to: Date.now() + 2.5 * 86_400_000 } }
let demoSets = [{ id: 'set_demon', name: 'Демон', discount: 25, items: ['horns', 'demon_wings', 'dragon_tail'] }]
let demoCache = 140_000_000
let sharedServer: string | null = null
let sharedEnabled = true

let accounts: Account[] = [
  { id: 'acc-1', username: 'Hytpotchi', uuid: 'b50ad385829d3141a2167e7d7539ba7f', kind: 'hytpotchi', active: true, skinUrl: null },
  { id: 'acc-old', username: 'OldNick', uuid: '0f0f0f0f0f0f30008000000000000000', kind: 'offline', active: false, skinUrl: null },
  // Лицензия без Hytpotchi: ник Notch занят — «Подключить» покажет конфликт, привязка к своему аккаунту сработает
  { id: 'acc-ms', username: 'Notch', uuid: '069a79f444e94726a5befca90e38aaf5', kind: 'microsoft', active: false, skinUrl: null, hytpotchi: null },
]

const hits: SearchHit[] = [
  ['sodium', 'Sodium', 'Современный движок отрисовки, заметно поднимает FPS', 'jellysquid3', 72_000_000],
  ['fabric-api', 'Fabric API', 'Базовая библиотека для модов Fabric', 'modmuss50', 95_000_000],
  ['iris', 'Iris Shaders', 'Шейдеры, совместимые с Sodium', 'coderbot', 41_000_000],
  ['modmenu', 'Mod Menu', 'Меню списка модов в игре', 'Prospector', 38_000_000],
  ['lithium', 'Lithium', 'Оптимизация игровой логики без изменения механик', 'jellysquid3', 30_000_000],
  ['xaeros-minimap', "Xaero's Minimap", 'Мини-карта с путевыми точками', 'thexaero', 22_000_000],
  ['ferrite-core', 'FerriteCore', 'Игра занимает меньше памяти', 'malte0811', 60_000_000],
  ['entityculling', 'Entity Culling', 'Не рисует мобов и сундуки за стенами', 'tr7zw', 55_000_000],
  ['immediatelyfast', 'ImmediatelyFast', 'Быстрее рисует интерфейс и текст', 'RaphiMC', 40_000_000],
  ['xaeros-world-map', "Xaero's World Map", 'Карта всего мира на весь экран', 'thexaero', 21_000_000],
  ['jei', 'Just Enough Items (JEI)', 'Рецепты всех предметов', 'mezz', 20_000_000],
  ['appleskin', 'AppleSkin', 'Показывает сытость еды', 'squeek502', 19_000_000],
  ['mouse-tweaks', 'Mouse Tweaks', 'Удобнее раскладывать предметы мышью', 'YaLTeR', 12_000_000],
  ['terralith', 'Terralith', 'Почти сто новых биомов', 'Starmute', 11_000_000],
  ['tectonic', 'Tectonic', 'Высокие горы и глубокие океаны', 'Apollo', 6_000_000],
  ['natures-compass', "Nature's Compass", 'Компас, который ищет биомы', 'ChaosTheDude', 5_000_000],
  // Тематические моды для демо помощника Studio: он ищет по английским фразам
  ['ad-astra', 'Ad Astra', 'Ракеты, планеты и космические станции', 'terrarium', 9_000_000, 'space planets rocket technology adventure'],
  ['create', 'Create', 'Механизмы, шестерёнки и автоматизация', 'simibubi', 30_000_000, 'technology automation machines decoration'],
  ['botania', 'Botania', 'Магия цветов и маны', 'Vazkii', 25_000_000, 'magic mana flowers'],
  ['irons-spellbooks', "Iron's Spells 'n Spellbooks", 'Заклинания, посохи и маги', 'iron431', 12_000_000, 'magic spells combat'],
  ['farmers-delight', "Farmer's Delight", 'Готовка, грядки и новые блюда', 'vectorwing', 28_000_000, 'food farming cooking crops'],
  ['waystones', 'Waystones', 'Камни телепортации между точками мира', 'BlayTheNinth', 40_000_000, 'transportation exploration adventure'],
  ['dungeons-and-taverns', 'Dungeons and Taverns', 'Новые подземелья и таверны', 'nova', 8_000_000, 'dungeons structures worldgen adventure loot'],
  ['when-dungeons-arise', 'When Dungeons Arise', 'Огромные подземелья с боссами', 'Aureljz', 15_000_000, 'dungeons structures bosses adventure'],
  ['iceandfire-community', 'Ice and Fire: Dragons', 'Драконы, змеи и мифические существа', 'alex', 10_000_000, 'dragons mobs creatures bosses'],
  ['alexs-mobs', "Alex's Mobs", 'Почти сто новых животных и существ', 'sbom_xela', 35_000_000, 'animals mobs creatures wildlife'],
  ['simple-voice-chat', 'Simple Voice Chat', 'Голосовой чат рядом с игроками', 'henkelmax', 30_000_000, 'social voice chat multiplayer'],
  ['supplementaries', 'Supplementaries', 'Сотни декоративных и полезных блоков', 'MehVahdJukaar', 20_000_000, 'decoration building blocks furniture'],
  ['sophisticated-backpacks', 'Sophisticated Backpacks', 'Рюкзаки с улучшениями', 'P3pp3rF1y', 25_000_000, 'storage backpacks'],
].map(([slug, title, description, author, downloads, tags]) => ({
  project_id: String(slug),
  slug: String(slug),
  title: String(title),
  description: String(description),
  author: String(author),
  downloads: Number(downloads),
  follows: Math.round(Number(downloads) / 400),
  icon_url: null,
  project_type: 'mod',
  categories: ['fabric', ...(tags ? String(tags).split(' ') : ['optimization'])],
  date_modified: new Date(now - 864e5 * 3).toISOString(),
}))

/** Демо мастера Studio: JEI «нет под версию», карта мира не скачивается с первого раза */
const demoNeedsApi = ['entityculling', 'xaeros-minimap', 'xaeros-world-map', 'appleskin', 'mouse-tweaks', 'modmenu', 'terralith']
const demoFtbQuests = new Set<string>()
let demoDownloadFails = true
function demoMod(key: string, requiredBy: string[] | null) {
  return {
    projectId: key,
    versionId: `${key}-demo`,
    title: hits.find((h) => h.slug === key)?.title ?? key,
    iconUrl: null,
    versionNumber: key === 'sodium' ? '0.6.5' : '1.4.2',
    versionType: key === 'tectonic' ? 'beta' : 'release',
    size: 400_000 + key.length * 90_000,
    dependency: requiredBy !== null,
    requiredBy: requiredBy ?? [],
  }
}

const demoSpeedup = new Set<string>()
const demoRepairs = new Map<string, typeof demoProblems>()
const demoUndo = new Map<string, typeof demoProblems>()
const demoCrash = {title:'Несовместимые моды',hint:'Загрузчик остановил запуск. Сверьте версии модов и проверьте, нет ли дубликатов.'}
const demoChecked = ['Файлы игры: 64', 'Java 21: запускается', 'Моды: 6', 'Версии модов: сверены с Modrinth', 'Настройки игры и модов']
const demoProblems = [
  {id:'conflict:demo',group:'mods',title:'Конфликт модов · Prism',detail:'Prism объявляет несовместимость с light-engine.jar.',fix:'Переместим prism.jar в резервную папку. Зависимые моды могут перестать работать.',recommended:false},
  { id: 'files', group: 'files', title: 'Повреждены или пропали файлы игры: 2 из 64', detail: 'lwjgl-glfw-3.3.3.jar, client.jar', fix: 'Скачаем их заново', recommended: true },
  { id: 'dup:sodium', group: 'mods', title: 'Мод «sodium» стоит 2 раза', detail: 'Оставим sodium-fabric-0.6.5.jar, уберём: sodium-fabric-0.5.11.jar. Две копии одного мода не дают игре запуститься.', fix: 'Лишние копии уберём в резервную папку', recommended: true },
  { id: 'wrong:jei-forge-19.21.jar', group: 'mods', title: 'Мод для Forge, а сборка на Fabric: jei-forge-19.21.jar', detail: 'Такой мод в этой сборке не заработает и может сломать запуск.', fix: 'Уберём в резервную папку', recommended: true },
  { id: 'version:oldmod-1.19.2.jar', group: 'mods', title: 'Мод для Minecraft 1.19.2, а сборка на 1.21.1: oldmod-1.19.2.jar', detail: 'Подходящей версии на Modrinth нет — мод может не заработать (а может и работать).', fix: 'Уберём в резервную папку', recommended: false },
  { id: 'config', group: 'config', title: 'Испорчены настройки модов: 1', detail: 'config\\sodium-options.json', fix: 'Уберём в резервную папку — моды создадут их заново', recommended: true },
]
const local: LocalContent[] = [
  { filename: 'sodium-fabric-0.9.3-beta.5.jar', title: 'Sodium', enabled: true, size: 1_200_000, kind: 'mod', projectId: 'sodium', iconUrl: null, versionNumber: '0.9.3-beta.5+mc26.3', versionType: 'beta' },
  { filename: 'fabric-api-0.110.jar', title: 'Fabric API', enabled: true, size: 2_300_000, kind: 'mod', projectId: 'fabric-api', iconUrl: null },
  { filename: 'journeymap.jar.disabled', title: 'journeymap', enabled: false, size: 4_100_000, kind: 'mod', projectId: null, iconUrl: null },
]

const cancelledLaunches = new Set<string>()
async function fakeLaunch(id: string) {
  cancelledLaunches.delete(id)
  const javaMajor = 21
  const stages: [LaunchStage, string, number][] = [
    ['version', 'Получение версии', 1],
    ['java', `Загрузка Java ${javaMajor}`, 48_000_000],
    ['client', 'Загрузка клиента', 1],
    ['libraries', 'Загрузка библиотек', 62],
    ['assets', 'Загрузка ресурсов', 3800],
    ['natives', 'Распаковка нативов', 1],
    ['account', 'Проверка аккаунта', 1],
    ['starting', 'Запуск игры', 1],
  ]
  for (const [stage, label, total] of stages) {
    const steps = total > 1 ? 14 : 1
    for (let i = 1; i <= steps; i++) {
      await sleep(stage === 'java' || stage === 'assets' ? 110 : 160)
      if(cancelledLaunches.delete(id))throw new Error('LAUNCH_CANCELLED')
      const done = Math.round((total * i) / steps)
      emit('launch-progress', {
        instanceId: id,
        stage,
        label: stage === 'java' ? `${label} · ${(done / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} МБ` : label,
        done,
        total,
      })
    }
  }
  instances = instances.map((i) => (i.id === id ? { ...i, running: true, lastPlayed: new Date().toISOString() } : i))
  emit('launch-progress', { instanceId: id, stage: 'running', label: 'Игра запущена', done: 1, total: 1 })
  setTimeout(()=>emit('game-window-ready',id),650)
  const lines = [
    '[Render thread/INFO]: Setting user: Hytpotchi',
    '[Render thread/INFO]: Backend library: LWJGL version 3.3.3',
    '[Render thread/WARN]: Missing sound for event: minecraft:item.goat_horn.play',
    '[Render thread/INFO]: Loaded 1290 recipes',
    '[Server thread/INFO]: Starting integrated minecraft server version 1.21.4',
    '[Render thread/INFO]: Connecting to local server',
  ]
  for (const line of lines) {
    await sleep(350)
    emit('game-log', { instanceId: id, line: `[${new Date().toLocaleTimeString()}] ${line}`, stderr: false })
  }
}

const mockFriends: {
  account: string | null
  enabled: boolean
  status: FriendStatus
  hosting: boolean
  friends: Friend[]
  requests: FriendPerson[]
  outgoing: FriendPerson[]
  invites: FriendInvite[]
} = {
  account: 'Hytpotchi',
  enabled: true,
  status: 'online',
  hosting: true,
  friends: [
    {
      id: 'f1',
      nick: 'Liza',
      online: true,
      status: 'online',
      activity: { since: Date.now()-4920000, instance: 'Выживание', mc: '1.21.4', loader: 'fabric' },
      host: { relay: true, world: 'Остров', mc: '1.21.4', loader: 'fabric', pack: 'f'.repeat(64), mods: 12 },
      lastSeen: Date.now(),
    },
    {
      id: 'f2',
      nick: 'Maks_Q',
      online: true,
      status: 'busy',
      activity: { since: Date.now()-1380000, instance: 'Техно-сборка', mc: '1.12.2', loader: null },
      host: { address: 'play.example.org', world: 'Заводы', mc: '1.12.2', loader: null },
      lastSeen: Date.now(),
    },
    { id: 'f3', nick: 'Timur', online: false, status: 'offline', activity: null, host: null, lastSeen: Date.now() - 3 * 3600e3 },
  ],
  requests: [{ id: 'r1', nick: 'Danya', at: Date.now() - 600e3 }],
  outgoing: [],
  invites: [
    {
      id: 'i1',
      from: 'f1',
      fromNick: 'Liza',
      at: Date.now(),
      address: null,
      relay: true,
      pack: 'f'.repeat(64),
      instance: { name: 'Выживание', mc: '1.21.4', loader: 'fabric' },
      note: 'Заходи, строим базу!',
    },
    {
      id: 'i2',
      from: 'f2',
      fromNick: 'Maks_Q',
      at: Date.now(),
      address: 'old.example.org',
      relay: false,
      pack: null,
      instance: { name: 'Техно-сборка', mc: '1.12.2', loader: null },
      note: null,
    },
  ],
}

function mockFriendsState(): FriendsState {
  const f = mockFriends
  return structuredClone({
    enabled: f.enabled,
    configured: true,
    account: f.account,
    hostOnlineMode: false,
    status: f.status,
    hosting: f.hosting,
    error: null,
    syncing: false,
    hosted: [],
    snapshot: {
      me: { id: 'me', nick: f.account ?? 'Hytpotchi' },
      friends: f.friends,
      requests: f.requests,
      outgoing: f.outgoing,
      invites: f.invites,
      chat: { unread: { ...demoChatUnread } },
    },
  })
}

const mockBackgrounds:{ id: string; name: string; kind: string; path: string; file: string }[] = []

function pickBrowserFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    input.click()
  })
}

let demoCosmetics: string[] = ['top_hat']
// Демо-магазин: «оплата» проходит на второй проверке статуса
let demoOwned: string[] = []
/** «Рекомендуем» (ROADMAP 12): что «есть» на демо-Modrinth и что стоит в подборке */
const demoPackInfos = [
  { projectId: 'FAbricOp', slug: 'fabulously-optimized', title: 'Fabulously Optimized', description: 'Больше FPS и удобные мелочи поверх обычной игры.', icon: '' },
  { projectId: 'CobbleMn', slug: 'cobblemon-fabric', title: 'Cobblemon', description: 'Покемоны в Minecraft: ловите, тренируйте и сражайтесь.', icon: '' },
  { projectId: 'BetterMc', slug: 'better-mc', title: 'Better MC', description: 'Новые биомы, боссы и приключения для долгой игры с друзьями.', icon: '' },
]
let demoPicks = [...demoPackInfos.slice(0, 2).map((p) => ({ projectId: p.projectId, title: p.title, description: p.description, icon: p.icon })),
  // Нет на «Modrinth»: игроку не показывается, в админке — пометка
  { projectId: 'GonePack', title: 'Удалённая сборка', description: 'Её убрали с Modrinth.', icon: '' },
]
const demoPayments = new Map<string, { item: string; checks: number; to?: string; done?: boolean }>()
/** Демо: колокольчик прочитан до этого времени */
let demoNoticesRead = 0
/** Демо: подарок от Alex уже показали */
let demoGiftSeen = typeof location!=='undefined' && location.hash==='#profile'
const demoAdminOwned = new Map<string, string[]>()
const demoPrice = (id: string) => cosmeticsDemo.items.find((c) => c.id === id)?.price ?? 0
const demoState = () => ({
  items: demoCosmetics.filter((id) => demoPrice(id) === 0 || demoOwned.includes(id)),
  owned: demoOwned,
})

type DemoVersion = {id:string;createdAt:string;auto:boolean;project:StudioProject;files:Map<string,string>;items:LocalContent[]}
const demoFiles = new Map<string,Map<string,string>>()
const demoHistory = new Map<string,DemoVersion[]>()

const demoPack: SharedPack = {
  name: 'Выживание с Лизой', mc: '1.21.4', loader: 'fabric', loaderVersion: '0.16.9', accent: '#3ddc84',
  files: ['sodium-fabric-0.6.5.jar', 'lithium-fabric-0.14.3.jar', 'iris-1.8.5.jar', 'jei-1.21.4.jar'].map((name) => ({ kind: 'mod' as const, name, sha1: 'a'.repeat(40), size: 900_000, url: 'https://cdn.modrinth.com/' })),
  missing: ['my-own-mod.jar'],
}
let demoCodes: ShareCode[] = []
let demoTrash: { key: string; at: number; inst: Instance }[] = []
let demoUpdated = false
let demoShader: string | null = null
const demoLibrary: LibraryView = {
  enabled: false,
  packs: [
    { id: 'lib-1', name: 'Выживание с Лизой', mc: '1.21.4', loader: 'fabric', accent: null, files: 42, missing: 1, at: Date.now() - 86_400_000, local: false },
    { id: 'lib-2', name: 'Create', mc: '1.20.1', loader: 'forge', accent: null, files: 118, missing: 0, at: Date.now() - 3 * 86_400_000, local: true },
  ],
}

export async function mockCall<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  await sleep(120)
  const r = (v: unknown) => v as T
  switch (cmd) {
    case 'version_list': {
      const ids = ['24w45a', '1.21.4', '1.21.3', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.18.2', '1.16.5', '1.12.2', '1.8.9', '1.7.10']
      return r({
        latestRelease: '1.21.4',
        latestSnapshot: '24w45a',
        versions: ids.map((id, n) => ({ id, type: id.includes('w') ? 'snapshot' : 'release', releaseTime: new Date(now - n * 864e5 * 40).toISOString() })),
      })
    }
    case 'system_info':
      return r({ totalMemoryMb: 16384, recommendedMemoryMb: 6144, dataDir: 'C:\\Users\\you\\AppData\\Roaming\\.hytpotchi' })
    case 'java_list':
      return r({
        managed: [
          { version: '21.0.5+11', majorVersion: 21, path: '…/java/temurin-21', executable: '', vendor: 'Eclipse Temurin', managed: true },
          { version: '17.0.13+11', majorVersion: 17, path: '…/java/temurin-17', executable: '', vendor: 'Eclipse Temurin', managed: true },
        ],
        system: [],
      })
    case 'java_install':
      await sleep(1200)
      return r({ version: `${args.major}`, majorVersion: args.major, path: '', executable: '', vendor: 'Eclipse Temurin', managed: true })
    case 'instance_list':
      return r(instances)
    case 'instance_create': {
      const inst: Instance = {
        id: `demo-${Math.random().toString(36).slice(2, 8)}`,
        name: String(args.name),
        gameVersion: String(args.gameVersion),
        loader: (args.loader as Instance['loader']) ?? null,
        loaderVersion: args.loaderVersion ? String(args.loaderVersion) : null,
        loaderPinned: Boolean(args.loaderVersion),
        versionId: null,
        memoryMb: Number(args.memoryMb),
        memoryAuto: args.memoryAuto !== false,
        jvmArgs: '',
        accent: String(args.accent),
        createdAt: new Date().toISOString(),
        lastPlayed: null,
        playtimeSecs: 0,
        running: false,
      }
      instances = [inst, ...instances]
      return r(inst)
    }
    case 'instance_shortcut':
      return r(instances.find((i) => i.id === args.id)?.name ?? 'Сборка')
    case 'launch_request':
      return r(null)
    case 'share_prepare': {
      await sleep(500)
      const inst = instances.find((i) => i.id === args.instanceId) ?? instances[0]
      return r({ ...demoPack, name: inst.name, mc: inst.gameVersion, loader: inst.loader })
    }
    case 'share_create':
      demoCodes = [{ code: 'K7QXW2MRTA', source: String(args.instanceId), name: demoPack.name, mc: demoPack.mc, loader: demoPack.loader, files: demoPack.files.length, at: Date.now(), expires: Date.now() + 90 * 86_400_000 }, ...demoCodes]
      return r({ code: 'K7QXW2MRTA', expires: Date.now() + 90 * 86_400_000 })
    case 'share_mine':
      return r({ codes: demoCodes })
    case 'share_revoke':
      demoCodes = demoCodes.filter((c) => c.code !== args.code)
      return r({ codes: demoCodes })
    case 'share_open':
      await sleep(400)
      if (args.code === 'AAAAAAAAAA') throw new Error('Такого кода нет. Проверьте буквы или попросите новый: код живёт 90 дней')
      return r({ from: 'Liza', rev: 1, pack: demoPack })
    case 'share_push':
      return r({ rev: 2, expires: Date.now() + 90 * 86_400_000 })
    case 'share_check':
      return r(!demoUpdated && args.instanceId === instances[0]?.id)
    case 'share_plan':
      await sleep(400)
      return r({ code: 'K7QXW2MRTA', rev: 2, from: 'Liza', pack: demoPack, added: ['jei-1.21.4.jar'], updated: [['sodium-fabric-0.6.4.jar', 'sodium-fabric-0.6.5.jar']], removed: ['phosphor-0.8.jar'], separate: false })
    case 'share_apply':
      for (let i = 0; i <= 4; i++) {
        emit('modpack-progress', { label: 'Обновляем сборку', done: i, total: 4, job: args.job })
        await sleep(100)
      }
      demoUpdated = true
      return r(undefined)
    case 'shaders_plan': {
      await sleep(400)
      const loader = instances.find((i) => i.id === args.instanceId)?.loader
      return r({
        unsupported: loader ? null : 'Шейдеры работают только в сборке с загрузчиком Fabric, Quilt, Forge или NeoForge',
        active: demoShader, core: 'Iris',
        options: loader ? [
          { slug: 'makeup-ultra-fast-shaders', title: 'MakeUp Ultra Fast', level: 'Слабый компьютер', about: 'Мягкий свет и вода, меньше всего нагружает видеокарту', available: true },
          { slug: 'complementary-reimagined', title: 'Complementary Reimagined', level: 'Средний компьютер', about: 'Тени, свет и вода в стиле самой игры', available: true },
          { slug: 'bsl-shaders', title: 'BSL', level: 'Мощный компьютер', about: 'Яркое кинематографичное освещение, нужна хорошая видеокарта', available: true },
        ] : [],
      })
    }
    case 'shaders_apply':
      await sleep(500)
      demoShader = String(args.slug)
      return r(undefined)
    case 'shaders_undo':
      demoShader = null
      return r(undefined)
    case 'mod_conflicts':
      return r([])
    case 'share_install':
    case 'library_restore': {
      for (let i = 0; i <= 8; i++) {
        emit('modpack-progress', { label: 'Скачиваем файлы сборки', done: i, total: 8, job: args.job })
        await sleep(100)
      }
      const saved = demoLibrary.packs.find((p) => p.id === args.id)
      if (saved) saved.local = true
      const inst = { ...instances[0], id: `demo-${Date.now()}`, name: saved?.name ?? demoPack.name, gameVersion: demoPack.mc, loader: demoPack.loader, running: false, pinned: false, lastPlayed: null, playtimeSecs: 0 }
      instances = [...instances, inst]
      return r({ instance: inst, failed: [] })
    }
    case 'library_list':
      return r({ ...demoLibrary, packs: [...demoLibrary.packs] })
    case 'library_set':
      demoLibrary.enabled = Boolean(args.enabled)
      return r(undefined)
    case 'library_sync':
      return r(0)
    case 'library_remove':
      demoLibrary.packs = demoLibrary.packs.filter((p) => p.id !== args.id)
      return r(undefined)
    case 'loader_versions': {
      await sleep(400)
      const builds: Record<string, string[]> = {
        forge: ['47.4.29', '47.4.28', '47.4.10', '47.3.0', '47.2.17', '47.1.0'],
        neoforge: ['21.1.180', '21.1.172', '21.1.77', '21.1.1-beta'],
        fabric: ['0.20.1', '0.19.5', '0.18.4', '0.17.3'],
        quilt: ['0.30.2', '0.30.0-beta.8', '0.29.2'],
      }
      const list = builds[String(args.loader)] ?? []
      const recommended = String(args.loader) === 'forge' ? '47.4.28' : list.find((v) => !v.includes('beta'))
      return r(list.map((v) => ({ version: v, stable: !v.includes('beta'), recommended: v === recommended })))
    }
    case 'instance_update': {
      const patch = { ...(args.patch as Record<string, unknown>) }
      if (typeof patch.loaderVersion === 'string') {
        patch.loaderPinned = patch.loaderVersion !== ''
        patch.loaderVersion = patch.loaderVersion || null
      }
      instances = instances.map((i) => (i.id === args.id ? { ...i, ...patch } : i))
      return r(instances.find((i) => i.id === args.id))
    }
    case 'creator_request': {
      const body=args.body as Record<string,unknown>
      const owner=demoRole()==='owner'
      if(body.action==='list')return r({admin:owner,me:'demo',profile:{nick:'Demo',bio:demoBio,score:0,pro:false},compatibilityCheck:true,
        profiles:{},catalog:[...demoMine.filter(p=>p.state==='live'),{id:'sample',pack:'sample',digest:'sample',name:'Острова',owner:'sample',nick:'Studio',description:'Демо скачивания по частям',size:96*1048576,version:'1.0',time:now,count:3,rating:5}],
        mine:demoMine,review:owner?demoMine.filter(p=>['review','live','blocked'].includes(String(p.state))):[],base:199,rate:0})
      if(body.action==='compatibility'||body.action==='runner'&&owner){
        if(body.action==='runner'&&body.command!=='status')demoPaused=body.command==='pause'
        return r({ready:true,paused:demoPaused,full:false,profiles:['1.20.1','1.20.1-forge-47.4.28'],jobs:[],capacity:4,load:null,free:32*1024**3})
      }
      if(body.action==='media')return r({images:demoMedia.get(String(body.id))??[]})
      if(body.action==='installed')return r({ok:true})
      if(body.action==='submit'){
        const id=crypto.randomUUID()
        const images=Array.isArray(body.images)?body.images:[]
        demoMedia.set(id,images)
        demoMine.unshift({...body,images:images.length,id,pack:demoMine.find(p=>p.id===body.previous)?.pack??id,digest:id,owner:'demo',nick:'Demo',rating:0,count:0,time:Date.now(),state:'review',price:body.previous?0:199,report:'Демо · 32 части приняты',size:96*1048576})
        return r({state:'review'})
      }
      const item=demoMine.find(p=>p.id===body.id)
      if(item){
        if(body.action==='review'&&owner&&item.state==='review'&&String(body.reason??'').trim()){
          if(body.approve&&!body.free&&!item.previous&&body.price!==199)throw Error('Цена публикации фиксирована')
          item.reason=body.reason
          item.price=body.free?0:body.price
          item.state=!body.approve?'rejected':item.previous||body.free?'live':'quote'
          if(item.state==='live'){
            const old=demoMine.find(p=>p.id===item.previous)
            if(old)old.state='previous'
          }
        }else if(body.action==='pay'&&item.state==='quote'&&body.confirm===item.price){
          if(body.demoId)(await import('./demoWallet')).demoSpend(String(body.demoId),Number(item.price),'Публикация')
          item.state='live'
        }
        else if(body.action==='cancelPayment'&&(item.state==='quote'||item.state==='pending'))item.state='withdrawn'
        else if(body.action==='withdraw'&&item.state==='live')item.state='withdrawn'
        else if(body.action==='block'&&owner&&item.state==='live')item.state='blocked'
        else throw Error('Действие недоступно в демо')
        return r({state:item.state})
      }
      if(body.action==='profile'){demoBio=String(body.bio);return r({})}
      throw Error('Эта функция доступна в лаунчере')
    }
    case 'pack_pause': {
      const transfer=transfers.get(String(args.job))
      if(!transfer)throw Error('Передача завершена')
      transfer.paused=Boolean(args.paused)
      return r({})
    }
    case 'creator_pack': {
      const job='creator-'+args.id,key='hyt.demo.'+job
      const metaKey=key+'.review'
      if(args.action==='prepare'){
        const files=[
          {path:'config/example.toml',bytes:4096,source:'Архив',warning:true},
          {path:'resourcepacks/islands.zip',bytes:96*1048576,source:'Архив'},
          {path:'mods/example.jar',bytes:10485760,source:'Modrinth'},
        ].filter(f=>!(args.excluded as string[]|undefined)?.includes(f.path))
        const local=files.filter(f=>f.source==='Архив').reduce((n,f)=>n+f.bytes,0)
        const review={dependencies:{minecraft:'1.20.1',forge:'47.4.28'},local,external:files.reduce((n,f)=>n+f.bytes,0)-local,size:local+512,files}
        localStorage.setItem(metaKey,JSON.stringify({name:'Острова',version:'1.0',review,digest:'demo',excluded:args.excluded}))
        localStorage.setItem(key,'0')
        return r({cached:true,review,digest:'demo'})
      }
      if(args.action==='cached')return r({cached:localStorage.getItem(key)!==null,metadata:JSON.parse(localStorage.getItem(metaKey)??'null')})
      if(args.action==='finish'){localStorage.removeItem(key);localStorage.removeItem(metaKey);return r({})}
      if(transfers.has(job))throw Error('Передача уже идёт')
      const transfer={paused:false},install=args.action==='install'
      transfers.set(job,transfer)
      try{
        const total=JSON.parse(localStorage.getItem(metaKey)??'null')?.review.size??96*1048576
        let done=args.action==='upload'?0:Number(localStorage.getItem(key)??0)
        localStorage.setItem(key,String(done))
        while(done<total){
          emit('creator-progress',{job,done,total,stage:install?'Скачивание':'Отправка'})
          await sleep(550)
          done=Math.min(total,done+3*1048576)
          localStorage.setItem(key,String(done))
          if(transfer.paused)return r({paused:true})
        }
        emit('creator-progress',{job,done,total,stage:'Проверка архива'})
        await sleep(700)
        if(install)localStorage.removeItem(key)
        return r({digest:'demo',size:total,name:'Острова (демо)'})
      }finally{transfers.delete(job)}
    }
    case 'studio_list':
      return r(studio)
    case 'studio_files':
    case 'studio_read_file':
    case 'studio_write_file':
    case 'studio_remove_file':
    case 'studio_versions':
    case 'studio_version_save':
    case 'studio_version_restore': {
      const id=String(args.instanceId)
      const path=String(args.path)
      const files=demoFiles.get(id)??new Map([['config/studio.json','{\n  "demo": true\n}']])
      demoFiles.set(id,files)
      if(cmd==='studio_files') return r([...files].map(([path,text])=>({path,size:text.length,editable:true})))
      if(cmd==='studio_read_file') return r(files.get(path))
      if(cmd==='studio_write_file'){
        if((files.get(path)??null)!==args.expected) throw Error('Файл уже существует или изменён')
        files.set(path,String(args.text))
        return r(undefined)
      }
      if(cmd==='studio_remove_file') return r(files.delete(path))
      const versions=demoHistory.get(id)??[]
      if(cmd==='studio_versions') return r(versions.map(v=>({...v,...v.project,mods:v.items.length,own:v.items.filter(i=>!i.projectId).length})))
      const project=studio.find(p=>p.instanceId===id)!
      const target=versions.find(v=>v.id===args.versionId)
      if(!target) Object.assign(project,{version:args.version,changelog:args.changelog})
      const saved=structuredClone({id:crypto.randomUUID(),createdAt:new Date().toISOString(),project,files,items:local,auto:!!target})
      demoHistory.set(id,[saved,...versions].slice(0,3))
      if(target){
        Object.assign(project,target.project)
        demoFiles.set(id,new Map(target.files))
        local.splice(0,local.length,...structuredClone(target.items))
      }
      return r(undefined)
    }
    case 'studio_save': {
      const at = new Date().toISOString()
      const old = studio.find((p) => p.instanceId === args.instanceId)
      const project: StudioProject = {
        ...(old ?? { instanceId: String(args.instanceId), version: '1.0.0', description: '', changelog: '', createdAt: at }),
        ...(args.patch as Partial<StudioProject>),
        updatedAt: at,
      }
      studio = [project, ...studio.filter((p) => p !== old)]
      return r(project)
    }
    case 'studio_remove':
      studio = studio.filter((p) => p.instanceId !== args.instanceId)
      return r(undefined)
    case 'studio_plan': {
      await sleep(700)
      const loader = { fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' }[String(args.loader)]
      const keys = args.projectIds as string[]
      const mods = keys.filter((k) => k !== 'jei').map((k) => demoMod(k, null))
      const needApi = mods.filter((m) => demoNeedsApi.includes(m.projectId)).map((m) => m.title)
      if (args.loader === 'fabric' && needApi.length && !keys.includes('fabric-api')) mods.push(demoMod('fabric-api', needApi))
      const rejected = keys.includes('jei') ? [{ key: 'jei', title: 'JEI', reason: `Нет версии для ${loader} ${args.gameVersion}` }] : []
      return r({ mods, rejected })
    }
    case 'studio_add_preset': {
      await sleep(600)
      const inst = instances.find((i) => i.id === args.instanceId)
      if (!inst?.loader) throw new Error('Для квестов FTB нужен загрузчик Forge, NeoForge или Fabric. Смените загрузчик в настройках сборки')
      if (demoFtbQuests.has(inst.id)) return r({ added: [], already: true })
      demoFtbQuests.add(inst.id)
      return r({ added: ['FTB Quests', 'FTB Library', 'FTB Teams', 'Architectury API'], already: false })
    }
    case 'studio_install': {
      const ids = args.versionIds as string[]
      const failed: { versionId: string; reason: string }[] = []
      for (const [i, id] of ids.entries()) {
        await sleep(200)
        if (id === 'xaeros-world-map-demo' && demoDownloadFails) {
          demoDownloadFails = false
          failed.push({ versionId: id, reason: 'Не скачался: нет связи с Modrinth' })
        }
        emit('modpack-progress', { label: demoMod(id.replace(/-demo$/, ''), null).title, done: i + 1, total: ids.length, job: args.job })
      }
      return r({ installed: ids.filter((id) => !failed.some((f) => f.versionId === id)), failed })
    }
    case 'instance_remove': {
      const inst = instances.find((i) => i.id === args.id)
      if (inst) demoTrash = [{ key: `${inst.id}-1`, at: Date.now(), inst }, ...demoTrash]
      instances = instances.filter((i) => i.id !== args.id)
      return r(`${args.id}-1`)
    }
    case 'trash_list':
      return r(demoTrash.map(({ key, at, inst }) => ({ key, at, name: inst.name, gameVersion: inst.gameVersion, loader: inst.loader, expires: at + 7 * 86_400_000, size: 1_240_000_000 })))
    case 'trash_restore':
    case 'trash_remove': {
      const item = demoTrash.find((t) => t.key === args.key)
      demoTrash = demoTrash.filter((t) => t !== item)
      if (item && cmd === 'trash_restore') instances = [...instances, item.inst]
      return r(item?.inst)
    }
    case 'launch_bytes': return r(null)
    case 'launch_cancel': cancelledLaunches.add(String(args.id));return r(true)
    case 'instance_launch':
      await fakeLaunch(String(args.id))
      return r(4242)
    case 'instance_stop':
      instances = instances.map((i) => (i.id === args.id ? { ...i, running: false } : i))
      emit('game-exit', { instanceId: args.id, exitCode: 0, crashed: false, killed: true, playedSecs: 60 })
      return r(true)
    case 'game_logs':
      return r([])
    case 'account_list':
      return r(accounts.map((a) => ({ ...a })))
    case 'hytpotchi_register':
    case 'hytpotchi_login':
    case 'hytpotchi_recover': {
      const nick = String(args.nick)
      if (cmd === 'hytpotchi_register' && ['Notch', 'Steve'].includes(nick)) throw new Error('Этот ник уже занят')
      if (cmd === 'hytpotchi_login' && String(args.password).length < 8) throw new Error('Неверный ник или пароль')
      const acc: Account = { id: `acc-${Date.now()}`, username: nick, uuid: '00000000000030008000000000000000', kind: 'hytpotchi', active: true, skinUrl: null }
      const old = accounts.find((a) => a.id === args.replace)
      if (old) acc.offlineSkin = old.offlineSkin
      accounts = [...accounts.filter((a) => a.id !== args.replace).map((a) => ({ ...a, active: false })), acc]
      mockFriends.account = nick
      if (cmd === 'hytpotchi_login') return r(acc)
      return r({ account: acc, recovery: 'K7QP-2WXM-9FHT-4NCD' })
    }
    case 'hytpotchi_change_password':
      return r(undefined)
    case 'hytpotchi_microsoft_connect':
    case 'hytpotchi_microsoft_link':
    case 'hytpotchi_microsoft_unlink': {
      const acc = accounts.find((a) => a.id === args.accountId)
      if (!acc) throw new Error('Аккаунт не найден')
      if (cmd === 'hytpotchi_microsoft_connect' && acc.username === 'Notch') {
        throw new Error(
          'Ник Notch уже занят аккаунтом Hytpotchi. Если он ваш — привяжите лицензию к нему во вкладке «Аккаунты». Если нет — напишите админу.',
        )
      }
      if (cmd === 'hytpotchi_microsoft_link' && String(args.password).length < 8) throw new Error('Неверный ник или пароль')
      acc.hytpotchi =
        cmd === 'hytpotchi_microsoft_unlink' ? null : cmd === 'hytpotchi_microsoft_link' ? String(args.nick) : acc.username
      return r({ ...acc })
    }
    case 'friends_join':
      return r('127.0.0.1:52811')
    case 'friends_sync_pack': {
      const total = 12
      for (let i = 0; i <= total; i++) {
        emit('modpack-progress', { label: 'Скачиваем моды друга', done: i, total, job: args.job })
        await sleep(120)
      }
      let inst = instances.find((x) => x.name === 'Сборка Liza')
      if (!inst) {
        inst = { ...instances[0], id: `inst-friend-${Date.now()}`, name: 'Сборка Liza', gameVersion: '1.21.4', loader: 'fabric', running: false }
        instances = [...instances, inst]
      }
      return r(inst)
    }
    case 'account_set_active':
      accounts = accounts.map((a) => ({ ...a, active: a.id === args.accountId }))
      return r(undefined)
    case 'account_remove':
      accounts = accounts.filter((a) => a.id !== args.accountId)
      if (accounts.length && !accounts.some((a) => a.active)) accounts[0] = { ...accounts[0], active: true }
      return r(undefined)
    case 'microsoft_auth_start':
      return r({ deviceCode: 'demo', userCode: 'HYT-P0TC', verificationUri: 'https://www.microsoft.com/link', expiresIn: 900, interval: 5 })
    case 'microsoft_auth_poll':
      return r(null)
    case 'modrinth_search': {
      const q = String(args.query ?? '').toLowerCase()
      // Как в Modrinth: ищем по названию, адресу и тегам; подходит любое слово фразы
      const words = q.split(/\s+/).filter((w) => w.length > 2)
      const filtered = hits.filter((h) => !q || h.title.toLowerCase().includes(q) ||
        words.some((w) => h.slug.includes(w) || h.categories.includes(w)))
      return r({ hits: filtered, offset: 0, limit: 20, total_hits: filtered.length })
    }
    case 'modrinth_install':
      await sleep(900)
      if (args.world === '') throw new Error('Выберите мир для датапака')
      return r({ installed: [hits.find((h) => h.project_id === args.projectId)?.title ?? 'Мод'] })
    case 'modrinth_categories':
      return r(['adventure', 'magic', 'optimization', 'technology', 'utility', 'worldgen', 'quests'].map((name) => ({ name, project_type: args.projectType, header: 'categories' })))
    case 'cf_categories':
      return r([{ id: 406, name: 'World Gen' }, { id: 412, name: 'Technology' }, { id: 419, name: 'Magic' }, { id: 423, name: 'Map and Information' }])
    case 'cf_search': {
      await sleep(300)
      const q = String(args.query ?? '').toLowerCase()
      const cf: SearchHit[] = [
        ['238222', 'jei', 'Just Enough Items (JEI)', 'Рецепты всех предметов', 'mezz', 380_000_000, true],
        ['32274', 'journeymap', 'JourneyMap', 'Карта мира в реальном времени', 'techbrew', 170_000_000, true],
        ['223794', 'appliedenergistics2', 'Applied Energistics 2', 'Цифровое хранение предметов', 'AlgorithmX2', 140_000_000, true],
        ['60089', 'mouse-tweaks', 'Mouse Tweaks', 'Удобнее раскладывать предметы мышью', 'YaLTeR', 120_000_000, true],
        ['226447', 'optifine-like', 'Закрытый мод', 'Автор разрешил скачивание только с сайта', 'someone', 9_000_000, false],
      ].map(([id, slug, title, description, author, downloads, distribution]) => ({
        project_id: `cf:${id}`, slug: String(slug), title: String(title), description: String(description), author: String(author),
        downloads: Number(downloads), follows: 0, icon_url: null, project_type: String(args.projectType), categories: ['forge'],
        date_modified: '2026-12-01', source: 'curseforge' as const, distribution: Boolean(distribution),
      })) as SearchHit[]
      const filtered = cf.filter((h) => !q || h.title.toLowerCase().includes(q))
      return r({ hits: filtered, offset: 0, limit: 20, total_hits: filtered.length })
    }
    case 'cf_install':
      await sleep(900)
      if (args.world === '') throw new Error('Выберите мир для датапака')
      return r({ installed: ['Мод с CurseForge'] })
    case 'cf_modpack_install': {
      const instance = await mockCall<Instance>('mrpack_import', args)
      return r({ instance, missing: ['Закрытый мод'] })
    }
    case 'speedup_plan': {
      await sleep(700)
      const inst = instances.find((i) => i.id === args.instanceId)
      if (!inst?.loader) {
        return r({ unsupported: 'Ускоряющие моды ставятся только в сборку с загрузчиком (Fabric, Quilt, Forge или NeoForge). Здесь можно подобрать только память и графику.', mods: [], modCount: 0, memory: { currentMb: inst?.memoryMb ?? 2048, suggestedMb: 2048, totalMb: 16384 }, canUndo: demoSpeedup.has(String(args.instanceId)), settings: demoSpeedupSettings(demoSpeedup.has(String(args.instanceId))), noOptions: false })
      }
      const applied = demoSpeedup.has(String(args.instanceId))
      const mods = [
        { projectId: 'AANobbMI', slug: 'sodium', title: 'Sodium', about: 'Новый движок отрисовки — обычно FPS вырастает в 2–3 раза', status: 'have' },
        { projectId: 'gvQqBUqZ', slug: 'lithium', title: 'Lithium', about: 'Ускоряет мир: мобов, механизмы, физику — меньше лагов', status: applied ? 'have' : 'add' },
        { projectId: 'uXXizFIs', slug: 'ferrite-core', title: 'FerriteCore', about: 'Игра занимает меньше памяти — реже подвисает', status: applied ? 'have' : 'add' },
        { projectId: 'nmDcB62a', slug: 'modernfix', title: 'ModernFix', about: 'Быстрее запуск и меньше памяти, особенно в больших сборках', status: applied ? 'have' : 'add' },
        { projectId: 'NNAgCjsB', slug: 'entityculling', title: 'Entity Culling', about: 'Не рисует мобов и сундуки за стенами — больше FPS', status: applied ? 'have' : 'add' },
        { projectId: '5ZwdcRci', slug: 'immediatelyfast', title: 'ImmediatelyFast', about: 'Быстрее рисует интерфейс, текст и карты', status: 'none', note: `Нет версии для Minecraft ${inst.gameVersion}` },
      ].map((m) => ({ iconUrl: null, note: null, modes: ['lithium', 'ferrite-core', 'modernfix'].includes(m.slug) ? ['super', 'medium', 'pretty'] : ['super', 'medium'], ...m }))
      return r({ unsupported: null, mods, modCount: local.length + (applied ? 0 : 4), memory: { currentMb: inst.memoryMb, suggestedMb: applied || inst.memoryMb >= 3072 ? inst.memoryMb : 3072, totalMb: 16384 }, canUndo: applied, settings: demoSpeedupSettings(applied), noOptions: false })
    }
    case 'speedup_apply': {
      await sleep(1500)
      demoSpeedup.add(String(args.instanceId))
      const memoryMb = (args.memoryMb as number | null) ?? instances.find((i) => i.id === args.instanceId)?.memoryMb ?? 2048
      instances = instances.map((i) => (i.id === args.instanceId ? { ...i, memoryMb } : i))
      const names: Record<string, string> = { gvQqBUqZ: 'Lithium', uXXizFIs: 'FerriteCore', nmDcB62a: 'ModernFix', NNAgCjsB: 'Entity Culling' }
      return r({ installed: (args.projectIds as string[]).map((id) => names[id] ?? id), failed: [], memoryMb, settingsChanged: args.graphics ? demoSpeedupSettings(false)[args.mode as 'super' | 'medium' | 'pretty'].length : 0 })
    }
    case 'speedup_undo':
      await sleep(600)
      demoSpeedup.delete(String(args.instanceId))
      return r(4)
    case 'repair_check':
      await sleep(1200)
      return r({ problems: demoRepairs.get(String(args.instanceId)) ?? demoProblems, checked: demoChecked, crash:demoCrash })
    case 'mod_updates':
      return r({checked:2,skipped:[],updates:[{project:'demo',version:'demo-new',current:'1.0',next:'1.1',title:'Пример обновления'}]})
    case 'mod_updates_apply':
      return r(['Sodium Extra · sodium-extra-fabric-0.6.5.jar · нужен fabricloader >=0.17, найден 0.16.9 (fabric)'])
    case 'repair_checkpoint':
      return r(demoUndo.has(String(args.instanceId)) ? [true,true] : null)
    case 'repair_undo': {
      const key=String(args.instanceId)
      const prev=demoUndo.get(key)
      if(prev){
        demoUndo.set(key,demoRepairs.get(key)??demoProblems)
        demoRepairs.set(key,prev)
      }
      return r(null)
    }
    case 'repair_apply': {
      await sleep(1800)
      const key=String(args.instanceId)
      const current=demoRepairs.get(key)??demoProblems
      const ids = args.ids as string[]
      const done = current.filter((p) => ids.includes(p.id)).map((p) => p.title)
      const left = current.filter((p) => !ids.includes(p.id))
      if(ids.some(id=>!['files','java'].includes(id))) demoUndo.set(key,current.filter(p=>!['files','java'].includes(p.id)||!ids.includes(p.id)))
      demoRepairs.set(key,left)
      return r({ done, failed: [], backupDir: ids.some((id) => !['files', 'java'].includes(id)) ? 'C:\\Users\\Игрок\\AppData\\Roaming\\Hytpotchi\\instances\\demo\\repair-backup\\2026-12-05_18-30-00' : null, after: { problems: left, checked: demoChecked } })
    }
    case 'local_mods_scan':
      return r(local)
    case 'recent_world':
      return r('Новый мир')
    case 'world_archives':
      return r(['auto_0123456789_abcdef0123_Новый_мир_2026-12-22_18-30-00.zip', 'Новый_мир_2026-12-20_12-00-00_1a2b3c4d.zip'])
    case 'world_copies_get':
      return r(demoWorldCopies)
    case 'world_copies_set':
      return r((demoWorldCopies = Number(args.count)))
    case 'world_copies_clear':
      return r(180_000_000)
    case 'disk_usage':
      await sleep(500)
      return r({
        free: 41_000_000_000, shared: 2_900_000_000, cache: demoCache,
        instances: [
          { id: 'demo', name: 'Выживание с друзьями', total: 1_840_000_000, mods: 620_000_000, worlds: 840_000_000, copies: 310_000_000 },
          { id: 'demo2', name: 'Техника', total: 960_000_000, mods: 740_000_000, worlds: 60_000_000, copies: 0 },
        ],
      })
    case 'cache_clear': {
      const freed = demoCache
      demoCache = 0
      return r(freed)
    }
    case 'pc_check':
      await sleep(400)
      return r({
        os: 'Windows 11 Home', cpu: 'AMD Ryzen 5 5600', cores: 12, memoryMb: 16_300, recommendedMemoryMb: 8192,
        gpus: [{ name: 'NVIDIA GeForce GTX 1660', driver: '31.0.15.1234', driverDate: '2023-02-01' }],
        java: [17, 21], free: 41_000_000_000, level: 'strong',
        summary: 'Подойдут большие сборки на 200 и больше модов, можно пробовать шейдеры.',
        advice: ['Драйвер «NVIDIA GeForce GTX 1660» выпущен 01.02.2023. Обновите его: старый драйвер — частая причина вылетов.'],
      })
    case 'world_list':
      return r([
        { folder: 'Новый мир', size: 48_000_000, lastPlayed: new Date(now - 36e5 * 3).toISOString(), icon: null },
        { folder: 'Креатив — замок', size: 12_500_000, lastPlayed: new Date(now - 864e5 * 6).toISOString(), icon: null },
      ])
    case 'gallery_list':
    case 'screenshot_list':
      return r([])
    case 'mc_news':
      return r(
        [
          ['Minecraft Java Edition 26.3', '26.3', 'release'],
          ['Снапшот 26w45a', '26w45a', 'snapshot'],
          ['Minecraft Java Edition 26.2', '26.2', 'release'],
          ['Пре-релиз 26.2-pre1', '26.2-pre1', 'snapshot'],
        ].map(([title, version, kind], n) => ({
          title,
          version,
          kind,
          image: '',
          date: new Date(now - n * 864e5 * 9).toISOString(),
          summary: 'Новые блоки, улучшения производительности и исправления ошибок.',
          url: 'https://www.minecraft.net',
        })),
      )
    case 'modpack_versions': {
      await sleep(300)
      const v = (id: string, number: string, games: string[], loaders: string[], type: string, date: string) => ({
        id, name: number, number, gameVersions: games, loaders, versionType: type, date,
      })
      return r([
        v('pv6', '3.2.0', ['1.21.1'], ['neoforge'], 'release', '2026-11-28T10:00:00Z'),
        v('pv5', '3.2.0-beta.2', ['1.21.1'], ['neoforge'], 'beta', '2026-11-20T10:00:00Z'),
        v('pv4', '3.1.4', ['1.21.1'], ['neoforge'], 'release', '2026-10-02T10:00:00Z'),
        v('pv3', '2.9.1', ['1.20.1'], ['forge', 'fabric'], 'release', '2026-09-15T10:00:00Z'),
        v('pv2', '2.9.0', ['1.20.1'], ['forge'], 'release', '2026-08-01T10:00:00Z'),
        v('pv1', '1.4.2', ['1.19.2'], ['forge'], 'release', '2025-12-10T10:00:00Z'),
      ])
    }
    case 'modpack_install':
      return mockCall<T>('mrpack_import', args)
    case 'drop_import': {
      const name = droppedNames[args.index as number]
      if (!name) throw new Error('Файл уже недоступен — перетащите его ещё раз')
      await sleep(400)
      if (name.endsWith('.jar')) {
        const inst = instances.find((i) => i.id === args.instanceId)
        if (!inst) throw new Error('Сначала выберите сборку, в которую ставить мод')
        if (!inst.loader) throw new Error(`«${inst.name}» — ванильная сборка, моды в неё не ставятся`)
        return r({ kind: 'mod', name, instance: inst.name })
      }
      if (name.endsWith('.mrpack')) return r({ kind: 'modpack', instance: await mockCall('mrpack_import', args) })
      if (name.endsWith('.png')) return r({ kind: 'skin', id: 'drop', name: name.replace(/\.png$/i, '') })
      throw new Error('Такие файлы лаунчер не принимает — только .jar, .mrpack и .png')
    }
    case 'mrpack_import': {
      for (const [label, total] of [['Скачиваем модпак', 1], ['Скачиваем моды', 40], ['Распаковываем настройки', 1]] as const) {
        for (let i = 1; i <= Math.min(total, 10); i++) {
          await sleep(120)
          emit('modpack-progress', { label, done: Math.round((total * i) / Math.min(total, 10)), total })
        }
      }
      return mockCall<T>('instance_create', { name: 'Модпак', gameVersion: '1.20.1', loader: 'forge', memoryMb: 6144, accent: '#ff7a59' })
    }
    case 'content_check_updates':
      await sleep(600)
      return r([
        { projectId: 'sodium', title: 'Sodium', current: '0.9.3-beta.5+mc26.3', latest: '0.9.2+mc26.3', versionId: 'v3', versionType: 'release' },
        { projectId: 'fabric-api', title: 'Fabric API', current: '0.110.0', latest: '0.112.1', versionId: 'fa2', versionType: 'release' },
      ])
    case 'saved_servers':
      return r([
        { name: 'Сервер с друзьями', address: 'play.example.org', icon: null },
        { name: 'Локальный', address: 'localhost:25565', icon: null },
      ])
    case 'server_ping': {
      await sleep(300)
      const online = String(args.address).startsWith('play')
      return r(
        online
          ? { online, players: 12, maxPlayers: 100, version: '26.3', motd: 'Добро пожаловать!', pingMs: 38, favicon: null }
          : { online: false, players: null, maxPlayers: null, version: null, motd: null, pingMs: null, favicon: null },
      )
    }
    case 'saved_server_add':
    case 'saved_server_remove':
    case 'discord_set_enabled':
      return r(undefined)
    case 'discord_status':
      return r({ available: false })
    case 'import_instance':
      return mockCall<T>('mrpack_import', args)
    case 'export_instance':
      await sleep(800)
      return r('C:\\Users\\you\\Desktop\\pack.mrpack')
    case 'instance_set_cover':
    case 'instance_clear_cover':
      return r(instances.find((i) => i.id === args.id) ?? null)
    // «Рекомендуем» (ROADMAP 12)
    case 'picks_list':
      return { picks: demoPicks } as T
    case 'modpack_infos': {
      await sleep(200)
      const ids = args.ids as string[]
      return r(ids.flatMap((id) => {
        const known = demoPackInfos.find((p) => p.projectId === id || p.slug === id)
        return known ? [{ projectId: known.projectId, title: known.title, description: known.description, icon: known.icon }] : []
      }))
    }
    // Партнёрские серверы (ROADMAP 16)
    case 'partner_servers':
      return { servers: demoServers.filter((x) => !x.hidden && !x.status.autoHidden).map(demoServerCard), bot: 'hytpotchi_bot' } as T
    case 'partner_server_image':
      return { type: 'image/svg+xml', data: demoPicture(`a1b2c3d4e5f6a7${String(args.id).slice(-2)}`).split(',')[1] } as T
    case 'partner_server_play':
      return null as T
    case 'themes_list':
      return { themes: demoThemes.filter((t) => t.status === 'published').map((t) => ({ id: t.id, name: t.name, author: t.authorName, colors: t.colors, dim: t.dim, blur: t.blur, bg: t.bg, price: t.price })) } as T
    case 'theme_bg_install':
      return { id: String(args.id).replace('_', ''), name: String(args.name), kind: 'image', path: demoPicture(String(args.id)), file: 'theme.svg' } as T
    case 'event_image':
      return { type: 'image/svg+xml', data: demoPicture(`e1b2c3d4e5f6a7${String(args.id).slice(-2)}`).split(',')[1] } as T
    case 'events_list':
      return { events: demoEvents.filter((e) => e.status === 'published' && e.end > Date.now()).sort((a, b) => a.start - b.start).map((e) => ({ ...e, author: e.authorName, going: e.going.length })) } as T
    case 'cosmetics_catalog': {
      // Демо-акция: −20% на пару предметов
      const saleItems = ['crown', 'santa_hat', 'halo']
      const items = cosmeticsDemo.items.filter((c) => !demoRemoved.includes(c.id)).map((c) =>
        c.id === 'santa_hat'
          ? { ...c, price: Math.round(c.price * 0.8), basePrice: c.price, saleUntil: Date.now() + 2.5 * 86_400_000 }
          : demoRetired.includes(c.id)
          ? { ...c, retired: true }
          : saleItems.includes(c.id) && c.price > 0
            ? { ...c, price: Math.round(c.price * 0.8), basePrice: c.price }
            : c,
      )
      const sale = { id: 'newyear', name: 'Новый год', discount: 20, items: saleItems, until: Date.now() + 5 * 86_400_000, bundle: 'bundle_newyear' }
      const monthItem = demoPlusConfig.monthItem
      return r({ ...cosmeticsDemo, items: items.map((c) => (c.id === monthItem ? { ...c, plusOnly: true } : c)), shop: true, sales: [sale], sets: demoSets.map((s) => ({ ...s, bundle: `bundle_${s.id}` })), sale, plusPrice: 499, plusDiscount: 20 })
    }
    case 'holiday_get':
      return r({ holiday: demoHoliday() })
    case 'achievements_sync': {
      // Демо: серверные — аккаунт, друг, покупка, подарок, оценка; остальное присылает лаунчер
      const ids = new Set(['welcome', 'first_friend', 'first_purchase', 'gifted', ...(demoRate.vote ? ['critic'] : []), ...((args.ids as string[]) ?? [])])
      const list = ALL_ACHIEVEMENTS.filter((a) => ids.has(a.id)).map((a) => ({ ...a, at: Date.now() - 86_400_000 }))
      return r({ achievements: list, total: ALL_ACHIEVEMENTS.length })
    }
    case 'avatar_cache': return r(0)
    case 'referral_call': {
      await sleep(250)
      const body = (args.body ?? {}) as Record<string, unknown>
      if(args.action==='orders/accept'&&body.coins){
        const o=demoOrders.find(v=>v.id===body.id)
        if(!o||o.price!==body.price||o.price<=o.paid)throw Error('Проверьте цену')
        ;(await import('./demoWallet')).demoSpend(String(args.accountId),o.price-o.paid,'Заказ модели')
      }
      if (String(args.action).startsWith('orders/')) return demoOrder(String(args.action), body) as T
      // Hytpotchi Plus (ROADMAP 26)
      if (String(args.action).startsWith('plus/')) {
        const a = String(args.action)
        if (a === 'plus/design') {
          const user = accounts.find(x=>x.id===args.accountId)
          const key='demo.profile.'+(user?.hytpotchi||user?.username||'').toLowerCase()
          if(body.design)localStorage.setItem(key,JSON.stringify({...body,design:{...body.design as object,staffDisplay:demoStaff()}}))
          const saved=JSON.parse(localStorage.getItem(key)||'null')
          if(saved?.design) saved.design={showcase:['halo','santa_hat','viking_helmet'],effect:'stars',title:'wanderer',...saved.design}
          return r(saved??{visibility:'all'})
        }
        if (a === 'plus/cape') demoPlus.capeMode = body.mode === 'own' ? 'own' : 'plus'
        if (a === 'plus/profile') demoPlus.profile = { bg: String(body.bg), caption: String(body.caption ?? '').slice(0, 60) }
        if (a === 'plus/vote' && demoPlus.vote) demoPlus.vote.my = String(body.item)
        if (a === 'plus/claim') {
          demoPlus.until = Date.now() + 3 * 86_400_000
          demoPlus.trial.pending = null
        }
        if (a === 'plus/trial') {
          if (String(body.to).toLowerCase() === 'steve') throw new Error('У Steve уже был Plus или пробник — пробник только для новых')
          demoPlus.trial.canGive = false
        }
        return r(demoPlusView())
      }
      // «Пожаловаться» на партнёрский сервер (ROADMAP 38)
      if (args.action === 'servers/report') {
        if (String(body.reason ?? '').trim().length < 3) throw new Error('Напишите, что не так, — хотя бы пару слов')
        return r({ ok: true })
      }
      // Опросы (ROADMAP 49)
      if (String(args.action).startsWith('polls/')) {
        const p = demoPolls.find((x) => !x.closed)
        if (!p) return r({ poll: null })
        if (args.action === 'polls/vote') {
          if (demoPollMine !== null) p.votes[demoPollMine]--
          demoPollMine = Number(body.option)
          p.votes[demoPollMine]++
        }
        return r({ poll: { id: p.id, question: p.question, options: p.options, end: p.end, mine: demoPollMine, votes: demoPollMine === null ? null : [...p.votes] } })
      }
      // «Пойду» на событие (ROADMAP 37)
      if (args.action === 'events/going') {
        const e = demoEvents.find((x) => x.id === body.id)
        if (!e) throw new Error('Событие не найдено')
        e.going = e.going.filter((g) => g !== 'hytpotchi')
        if (body.going) e.going.push('hytpotchi')
        return r({ going: e.going.length, me: !!body.going })
      }
      // Значки у ника (ROADMAP 39)
      if (args.action === 'badges/main') {
        if (body.id && body.id !== 'none' && !demoBadgesOf('hytpotchi').badges.some((b) => b.id === body.id)) throw new Error('Такого значка у вас нет')
        demoMainBadge = (body.id as string | null) ?? null
      }
      if (args.action === 'badges/me' || args.action === 'badges/main') return r({ ...demoBadgesOf('hytpotchi'), all: [DEMO_OWNER_BADGE, ...DEMO_BADGES], hidden: demoMainBadge === 'none' })
      if (args.action === 'badges/of') {
        const players: Record<string, unknown> = {}
        for (const n of (body.nicks as string[]) ?? []) players[n.toLowerCase()] = demoBadgesOf(n).main
        // Демо: у Liza, Alex и Steve — Plus (золотые ник и рамка)
        return r({ players, plus: ((body.nicks as string[]) ?? []).filter((n) => ['liza', 'alex', 'steve'].includes(n.toLowerCase())) })
      }
      // Код блогера (ROADMAP 31)
      if (args.action === 'promo/enter') {
        const code = String(body.code ?? '').toUpperCase().replace(/[\s-]/g, '')
        if (code !== 'STREAMER') throw new Error('Нет такого кода — проверьте, нет ли опечатки')
        demoPromoBy = 'Streamer'
      }
      if (args.action === 'promo/me' || args.action === 'promo/enter') {
        return r({ canEnter: !demoPromoBy, enterUntil: Date.now() + 20 * 86_400_000, blogger: demoPromoBy })
      }
      // Оценка обновления (ROADMAP 30)
      if (args.action === 'rate/vote') {
        if (body.vote !== 'up' && body.vote !== 'down') throw new Error('Выберите 👍 или 👎')
        demoRate = { vote: body.vote, text: String(body.text ?? '').trim() }
      }
      if (args.action === 'rate/me' || args.action === 'rate/vote') return r(demoRate)
      if (args.action === 'device') return r({ pending: !!demoRefInviter, rewarded: false, blocked: false })
      if (args.action === 'enter') {
        const code = String(body.code ?? '').toUpperCase().replace(/[\s-]/g, '')
        if (code === 'K7M2QX') throw new Error('Это ваш собственный код — отправьте его другу')
        if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error('Код — 6 букв и цифр')
        demoRefInviter = 'Alex'
      }
      return r(demoReferral())
    }
    case 'holiday_gift': {
      const h = demoHoliday()
      const granted = !!h?.gift && !demoGiftTaken
      demoGiftTaken = true
      return r({ gift: h?.gift ?? null, granted })
    }
    case 'announcement_get':
      return r({ announcement: { text: 'Демо: сегодня в 20:00 обновление сервера Hytpotchi', at: 1 } })
    case 'crash_send':
      return r('demo' + Date.now().toString(36))
    case 'support_call': {
      if (args.action === 'history') {
        const day = 86_400_000
        return r({
          tickets: [
            {
              id: 'u1:old2', status: 'resolved', at: Date.now() - 3 * day,
              messages: [
                { from: 'player', by: 'Hytpotchi', text: 'Не запускается сборка с модами, вылетает сразу', at: Date.now() - 3 * day - 3600_000, crashId: 'demo1' },
                { from: 'admin', by: 'Answerer', text: 'Удалите OptiFine — он конфликтует с Sodium. Или нажмите «Починить» на странице сборки.', at: Date.now() - 3 * day - 1800_000, crashId: null },
                { from: 'player', by: 'Hytpotchi', text: 'Помогло, спасибо!', at: Date.now() - 3 * day - 600_000, crashId: null },
              ],
            },
            {
              id: 'u1:old1', status: 'closed', at: Date.now() - 20 * day,
              messages: [{ from: 'player', by: 'Hytpotchi', text: 'Как поменять скин?', at: Date.now() - 21 * day, crashId: null }],
            },
          ],
        })
      }
      if (args.action === 'send') {
        demoSupport.push({ from: 'player', by: 'Hytpotchi', text: String((args.body as { text?: string }).text ?? ''), at: Date.now(), crashId: null })
      }
      // Демо окна игрока: localStorage 'hytpotchi-demo-support' = 'resolved' | 'blocked'
      const demoMode = localStorage.getItem('hytpotchi-demo-support')
      if (demoMode === 'resolved' && args.action !== 'send') {
        return r({ adminsOnline: 2, thread: { userId: 'u1', nick: 'Hytpotchi', messages: [], updated: Date.now(), unreadAdmin: 0, unreadPlayer: 0, closed: { status: 'resolved', at: Date.now(), by: 'Answerer' } }, blocked: null })
      }
      const blocked = demoMode === 'blocked' ? { until: Date.now() + 7 * 86_400_000, reason: 'Спам' } : null
      return r({ adminsOnline: 2, thread: demoSupport.length ? { userId: 'u1', nick: 'Hytpotchi', messages: demoSupport, updated: Date.now(), unreadAdmin: 0, unreadPlayer: 0 } : null, blocked })
    }
    case 'admin_call':
      return r(demoAdmin(String(args.action), (args.body ?? {}) as Record<string, unknown>))
    case 'cosmetics_mesh': {
      // Демо: файлы моделей берём прямо из server/skins/assets (их отдаёт dev-сервер Vite)
      const path = String(args.path)
      const base = `/server/skins/assets/${path.slice(0, path.lastIndexOf('/'))}`
      const mesh = await fetch(`/server/skins/assets/${path}`).then((x) => x.json())
      return r({ mesh, textures: (mesh.textures as string[]).map((t) => `${base}/${t}`) })
    }
    case 'cosmetics_get':
      return r(demoState())
    case 'cosmetics_set':
      demoCosmetics = ((args.items as string[]) ?? []).slice(0, 10)
      return r(demoState())
    case 'shop_buy': {
      const id = `demo-${Date.now().toString(16)}`
      const to = typeof args.to === 'string' && args.to ? args.to : undefined
      if (to && !/^[A-Za-z0-9_]{3,16}$/.test(to)) throw new Error('Ник получателя — от 3 до 16 латинских букв, цифр или _')
      if (to?.toLowerCase() === 'nobody') throw new Error(`Игрока ${to} нет в Hytpotchi — проверьте ник`)
      demoPayments.set(id, { item: String(args.item), checks: 0, to })
      return r({ paymentId: id, url: 'https://pay.lava.ru/' })
    }
    case 'shop_mine': {
      const payments = [...demoPayments.entries()].reverse().map(([id, p]) => ({
        id,
        item: p.item,
        items: [p.item],
        sum: 149,
        status: p.checks >= 2 ? 'succeeded' : 'pending',
        created: new Date().toISOString(),
        ...(p.to ? { to: p.to, gift: p.checks >= 2 ? 'to' : null } : {}),
      }))
      payments.push(
        { id: 'demo-gift-in', item: 'cat_ears', items: ['cat_ears'], sum: 99, status: 'succeeded', created: '2026-12-01T18:20:00Z', from: 'Alex' } as never,
        { id: 'demo-old', item: 'crown', items: ['crown'], sum: 199, status: 'canceled', created: '2026-11-28T10:05:00Z' } as never,
      )
      return r({ nick: 'Steve', payments })
    }
    case 'notices_list': {
      const items = [
        { id: 'n4', kind: 'gift', text: '⭐ Plus закончится через 3 дня — продлить можно во вкладке «Plus» в лаунчере', at: Date.now() - 60_000, action: { go: 'plus', label: 'Продлить' } },
        { id: 'n3', kind: 'friend_request', text: 'Alex хочет добавить вас в друзья', at: Date.now() - 5 * 60_000, from: 'Alex' },
        { id: 'n2', kind: 'support', text: 'Поддержка ответила: Обновите Java до 21 — в «Настройках» есть кнопка', at: Date.now() - 3 * 3600_000 },
        { id: 'n1', kind: 'announce', text: 'В пятницу в 18:00 — турнир на сервере Hytpotchi!', at: Date.now() - 26 * 3600_000 },
      ]
      return r({ items, unread: items.filter((n) => n.at > demoNoticesRead).length, readAt: demoNoticesRead })
    }
    case 'notices_read':
      demoNoticesRead = Number(args.at) || Date.now()
      return r({ unread: 0, readAt: demoNoticesRead })
    case 'desktop_notify':
      console.info('[демо] уведомление Windows:', args.title, '—', args.body)
      return r(undefined)
    case 'shop_gifts': {
      if (args.seen) {
        demoGiftSeen = true
        return r({ ok: true })
      }
      return r({ gifts: demoGiftSeen ? [] : [{ id: 'demo-gift-in', from: 'Alex', item: 'cat_ears', at: '2026-12-01T18:20:00Z' }] })
    }
    case 'cosmetics_admin': {
      // В демо вы — админ, «игроки» хранятся в памяти
      const nick = args.nick as string | null
      if (!nick) return r({ admin: true })
      const key = nick.toLowerCase()
      const list = new Set(demoAdminOwned.get(key) ?? [])
      for (const id of (args.grant as string[]) ?? []) list.add(id)
      for (const id of (args.revoke as string[]) ?? []) list.delete(id)
      demoAdminOwned.set(key, [...list])
      return r({ nick, owned: [...list] })
    }
    case 'shop_payment': {
      const p = demoPayments.get(String(args.paymentId))
      if (!p) throw new Error('Платёж не найден')
      p.checks++
      if (p.checks >= 2 && p.item === 'plus_30d' && !p.to && !p.done) {
        p.done = true
        demoPlus.until = Math.max(demoPlus.until, Date.now()) + 30 * 86_400_000
        demoPlus.paidUntil = demoPlus.until
        if (!demoOwned.includes(demoPlusConfig.monthItem)) demoOwned = [...demoOwned, demoPlusConfig.monthItem]
      } else if (p.checks >= 2 && !p.to && p.item !== 'plus_30d' && !demoOwned.includes(p.item)) demoOwned = [...demoOwned, p.item]
      return r({ status: p.checks >= 2 ? 'succeeded' : 'pending', item: p.item, owned: demoOwned, to: p.to ?? null, gift: p.to && p.checks >= 2 ? 'to' : null })
    }
    case 'hytpotchi_cape_upload':
    case 'hytpotchi_cape_remove':
    case 'skin_profile':
    case 'skin_reset': {
      const acc = accounts.find((a) => a.id === args.accountId)
      if (cmd === 'skin_reset' && acc) acc.offlineSkin = null
      return r({ username: acc?.username ?? 'Игрок', uuid: acc?.uuid ?? '', skin: acc?.offlineSkin ?? null, variant: 'classic', capes: [] })
    }
    case 'features_status':
      return r({ version: APP_VERSION, microsoft: false, skinServer: sharedServer !== null, discord: false, updater: true })
    case 'update_check':
      return r({ supported: false, currentVersion: APP_VERSION, version: null, notes: null })
    case 'shared_skins_get':
      return r({ enabled: sharedEnabled, customServer: sharedServer, server: sharedServer })
    case 'shared_skins_set': {
      await sleep(500)
      const url = args.server ? String(args.server).replace(/\/+$/, '') : null
      if (url && !url.startsWith('https://')) throw new Error('Адрес сервера скинов должен начинаться с https://')
      sharedServer = url
      sharedEnabled = Boolean(args.enabled)
      return mockCall<T>('shared_skins_get')
    }
    case 'skin_publish':
      await sleep(400)
      return r(
        sharedServer
          ? { state: 'published', message: 'Скин опубликован — его видят другие игроки Hytpotchi' }
          : { state: 'not_configured', message: 'Скин надет только у вас: сервер скинов не настроен (Настройки → Общие скины)' },
      )
    case 'skin_apply': {
      const lib = await mockCall<{ id: string; image: string }[]>('skin_library')
      const acc = accounts.find((a) => a.id === args.accountId)
      if (acc) {
        acc.offlineSkin = lib.find((s) => s.id === args.skinId)?.image ?? null
        acc.offlineSkinId = String(args.skinId)
        acc.offlineVariant = args.variant === 'slim' ? 'slim' : 'classic'
      }
      const profile = await mockCall<object>('skin_profile', { accountId: args.accountId })
      const shared = await mockCall<object>('skin_publish', {})
      return r({ ...profile, shared })
    }
    case 'skin_library': {
      // Простой тестовый скин 64×64, нарисованный на лету
      const c = document.createElement('canvas')
      c.width = 64
      c.height = 64
      const g = c.getContext('2d')!
      const fill = (x: number, y: number, w: number, h: number, col: string) => {
        g.fillStyle = col
        g.fillRect(x, y, w, h)
      }
      fill(8, 8, 8, 8, '#c99a72')
      fill(8, 8, 8, 2, '#4a2f1a')
      fill(9, 12, 2, 1, '#2b2b8f')
      fill(13, 12, 2, 1, '#2b2b8f')
      fill(24, 8, 8, 8, '#4a2f1a')
      fill(20, 20, 8, 12, '#2fb4a8')
      fill(32, 20, 8, 12, '#279a90')
      fill(44, 20, 4, 12, '#c99a72')
      fill(52, 20, 4, 12, '#b3865f')
      fill(36, 52, 4, 12, '#c99a72')
      fill(44, 52, 4, 12, '#b3865f')
      fill(4, 20, 4, 12, '#3b3fa8')
      fill(12, 20, 4, 12, '#33378f')
      fill(20, 52, 4, 12, '#3b3fa8')
      fill(28, 52, 4, 12, '#33378f')
      return r([{ id: 'demo', name: 'Стив', variant: 'classic', image: c.toDataURL() }])
    }
    case 'modrinth_versions':
      return r(
        [
          ['v4', '0.9.3-beta.5+mc26.3', 'beta', true, false],
          ['v3', '0.9.2+mc26.3', 'release', false, true],
          ['v2', '0.9.1+mc26.3', 'release', false, false],
          ['v1', '0.9.0-alpha.2+mc26.3', 'alpha', false, false],
        ].map(([id, number, versionType, current, recommended], n) => ({
          id,
          name: `Sodium ${number}`,
          number,
          versionType,
          date: new Date(now - n * 864e5 * 6).toISOString(),
          current,
          recommended,
        })),
      )
    case 'modrinth_install_version':
      await sleep(700)
      return r({ installed: ['Sodium'] })
    case 'world_backup':
      await sleep(600)
      return r('backup.zip')
    case 'world_delete':
    case 'screenshot_delete':
    case 'instance_open_subfolder':
    case 'open_file':
    case 'mod_toggle':
    case 'mod_remove':
    case 'instance_open_folder':
    case 'open_data_folder':
      return r(undefined)
    case 'profile_shot_source':
      return r(DEMO_PNG)
    case 'profile_shot_upload': {
      if (demoShots.length >= 12) throw new Error('В профиле уже 12 скриншотов — уберите какой-нибудь')
      demoShots = [{ id: Math.random().toString(16).slice(2, 10).padEnd(16, '0'), at: Date.now(), w: Number(args.w), h: Number(args.h), parts: 1, thumbParts: 1, img: `data:image/jpeg;base64,${args.image}` }, ...demoShots]
      return r(demoShotsMeta())
    }
    case 'profile_shots':
      return r(args.owner ? demoFriendShots() : demoShotsMeta())
    case 'profile_shot_image':
      return r(demoShots.find((x) => x.id === args.id)?.img ?? demoPicture(String(args.id)))
    case 'profile_shot_remove':
      demoShots = demoShots.filter((x) => x.id !== args.id)
      return r(demoShotsMeta())
    case 'profile_shot_report':
      return r(undefined)
    case 'friend_profile': {
      // Демо-профили друзей: у Liza — Plus с фоном «Ночь» и подписью, у остальных обычный профиль
      await sleep(300)
      const nick = String(args.nick)
      const lower = nick.toLowerCase()
      if (lower === 'nobody') throw new Error('Такого игрока нет в Hytpotchi')
      const plus = lower === 'hytpotchi' ? {bg:'aurora',caption:''} : lower === 'liza' ? { bg: 'night', caption: 'Строю замки и ищу компанию на выходные' } : lower === 'alex' || lower === 'steve' ? { bg: 'sunset', caption: '' } : null
      const ach = ALL_ACHIEVEMENTS.filter((_, i) => (lower === 'liza' ? i % 2 === 0 : lower === 'maks_q' ? i % 5 === 0 : i < 3))
      const b = demoBadgesOf(nick)
      const badges = plus ? [{ id: 'plus', icon: '⭐', name: 'Plus', desc: 'Подписчик Hytpotchi Plus' }, ...b.badges.filter((x) => x.id !== 'plus')] : b.badges
      return r({
        nick,
        registered: true,
        design: JSON.parse(localStorage.getItem('demo.profile.'+lower)||'null')?.design ?? {
          showcase:['halo','santa_hat','viking_helmet'],effect:'stars',title:'wanderer',
          banner:lower==='liza'?'valley':'lake', frame:plus?'orbit':'none', status:'Ищу компанию для выживания',
          bio:'Строю города у моря. Люблю ванильный Minecraft, редкие биомы и длинные экспедиции.',
          pins:ach.slice(0,3).map(a=>a.id), packs:[{name:'Северное сияние',version:'1.21.1',hours:86},{name:'Лесные миры',version:'1.20.1',hours:32}]
        },
        skin: { url: (await mockCall<{ image: string }[]>('skin_library'))[0]?.image ?? '', slim: false },
        cape: null,
        worn: lower === 'liza' ? ['crown', 'halo'] : lower === 'maks_q' ? ['santa_hat'] : [],
        owned: lower === 'liza' ? 9 : 4,
        plus,
        badges,
        mainBadge: badges[0] ?? null,
        achievements: ach.map((a, i) => ({ ...a, at: Date.now() - (i + 1) * 5 * 86_400_000 })),
        achievementsTotal: ALL_ACHIEVEMENTS.length,
        created: Date.now() - (lower === 'liza' ? 140 : 40) * 86_400_000,
      })
    }
    case 'play_log':
      return r(mockPlayLog())
    // Друзья в демо-режиме
    case 'shared_options_get':
      return r({ enabled: demoSharedOptions, from: demoSharedOptions ? 'Выживание с друзьями' : null, at: null })
    case 'shared_options_set':
      demoSharedOptions = !!args.enabled
      return r({ enabled: demoSharedOptions, from: demoSharedOptions ? 'Выживание с друзьями' : null, at: null })
    case 'friends_state':
    case 'friends_refresh':
      return r(mockFriendsState())
    case 'friends_settings': {
      if (typeof args.enabled === 'boolean') mockFriends.enabled = args.enabled
      if (typeof args.status === 'string') mockFriends.status = args.status as FriendStatus
      if (typeof args.hosting === 'boolean') mockFriends.hosting = args.hosting
      return r(mockFriendsState())
    }
    case 'friends_request': {
      const nick = String(args.nick)
      if (nick === 'Ghost') throw new Error(`Игрок ${nick} не зарегистрирован в Hytpotchi`)
      mockFriends.outgoing.push({ id: `o${nick}`, nick, at: now })
      return r(mockFriendsState())
    }
    case 'friends_respond': {
      const req = mockFriends.requests.find((q) => q.id === args.id)
      mockFriends.requests = mockFriends.requests.filter((q) => q.id !== args.id)
      if (req && args.accept)
        mockFriends.friends.push({ ...req, online: true, status: 'online', activity: null, host: null, lastSeen: now })
      return r(mockFriendsState())
    }
    case 'friends_remove':
      mockFriends.friends = mockFriends.friends.filter((f) => f.id !== args.id)
      mockFriends.outgoing = mockFriends.outgoing.filter((f) => f.id !== args.id)
      return r(mockFriendsState())
    case 'friends_invite':
      return r(mockFriendsState())
    case 'friends_chat': {
      const b = args.body as { id: string; text?: string; after?: string; on?: boolean }
      const list = (demoChats[b.id] ??= [])
      if (args.action === 'report') return r({ ok: true })
      if (args.action === 'send') list.push({ id: `m${now}`, from: 'me', text: String(b.text), at: now })
      if (args.action === 'block') demoChatBlocked[b.on ? 'add' : 'delete'](b.id)
      delete demoChatUnread[b.id]
      return r({ messages: list.slice(list.findIndex((x) => x.id === b.after) + 1), blocked: demoChatBlocked.has(b.id) })
    }
    case 'friends_dismiss':
      mockFriends.invites = mockFriends.invites.filter((i) => i.id !== args.id)
      return r(mockFriendsState())
    // Свои фоны в демо-режиме: файл выбирается браузерным диалогом и живёт до перезагрузки
    case 'background_list':
      return r([...mockBackgrounds])
    case 'background_add': {
      const file = await pickBrowserFile('image/*,video/mp4,video/webm')
      if (!file) return r(null)
      const id = Math.random().toString(36).slice(2)
      const bg = {
        id,
        name: file.name.replace(/\.[^.]+$/, ''),
        kind: file.type.startsWith('video/') ? 'video' : 'image',
        path: URL.createObjectURL(file),
        file: file.name,
      }
      mockBackgrounds.push(bg)
      return r(bg)
    }
    case 'background_rename': {
      const bg = mockBackgrounds.find((b) => b.id === args.id)
      if (bg) bg.name = String(args.name)
      return r([...mockBackgrounds])
    }
    case 'background_remove': {
      const i = mockBackgrounds.findIndex((b) => b.id === args.id)
      if (i >= 0) mockBackgrounds.splice(i, 1)
      return r([...mockBackgrounds])
    }
    default:
      throw new Error(`Демо-режим: команда ${cmd} недоступна`)
  }
}

// ---------- Демо админки и поддержки ----------

const demoBans = new Map<string, { reason: string; until: number | null; by: string; at: number }>()
const demoSupport: { from: 'player' | 'admin'; by: string; text: string; at: number; crashId: string | null }[] = []
const day = (i: number) => new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10)
const demoPeriod = (k: number) => ({
  sales: { count: 3 * k, sum: 237 * k, top: [{ name: 'crown', n: 2 * k }, { name: 'angel_wings', n: k }] },
  crashes: { count: 2 * k, top: [{ name: 'Не хватило памяти', n: k }, { name: 'Несовместимые моды', n: k }] },
  joins: { direct: 2 * k, punch: 5 * k, relay: 3 * k, cloudflare: k, failed: 0 },
  registrations: 4 * k,
})
let demoCustomSales: Record<string, unknown>[] = []
// Демо конфликта ника лицензии: у Notch есть лицензия, но ник занят чужим аккаунтом Hytpotchi
const demoLicenses = new Set(['notch'])
const demoLinked = new Set(['steve'])
const demoTaken = new Set(['steve', 'hytpotchi', 'helper', 'notch'])
const demoAliases = new Map<string, string[]>()
const demoMsThread = () => ({
  userId: 'ms-069a79f4-44e9-4726-a5be-fca90e38aaf5',
  nick: 'Notch',
  updated: Date.now() - 120_000,
  unreadAdmin: 1,
  unreadPlayer: 0,
})
const demoMsMessages: typeof demoSupport = [
  { from: 'player', by: 'Notch', text: 'Вошёл с лицензией, а лаунчер пишет, что ник Notch уже занят. Это мой ник!', at: Date.now() - 120_000, crashId: null },
]
// Роль в демо: localStorage.setItem('hytpotchi-demo-role', 'support' | 'modeler' | 'admin'), по умолчанию владелец
/** Счёт игрока в демо-карточке «Игроки» — с возвратом денег */
const demoPayment: { id: string; item: string; sum: number; status: string; created: string; refund?: { reason: string; by: string; at: string; done?: string; how?: string; doneBy?: string } } = {
  id: 'b73840e4-f765', item: 'crown', sum: 79, status: 'succeeded', created: new Date().toISOString(),
}
/** Демо-журнал «Денег»: счёт из карточки игрока + оплаты за последние недели */
type DemoPay = typeof demoPayment & { nick?: string; to?: string; items?: string[]; invoice?: string }
const demoLedger: DemoPay[] = [
  Object.assign(demoPayment, { nick: 'Steve' }),
  ...[
    ['Alex', 'crown', 79, 0.2], ['Notch', 'cape_red', 149, 1.1], ['Mia', 'wings_angel', 249, 3], ['Alex', 'halo', 99, 9, 'Mia'],
    ['Griefer228', 'crown', 79, 12], ['Steve', 'cape_red', 149, 33], ['Mia', 'halo', 99, 61],
  ].map(([nick, item, sum, days, to], i) => ({
    id: `c0ffee${i}0-demo-${i}`, nick: String(nick), item: String(item), items: [String(item)], sum: Number(sum), status: 'succeeded', invoice: `lava-${1000 + i}`,
    created: new Date(Date.now() - Number(days) * 86_400_000).toISOString(), ...(to ? { to: String(to) } : {}),
  })),
]
Object.assign(demoLedger[6], {
  status: 'refunded',
  refund: { reason: 'Купил не тот цвет', by: 'helper', at: new Date(Date.now() - 32 * 86_400_000).toISOString(), done: new Date(Date.now() - 32 * 86_400_000).toISOString(), how: 'manual', doneBy: 'helper' },
})
const demoPayById = (id: unknown) => {
  const p = demoLedger.find((x) => x.id === id)
  if (!p) throw new Error('Счёт не найден')
  return p
}
function demoMoney(action: string, body: Record<string, unknown>): unknown {
  const day = (iso: string | number) => new Date(new Date(iso).getTime() + 3 * 3_600_000).toISOString().slice(0, 10)
  const rows = demoLedger
    .filter((p) => ['succeeded', 'refunding', 'refunded'].includes(p.status))
    .map((p) => ({ ...p, at: p.created, nick: p.nick ?? 'Steve', items: p.items ?? [p.item] }))
    .sort((a, b) => b.at.localeCompare(a.at))
  const q = String(body.q ?? '').toLowerCase()
  const shown = rows.filter(
    (r) =>
      (!body.from || day(r.at) >= String(body.from)) &&
      (!body.to || day(r.at) <= String(body.to)) &&
      (body.status !== 'paid' || r.status === 'succeeded') &&
      (body.status !== 'refunds' || r.status !== 'succeeded') &&
      (body.gift !== 'gift' || r.to) &&
      (body.gift !== 'self' || !r.to) &&
      (!q || `${r.nick} ${r.to ?? ''} ${r.item} ${r.id}`.toLowerCase().includes(q)),
  )
  if (action === 'money/csv') {
    const lines = shown.map((r) => [r.at.slice(0, 16).replace('T', ' '), r.item, r.sum, r.nick, r.to ?? '', r.status, r.id].join(';'))
    const nl = String.fromCharCode(13, 10)
    return { csv: String.fromCharCode(0xfeff) + 'Дата оплаты (МСК);Товар;Сумма, ₽;Покупатель;Получатель подарка;Статус;Номер счёта' + nl + lines.join(nl), count: shown.length }
  }
  const today = day(Date.now())
  const period = (prefix: string) => {
    const paid = rows.filter((r) => day(r.at).startsWith(prefix))
    const back = rows.filter((r) => r.status === 'refunded' && r.refund?.done && day(r.refund.done).startsWith(prefix))
    const sum = (l: typeof rows) => l.reduce((n, r) => n + r.sum, 0)
    return { paid: sum(paid), count: paid.length, refunded: sum(back), refunds: back.length, net: sum(paid) - sum(back) }
  }
  return {
    rows: shown,
    more: 0,
    total: rows.length,
    totals: {
      day: period(today),
      month: period(today.slice(0, 7)),
      year: period(today.slice(0, 4)),
      filtered: {
        paid: shown.reduce((n, r) => n + r.sum, 0),
        count: shown.length,
        refunded: shown.filter((r) => r.status === 'refunded').reduce((n, r) => n + r.sum, 0),
        pending: shown.filter((r) => r.status === 'refunding').length,
      },
    },
  }
}
/** Демо: партнёрские серверы (ROADMAP 16, 34, 38) */
type DemoServer = {
  id: string; name: string; address: string; version: string; loader: string; description: string; discord: string; news: string
  image: boolean; hidden: boolean; partner: string | null
  status: { online: boolean; players: number | null; max: number | null; version: string | null; checked: number | null; okAt: number | null; downSince: number | null; autoHidden: boolean }
  stats: { day: number; week: number }
}
const demoSrvStatus = (online: boolean, players = 0, max = 100) => ({ online, players: online ? players : null, max: online ? max : null, version: null, checked: Date.now() - 60_000, okAt: online ? Date.now() - 60_000 : Date.now() - 5 * 3_600_000, downSince: online ? null : Date.now() - 5 * 3_600_000, autoHidden: false })
const demoServers: DemoServer[] = [
  { id: 'aaaaaaaaaa01', name: 'КрафтЛэнд', address: 'play.craftland.ru', version: '1.20.1', loader: 'fabric', description: 'Выживание с экономикой, кланами и еженедельными ивентами. Без доната на силу.', discord: 'https://discord.gg/craftland', news: 'Вайп в субботу в 18:00 МСК!', image: true, hidden: false, partner: 'hytpotchi', status: demoSrvStatus(true, 42, 200), stats: { day: 17, week: 96 } },
  { id: 'aaaaaaaaaa02', name: 'Ванилла Плюс', address: 'vanilla.example.ru', version: '1.21.4', loader: 'vanilla', description: 'Чистая ванилла, приват территорий и дружное сообщество.', discord: '', news: '', image: true, hidden: false, partner: null, status: demoSrvStatus(true, 7, 50), stats: { day: 3, week: 21 } },
  { id: 'aaaaaaaaaa03', name: 'ТехноМир', address: 'tech.example.ru:25570', version: '1.12.2', loader: 'forge', description: 'Индустриальная сборка: IC2, BuildCraft, Thaumcraft.', discord: '', news: '', image: false, hidden: false, partner: null, status: demoSrvStatus(false), stats: { day: 0, week: 4 } },
]
type DemoServerApp = { id: string; kind: 'new' | 'address'; serverId?: string; data: Record<string, string>; photo?: string; from: { tg?: { id: number; name: string }; nick?: string }; at: number; status: 'open' | 'approved' | 'rejected'; note?: string }
const demoServerApps: DemoServerApp[] = [
  { id: 'aaaaaaaaaa04', kind: 'new', data: { name: 'Остров Скайблок', address: 'sky.example.ru', version: '1.20.4', loader: 'vanilla', description: 'Скайблок с заданиями и рынком.', discord: 'https://discord.gg/sky' }, photo: 'x', from: { tg: { id: 1, name: '@sky_admin' } }, at: Date.now() - 2 * 3_600_000, status: 'open' },
]
const demoServerCard = (x: DemoServer) => ({
  id: x.id, name: x.name, address: x.address, version: x.version, loader: x.loader, description: x.description, discord: x.discord, news: x.news, image: x.image,
  online: x.status.online, players: x.status.players, max: x.status.max, down: !x.status.online,
})
function demoServersOp(action: string, body: Record<string, unknown>): unknown {
  const find = () => {
    const x = demoServers.find((v) => v.id === body.id)
    if (!x) throw new Error('Сервер не найден')
    return x
  }
  const mine = () => demoServers.find((v) => v.partner === 'hytpotchi') ?? null
  switch (action) {
    case 'servers':
      return { servers: demoServers, apps: demoServerApps }
    case 'servers/approve': {
      const a = demoServerApps.find((v) => v.id === body.id)!
      a.status = 'approved'
      if (a.kind === 'new') {
        demoServers.push({ id: a.id, name: a.data.name, address: a.data.address, version: a.data.version, loader: a.data.loader, description: a.data.description, discord: a.data.discord, news: '', image: !!a.photo, hidden: false, partner: null, status: { ...demoSrvStatus(false), checked: null, downSince: null }, stats: { day: 0, week: 0 } })
      } else {
        const x = demoServers.find((v) => v.id === a.serverId)
        if (x) x.address = a.data.address
      }
      return { app: a }
    }
    case 'servers/reject': {
      if (String(body.note ?? '').trim().length < 3) throw new Error('Напишите причину — её получит автор заявки')
      const a = demoServerApps.find((v) => v.id === body.id)!
      Object.assign(a, { status: 'rejected', note: body.note })
      return { app: a }
    }
    case 'servers/save':
      return { server: Object.assign(find(), body.patch) }
    case 'servers/hide':
      return { server: Object.assign(find(), { hidden: !!body.hidden }) }
    case 'servers/remove':
      demoServers.splice(demoServers.indexOf(find()), 1)
      return { ok: true }
    case 'servers/partner':
      return { server: Object.assign(find(), { partner: String(body.nick ?? '').toLowerCase() || null }) }
    case 'servers/image':
      return { server: Object.assign(find(), { image: body.data !== null }) }
    case 'servers/health': {
      const now = Date.now()
      return {
        items: [
          { key: 'sitelink', name: 'Связь с сайтом (SiteLink)', ok: true, text: 'последний сигнал только что', lastError: { at: now - 26 * 3_600_000, text: 'сигналов не было 20 минут' } },
          { key: 'relay', name: 'Релей туннелей', ok: true, text: 'отвечает', lastError: null },
          { key: 'site', name: 'Сайт', ok: true, text: 'открывается', lastError: null },
          { key: 'mods', name: 'Каталог модов (CurseForge)', ok: true, text: 'ключ на месте', lastError: null },
          { key: 'lava', name: 'Оплата LAVA', ok: true, text: 'ключи на месте', lastError: null },
          { key: 'telegram', name: 'Telegram-бот', ok: false, text: 'Telegram не ответил', lastError: { at: now - 60_000, text: 'Telegram не ответил' } },
        ],
      }
    }
    case 'partner': {
      const x = mine()
      return { server: x, stats: x?.stats ?? null, apps: demoServerApps.filter((a) => x && a.serverId === x.id) }
    }
    case 'partner/save': {
      const x = mine()
      if (!x) throw new Error('Ваш сервер не найден')
      const { address: _skip, ...patch } = (body.patch ?? {}) as Record<string, unknown>
      void _skip
      return { server: Object.assign(x, patch) }
    }
    case 'partner/address': {
      const x = mine()
      if (!x) throw new Error('Ваш сервер не найден')
      const app: DemoServerApp = { id: `aaaaaaaa${Date.now() % 10000}`.padEnd(12, '0'), kind: 'address', serverId: x.id, data: { address: String(body.address) }, from: { nick: 'Hytpotchi' }, at: Date.now(), status: 'open' }
      demoServerApps.unshift(app)
      return { app }
    }
    case 'partner/image':
      return { ok: true }
  }
  throw new Error('Неизвестное действие')
}
/** Демо: события, объявления по расписанию, подарок всем (ROADMAP 37, 6, 25) */
type DemoEvent = {
  id: string; title: string; description: string; start: number; end: number; where: Record<string, string>; prizes: string[]
  author: string; authorName: string; status: 'draft' | 'review' | 'published' | 'rejected' | 'done'; note?: string; going: string[]; winners: { nick: string; item: string }[]
}
const H = 3_600_000
const demoEvents: DemoEvent[] = [
  { id: 'ev0000000001', title: 'Строительный конкурс «Замки»', description: 'Стройте замок на КрафтЛэнде за 2 часа. Жюри выберет три лучших — призы из косметики.', start: Date.now() + 26 * H, end: Date.now() + 28 * H, where: { kind: 'server', serverId: 'aaaaaaaaaa01', name: 'КрафтЛэнд', address: 'play.craftland.ru', version: '1.20.1', loader: 'fabric' }, prizes: ['crown', 'halo'], author: 'helper', authorName: 'Helper', status: 'published', going: ['alex', 'steve', 'mia'], winners: [] },
  { id: 'ev0000000002', title: 'Прятки', description: 'Классические прятки в мире организатора. Заходите через «Друзья».', start: Date.now() - 0.5 * H, end: Date.now() + 1.5 * H, where: { kind: 'world', host: 'Helper' }, prizes: ['halo'], author: 'hytpotchi', authorName: 'Hytpotchi', status: 'published', going: ['alex'], winners: [] },
  { id: 'ev0000000003', title: 'Паркур-забег', description: 'Кто быстрее пройдёт трассу — получит приз.', start: Date.now() + 72 * H, end: Date.now() + 74 * H, where: { kind: 'any' }, prizes: [], author: 'helper', authorName: 'Helper', status: 'review', going: [], winners: [] },
]
let demoPrizes = ['crown', 'halo', 'santa_hat']
let demoTrusted: string[] = []
let demoQueue = [{ id: 'an0000000001', text: 'В пятницу в 18:00 — строительный конкурс!', by: 'Hytpotchi', start: Date.now() + 20 * H, end: Date.now() + 30 * H }]
function demoEventsOp(action: string, body: Record<string, unknown>): unknown {
  const find = () => {
    const e = demoEvents.find((x) => x.id === body.id)
    if (!e) throw new Error('Событие не найдено')
    return e
  }
  switch (action) {
    case 'events':
      return { events: demoEvents, prizes: demoPrizes, trusted: demoTrusted, iAmTrusted: false }
    case 'events/save': {
      const ev = body.event as DemoEvent & { id?: string }
      if (!ev.title || ev.title.length < 3) throw new Error('Название: от 3 до 60 символов')
      if (!(ev.end > ev.start)) throw new Error('Конец должен быть позже начала')
      const old = ev.id ? demoEvents.find((x) => x.id === ev.id) : undefined
      if (old) return { event: Object.assign(old, ev) }
      const e: DemoEvent = { ...ev, id: `ev${Date.now()}`.slice(0, 12), author: 'hytpotchi', authorName: 'Hytpotchi', status: 'draft', going: [], winners: [] }
      demoEvents.unshift(e)
      return { event: e }
    }
    case 'events/submit':
    case 'events/publish':
      return { event: Object.assign(find(), { status: 'published', note: undefined }) }
    case 'events/reject':
      return { event: Object.assign(find(), { status: 'rejected', note: body.note }) }
    case 'events/image':
      return { event: Object.assign(find(), { image: body.data !== null }) }
    case 'events/remove':
      demoEvents.splice(demoEvents.indexOf(find()), 1)
      return { ok: true }
    case 'events/winners':
      return { event: Object.assign(find(), { status: 'done', winners: body.winners }) }
    case 'events/prizes/set':
      demoPrizes = (body.items as string[]) ?? []
      return { prizes: demoPrizes }
    case 'events/trust':
      demoTrusted = demoTrusted.filter((n) => n !== String(body.nick).toLowerCase())
      if (body.trusted) demoTrusted.push(String(body.nick).toLowerCase())
      return { trusted: demoTrusted }
    case 'announce/queue':
      return { queue: demoQueue }
    case 'announce/add': {
      const a = { id: `an${Date.now()}`.slice(0, 12), text: String(body.text), by: 'Hytpotchi', start: Number(body.start) || Date.now(), end: body.end ? Number(body.end) : null as unknown as number }
      demoQueue = [...demoQueue, a]
      return { announcement: a, queue: demoQueue }
    }
    case 'announce/remove':
      demoQueue = demoQueue.filter((a) => a.id !== body.id)
      return { queue: demoQueue }
    case 'gift/targets':
      return { nicks: body.target === 'nicks' ? String(body.nicks).split(/[\s,;]+/).filter(Boolean) : ['Alex', 'Steve', 'Mia', 'Notch', 'Hytpotchi'] }
    case 'gift/run':
      return { granted: (body.nicks as string[]).length, notified: (body.nicks as string[]).length, count: (body.nicks as string[]).length }
  }
  throw new Error('Неизвестное действие')
}
const demoRole = () => (localStorage.getItem('hytpotchi-demo-role') ?? 'owner') as 'owner' | 'admin' | 'support' | 'modeler' | 'smm' | 'promoter' | 'accountant' | 'designer'
// Темы лаунчера и дизайнеры (ROADMAP 20, 36)
type DemoTheme = { id: string; name: string; author: string; authorName: string; colors: { accent: string; bg: string; surface: string; text: string }; dim: number; blur: number; bg: { mime: string; parts: number; size: number } | null; status: 'draft' | 'review' | 'published' | 'rejected'; price: number | null; note?: string; sales: number }
const demoThemes: DemoTheme[] = [
  { id: 'theme_a1b2c3d4e5', name: 'Северное сияние', author: 'pixelart', authorName: 'PixelArt', colors: { accent: '#5ee6c8', bg: '#071018', surface: '#10202c', text: '#e8f6ff' }, dim: 30, blur: 4, bg: { mime: 'image/jpeg', parts: 2, size: 812_000 }, status: 'published', price: 149, sales: 7 },
  { id: 'theme_b2c3d4e5f6', name: 'Тыквенный латте', author: 'pixelart', authorName: 'PixelArt', colors: { accent: '#ff9f43', bg: '#1a120c', surface: '#2a1d14', text: '#fff3e6' }, dim: 20, blur: 0, bg: null, status: 'published', price: 99, sales: 3 },
  { id: 'theme_c3d4e5f6a7', name: 'Сакура', author: 'pixelart', authorName: 'PixelArt', colors: { accent: '#ff6fb1', bg: '#160c14', surface: '#241521', text: '#fbeaf3' }, dim: 35, blur: 2, bg: null, status: 'review', price: null, sales: 0 },
]
const demoDesigners = [{ nick: 'pixelart', percent: 30, earned: 7 * 149 * 30 + 3 * 99 * 30, paid: 20000, sales: 10, payouts: [{ sum: 20000, note: 'перевод на карту', by: 'Hytpotchi', at: Date.now() - 3 * 86_400_000 }] }]
function demoThemesOp(action: string, body: Record<string, unknown>): unknown {
  const find = () => {
    const t = demoThemes.find((x) => x.id === body.id)
    if (!t) throw new Error('Тема не найдена')
    return t
  }
  const mine = demoRole() === 'designer'
  switch (action) {
    case 'themes':
      return { themes: mine ? demoThemes.filter((t) => t.author === 'pixelart') : demoThemes, designers: mine ? demoDesigners : demoDesigners }
    case 'themes/save': {
      const v = body.theme as DemoTheme
      const old = v.id ? find() : undefined
      if (old?.status === 'published') throw new Error('Тема в магазине — попросите админа снять её с продажи, чтобы изменить')
      if (old) return { theme: Object.assign(old, { name: v.name, colors: v.colors, dim: v.dim, blur: v.blur }) }
      const t: DemoTheme = { ...v, id: `theme_${Date.now().toString(16).slice(-10)}`, author: 'pixelart', authorName: 'PixelArt', bg: null, status: 'draft', price: null, sales: 0 }
      demoThemes.unshift(t)
      return { theme: t }
    }
    case 'themes/bg': {
      const t = find()
      if (body.data === null) return { theme: Object.assign(t, { bg: null }) }
      if (Number(body.n) < Number(body.parts) - 1) return { ok: true }
      return { theme: Object.assign(t, { bg: { mime: body.mime, parts: body.parts, size: body.size } }) }
    }
    case 'themes/submit':
      return { theme: Object.assign(find(), { status: 'review', note: undefined }) }
    case 'themes/publish':
      if (!demoStaff()) throw new Error('Публикуют владелец и админы')
      return { theme: Object.assign(find(), { status: 'published', price: Number(body.price) }) }
    case 'themes/unpublish':
      return { theme: Object.assign(find(), { status: 'draft' }) }
    case 'themes/reject':
      return { theme: Object.assign(find(), { status: 'rejected', note: body.note }) }
    case 'themes/remove':
      demoThemes.splice(demoThemes.indexOf(find()), 1)
      return { ok: true }
    case 'themes/designers':
      return { designers: demoDesigners }
    case 'themes/percent': {
      const nick = String(body.nick).toLowerCase()
      let d = demoDesigners.find((x) => x.nick === nick)
      if (!d) demoDesigners.push((d = { nick, percent: 0, earned: 0, paid: 0, sales: 0, payouts: [] }))
      d.percent = Number(body.percent)
      return { designer: d }
    }
    case 'themes/payout': {
      const d = demoDesigners.find((x) => x.nick === String(body.nick).toLowerCase())!
      const sum = Math.round(Number(body.sum) * 100)
      if (sum > d.earned - d.paid) throw new Error('Это больше, чем начислено')
      d.paid += sum
      d.payouts.unshift({ sum, note: String(body.note ?? ''), by: 'Hytpotchi', at: Date.now() })
      return { designer: d }
    }
  }
  return null
}
const demoMakers: { nick: string; percent: number; earned: number; paid: number; sales: number; payouts: { sum: number; note: string; by: string; at: number }[] }[] = [
  { nick: 'blockmaster', percent: 25, earned: 74_250, paid: 30_000, sales: 12, payouts: [{ sum: 30_000, note: 'перевод на карту', by: 'Hytpotchi', at: Date.now() - 6 * 86_400_000 }] },
]
const demoTeam: Record<string, string[]> = {
  admins: ['helper'], support: ['answerer'], modelers: ['blockmaster'], smm: ['smmqueen'], promoters: ['streamer'],
  moderators: ['answerer'], serveradmins: [], accountants: [], designers: [], organizers: [], partners: [],
}
/** Роли команды (ROADMAP 32) — как присылает сервер */
const DEMO_ROLE_DEFS = [
  { key: 'admin', list: 'admins', name: 'Админ', icon: '🛡️', grantBy: 'owner' },
  { key: 'accountant', list: 'accountants', name: 'Бухгалтер', icon: '🧾', grantBy: 'owner' },
  { key: 'moderator', list: 'moderators', name: 'Модератор', icon: '⚖️', grantBy: 'owner' },
  { key: 'support', list: 'support', name: 'Поддержка', icon: '💬', grantBy: 'staff' },
  { key: 'serveradmin', list: 'serveradmins', name: 'Админ серверов', icon: '🖥️', grantBy: 'owner' },
  { key: 'organizer', list: 'organizers', name: 'Организатор', icon: '🎉', grantBy: 'owner' },
  { key: 'modeler', list: 'modelers', name: '3D-модельер', icon: '🧊', grantBy: 'staff' },
  { key: 'designer', list: 'designers', name: 'Дизайнер тем', icon: '🎨', grantBy: 'owner' },
  { key: 'smm', list: 'smm', name: 'SMM', icon: '📣', grantBy: 'staff' },
  { key: 'partner', list: 'partners', name: 'Партнёр-сервер', icon: '🤝', grantBy: 'owner' },
  { key: 'promoter', list: 'promoters', name: 'Блогер', icon: '🎥', grantBy: 'smm' },
]
const demoRoleMeta: Record<string, Record<string, { by: string; at: number }>> = { admins: { helper: { by: 'hytpotchi', at: Date.now() - 20 * 86_400_000 } } }
// SMM и блогеры (ROADMAP 31)
let demoPromoBy: string | null = null
type DemoPost = { id: string; author: string; text: string; link: string; channels: string[]; status: string; note?: string; created: number; updated: number; publishedAt?: number; results?: Record<string, { ok: boolean; error?: string; url?: string }> }
let demoPosts: DemoPost[] = [
  { id: 'p2', author: 'smmqueen', text: 'Новое видео: как поставить шейдеры в Hytpotchi за минуту! 🎮', link: 'https://youtu.be/dQw4w9WgXcQ', channels: ['telegram', 'discord', 'vk'], status: 'review', created: Date.now() - 3600_000, updated: Date.now() - 3600_000 },
  { id: 'p1', author: 'smmqueen', text: 'Hytpotchi 2.8.0 вышел: подарки друзьям, уведомления и режимы «Ускорить».', link: '', channels: ['telegram', 'discord'], status: 'published', created: Date.now() - 2 * 86_400_000, updated: Date.now() - 2 * 86_400_000, publishedAt: Date.now() - 2 * 86_400_000, results: { telegram: { ok: true, url: 'https://t.me/hytpotchi/12' }, discord: { ok: true } } },
]
let demoRate: { vote: string | null; text: string } = { vote: null, text: '' }

// Hytpotchi Plus в демо: подписки нет, но друг Alex подарил пробник
const demoSubs = [
        { nick: 'Alex', until: Date.now() + 12 * 86400000, paidUntil: Date.now() + 12 * 86400000, active: true, trialOnly: false, months: 3, periods: 3 },
        { nick: 'Kira_mc', until: Date.now() + 2 * 86400000, paidUntil: 0, active: true, trialOnly: true, months: 0, periods: 0 },
        { nick: 'Steve', until: Date.now() - 9 * 86400000, paidUntil: Date.now() - 9 * 86400000, active: false, trialOnly: false, months: 1, periods: 1 },
      ]
const demoPlusAdmin = { price: 499, discount: 20, cape: 'demo' as string | null, animatedCape: null as string | null }
const demoPlusConfig = { monthItem: 'halo', options: ['crown', 'santa_hat'] }
const demoPlus = {
  until: 0,
  paidUntil: 0,
  capeMode: 'plus' as 'plus' | 'own',
  profile: null as { bg: string; caption: string } | null,
  trial: { canGive: true, pending: { from: 'Alex', at: Date.now() - 3_600_000 } as { from: string; at: number } | null },
  vote: { my: null as string | null },
}
function demoPlusView() {
  const now = Date.now()
  const d = new Date()
  const next = `${d.getMonth() === 11 ? d.getFullYear() + 1 : d.getFullYear()}-${String((d.getMonth() + 1) % 12 + 1).padStart(2, '0')}`
  const paid = demoPlus.paidUntil > now
  return {
    active: demoPlus.until > now,
    until: demoPlus.until || null,
    paid,
    trialOnly: demoPlus.until > now && !paid,
    price: 499,
    discount: 20,
    monthItem: demoPlusConfig.monthItem,
    months: paid ? [`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`] : [],
    capeMode: demoPlus.capeMode,
    cape: true,
    everHad: demoPlus.until > 0,
    trial: { canGive: paid && demoPlus.trial.canGive, pending: demoPlus.until > 0 ? null : demoPlus.trial.pending },
    vote: { month: next, open: true, options: demoPlusConfig.options, my: demoPlus.vote.my },
    profile: demoPlus.profile,
    bgs: ['aurora', 'sunset', 'night', 'forest', 'nether', 'end'],
  }
}
let demoAuto = { announce: true, release: true, sale: true, link: '' }
let demoChannels: { telegram: { chat: string } | null; discord: { webhook: string } | null; vk: { group: string; token: string } | null } = { telegram: { chat: '@hytpotchi' }, discord: { webhook: '…x9Qa' }, vk: null }
const demoBlogger = {
  nick: 'Streamer', code: 'STREAMER', active: true, percent: 10, players: 37,
  recent: [{ nick: 'Kirill', at: Date.now() - 3600_000 }, { nick: 'Masha', at: Date.now() - 86_400_000 }],
  sales: 12, revenue: 1188, earned: 11880, paid: 5000, owed: 6880,
  payouts: [{ at: Date.now() - 5 * 86_400_000, sum: 5000, by: 'Hytpotchi', note: 'перевод на карту' }],
  lastSales: [{ at: Date.now() - 7200_000, nick: 'Kirill', sum: 99, earn: 990 }, { at: Date.now() - 2 * 86_400_000, nick: 'Masha', sum: 149, earn: 1490 }],
}
type DemoModel = { id: string; name: string; slot: string; price: number; meshes: unknown[]; rev: number; by: string; at: number; status?: 'draft' | 'review' | 'rejected'; author?: string; note?: string }
let demoModels: DemoModel[] = [
  { id: 'frost_orb', name: 'Ледяная сфера', slot: 'float', price: 0, meshes: [], rev: 2, by: 'Hytpotchi', at: Date.now() - 86_400_000 },
  { id: 'fox_ears', name: 'Лисьи ушки', slot: 'head', price: 59, meshes: [], rev: 1, by: 'BlockMaster', at: Date.now() - 3600_000, status: 'review', author: 'blockmaster' },
  { id: 'wolf_tail', name: 'Волчий хвост', slot: 'tail', price: 79, meshes: [], rev: 3, by: 'BlockMaster', at: Date.now() - 7200_000, status: 'rejected', author: 'blockmaster', note: 'Хвост торчит из спины — сдвиньте ниже' },
]
/** Демо: отчёты о вылетах, новые первыми */
function demoCrashes() {
  const row = (i: number, nick: string | null, cause: string, game: string, loader: string, instance: string) => ({ id: `demo${i}`, at: Date.now() - i * 1_800_000, nick, launcher: '2.7.0', instance, game, loader, os: 'windows x86_64', cause, exitCode: 1, comment: '' })
  return [
    row(1, 'Steve', 'Не хватило памяти', '1.20.1', 'fabric 0.16.9', 'Выживание'),
    row(2, 'Alex', 'Несовместимые моды', '1.21.1', 'fabric 0.16.9', 'Техно'),
    row(3, null, 'Не хватило памяти', '1.20.1', 'forge 47.3.0', 'Магия'),
    row(4, 'Steve', 'Не хватило памяти', '1.20.1', 'fabric 0.16.9', 'Выживание'),
    row(5, 'Notch', 'Не хватило памяти', '1.21.1', 'fabric 0.16.9', 'Сборка'),
    row(6, 'Alex', 'Несовместимые моды', '1.21.1', 'fabric 0.16.9', 'Техно'),
    row(7, 'Herobrine', 'Ошибка в мире', '1.20.1', 'vanilla', 'Мир'),
  ]
}
const demoStaff = () => demoRole() === 'owner' || demoRole() === 'admin'
/** Демо: ник активного аккаунта строчными — автор черновиков админа */
const demoMe = () => (accounts.find((a) => a.active)?.username ?? '').toLowerCase()
const demoModelList = () => ({ items: demoStaff() ? demoModels : demoModels.filter((m) => m.author === 'blockmaster') })
let demoWorn: string[] = []
/** Демо: сняты с продажи (как на сервере — шлем викинга) */
let demoRetired: string[] = ['viking_helmet']
/** Демо: убраны полностью — их нет нигде */
let demoRemoved: string[] = []
const demoStates = () => ({
  retired: demoRetired,
  removed: demoRemoved,
  items: cosmeticsDemo.items.filter((c) => demoRetired.includes(c.id) || demoRemoved.includes(c.id)).map((c) => ({ id: c.id, name: c.name, price: c.price })),
})
// Демо обращений: «ждут админа», решено / закрыто (архив), блокировки
const demoEscalated = new Map<string, string>()
const demoBlocks = new Map<string, { by: string; at: number; until: number | null; reason: string }>()
type DemoArchived = { id: string; userId: string; nick: string; status: 'resolved' | 'closed'; by: string; at: number; count: number; last: string; messages: unknown[] }
const demoArchive: DemoArchived[] = [
  {
    id: 'u3:old',
    userId: 'u3',
    nick: 'Alex',
    status: 'resolved',
    by: 'Hytpotchi',
    at: Date.now() - 2 * 86_400_000,
    count: 2,
    last: 'Спасибо, заработало!',
    messages: [
      { from: 'player', by: 'Alex', text: 'Не скачивается Forge', at: Date.now() - 3 * 86_400_000, crashId: null },
      { from: 'player', by: 'Alex', text: 'Спасибо, заработало!', at: Date.now() - 2 * 86_400_000, crashId: null },
    ],
  },
]
const demoClosed = new Set<string>()

// Демо праздника: по умолчанию «включено сейчас» с подарком, чтобы было видно оформление
let demoHolidayConfig: { mode: 'auto' | 'on' | 'off'; gift: string | null } = { mode: 'on', gift: 'santa_hat' }
let demoGiftTaken = false

// «Пригласи друга» в демо
let demoRefConfig: { friend: string | null; three: string | null } = { friend: 'fox_ears', three: 'crown' }
let demoRefInviter: string | null = null
const DEMO_REF_NAMES: Record<string, string> = { fox_ears: 'Лисьи ушки', crown: 'Корона', santa_hat: 'Шапка Санты' }
function demoReferral() {
  const named = (id: string | null) => (id ? { id, name: DEMO_REF_NAMES[id] ?? id } : null)
  const day = 86_400_000
  return {
    enabled: !!demoRefConfig.friend,
    code: demoRefConfig.friend ? 'K7M2QX' : null,
    rewards: { friend: named(demoRefConfig.friend), three: named(demoRefConfig.three) },
    forThree: 3,
    maxInvited: 20,
    invited: [
      { nick: 'Steve_1', at: Date.now() - 5 * day, done: Date.now() - 4 * day, blocked: false },
      { nick: 'Kotik', at: Date.now() - day, done: null, blocked: false },
    ],
    done: 1,
    inviter: demoRefInviter,
    mine: demoRefInviter ? 'waiting' : null,
    canEnter: !demoRefInviter,
    enterUntil: Date.now() + 5 * day,
  }
}
function demoHoliday() {
  if (demoHolidayConfig.mode === 'off') return null
  const now = Date.now()
  const ny = Date.UTC(new Date().getUTCFullYear() + 1, 0, 1) - 3 * 3600_000
  return {
    id: 'newyear',
    name: 'Новый год',
    until: ny + 10 * 86_400_000,
    countdownTo: ny > now ? ny : null,
    sale: { id: 'newyear', name: 'Новый год', discount: 20, until: ny + 10 * 86_400_000 },
    gift: demoHolidayConfig.gift ? { item: demoHolidayConfig.gift, name: 'Шапка Санты' } : null,
  }
}

// ---------- Значки у ника (ROADMAP 39) ----------
const DEMO_OWNER_BADGE = { id: 'role_owner', icon: '👑', name: 'Владелец', desc: 'Владелец Hytpotchi' }
const DEMO_BADGES = [
  { id: 'plus', icon: '⭐', name: 'Plus', desc: 'Подписчик Hytpotchi Plus' },
  { id: 'sponsor', icon: '💎', name: 'Спонсор', desc: 'Поддержал Hytpotchi покупками на 1000 ₽ и больше' },
  { id: 'founder', icon: '🏛️', name: 'Основатель', desc: 'Пришёл в Hytpotchi в первый год — до 31 декабря 2026' },
  { id: 'veteran2', icon: '🏅', name: 'Ветеран II', desc: 'Два года с Hytpotchi' },
  { id: 'veteran', icon: '🎖️', name: 'Ветеран', desc: 'Год с Hytpotchi' },
]
/** Демо: у кого какие значки (ник → id) и ручные правки владельца */
const demoBadgeIds = new Map<string, string[]>([
  ['hytpotchi', ['sponsor', 'founder']],
  ['alex', ['founder']],
  ['masha', ['plus', 'founder']],
  ['steve', ['sponsor', 'founder']],
  ['notch', ['founder']],
  ['liza', ['plus', 'founder']],
  ['maks_q', ['sponsor']],
  ['timur', ['founder']],
])
const demoBadgeManual = new Map<string, { grant: string[]; revoke: string[] }>()
let demoMainBadge: string | null = null
function demoBadgesOf(nick: string) {
  const lower = nick.toLowerCase()
  const m = demoBadgeManual.get(lower) ?? { grant: [], revoke: [] }
  const ids = new Set([...(demoBadgeIds.get(lower) ?? []), ...m.grant])
  for (const id of m.revoke) ids.delete(id)
  const roles = lower === 'hytpotchi' ? [DEMO_OWNER_BADGE] : DEMO_ROLE_DEFS.filter((d) => demoTeam[d.list]?.includes(lower)).map((d) => ({ id: `role_${d.key}`, icon: d.icon, name: d.name, desc: `Команда Hytpotchi: ${d.name.toLowerCase()}` }))
  const badges = [...roles, ...DEMO_BADGES.filter((b) => ids.has(b.id))]
  const main = lower === 'hytpotchi' && demoMainBadge === 'none' ? null : ((lower === 'hytpotchi' ? badges.find((b) => b.id === demoMainBadge) : null) ?? badges[0] ?? null)
  return { badges, main, grant: m.grant, revoke: m.revoke }
}

/** Демо личных заказов (ROADMAP 42): один чужой заказ в админке, свой появляется после заявки */
let demoOrders: CustomOrder[] = [
  { id: 'demo1', nick: 'Steve', type: 'hat', desc: 'Шляпа в виде чайника, из носика идёт пар', links: ['https://example.com/teapot.png'], exclusive: true, status: 'new', created: Date.now() - 3_600_000, price: 0, paid: 0, edits: 0 },
]
function demoOrder(action: string, body: Record<string, unknown>): unknown {
  const mine = () => demoOrders.filter((o) => o.nick !== 'Steve')
  if (action === 'orders/create') {
    demoOrders = [{ id: `demo${Date.now()}`, nick: 'Player', type: String(body.type), desc: String(body.desc), links: body.links as string[], exclusive: !!body.exclusive, status: 'new', created: Date.now(), price: 0, paid: 0, edits: 0, mayCancel: true }, ...demoOrders]
  }
  if (action === 'orders/accept') demoOrders = demoOrders.map((o) => (o.id === body.id ? body.coins?{...o,status:'work',paid:o.price,deadline:Date.now()+14*86400000}:{ ...o, status: 'agreed' } : o))
  if (action === 'orders/cancel') demoOrders = demoOrders.map((o) => (o.id === body.id ? { ...o, status: 'cancelled', mayCancel: false } : o))
  if (action === 'orders/update') {
    demoOrders = demoOrders.map((o): CustomOrder => {
      if (o.id !== body.id) return o
      if (body.action === 'note') return { ...o, note: String(body.note) }
      if (body.action === 'price') return { ...o, price: Number(body.price), status: 'priced' }
      if (body.action === 'paid') return { ...o, paid: o.price, status: o.status === 'agreed' ? 'work' : o.status, deadline: o.deadline ?? Date.now() + 14 * 86_400_000 }
      if (body.action === 'review') return { ...o, status: 'review', mayCancel: false }
      if (body.action === 'revise') return { ...o, status: 'work', edits: body.ours ? o.edits : o.edits + 1, price: !body.ours && o.edits >= 1 ? o.price + 200 : o.price }
      if (body.action === 'cancel') return { ...o, status: 'cancelled', refund: o.paid || undefined, mayCancel: false }
      return { ...o, refunded: true }
    })
  }
  if (action === 'orders/deliver') demoOrders = demoOrders.map((o) => (o.id === body.id ? { ...o, status: 'done', item: String(body.item), mayCancel: false } : o))
  return { orders: action === 'orders/mine' ? mine() : demoOrders }
}

import { matchesHistory,type ProfileEntry } from '../../server/skins/src/profile-history'
import {createAward,type Award} from '../../server/skins/src/profile-awards'
import { giftItems,cleanArt } from '../../server/skins/src/profile-custom'
function demoAdmin(action: string, body: Record<string, unknown>): unknown {
  if(['profile/catalog','profile/create','profile/items','profile/grant','profile/revoke','profile/history','profile/custom'].includes(action)){
    if(!demoStaff())throw Error('Только для администраторов')
    const me=accounts.find(a=>a.active)
    const awards:Award[]=JSON.parse(localStorage.getItem('demo.awards')||'[]')
    if(action==='profile/create'||action==='profile/catalog'){
      if(action==='profile/create'){
        awards.push(createAward(body.award,awards))
        localStorage.setItem('demo.awards',JSON.stringify(awards))
      }
      return {awards}
    }
    const rows:ProfileEntry[]=JSON.parse(localStorage.getItem('demo.profileLog')||'[]')
    if(action==='profile/history'){
      const all=rows.filter(x=>(!body.nick||x.uid===String(body.nick).toLowerCase())&&matchesHistory(x,body.filters))
      const end=Number(body.before)||all.length
      return {rows:all.slice(Math.max(0,end-30),end).reverse(),before:Math.max(0,end-30)}
    }
    const nick=String(action==='profile/custom'?me?.hytpotchi||me?.username:body.nick).trim()
    if(!/^[a-zA-Z0-9_]{3,16}$/.test(nick))throw Error('Проверьте ник')
    const uid=nick.toLowerCase()
    if(action==='profile/custom'){
      const art=body.art===null?null:cleanArt(body.art)
      localStorage.setItem('demo.art.'+uid,JSON.stringify(art))
      return {art}
    }
    const key='demo.grants.'+uid
    const saved=JSON.parse(localStorage.getItem('demo.wall.'+uid)||'null')
    const owned=[...new Set<string>([...(saved?.season?.owned??JSON.parse(localStorage.getItem(key)||'["tide"]')),...JSON.parse(localStorage.getItem(key)||'[]')])]
    const added:string[]=[]
    const remove=action==='profile/revoke'
    if((action==='profile/grant'||remove)&&Array.isArray(body.items)&&body.uid===uid){
      const ids=body.items
      const changed=[...giftItems,...awards].filter(x=>ids.includes(x.id)&&owned.includes(x.id)===remove)
      for(const x of changed){
        if(remove){
          owned.splice(owned.indexOf(x.id),1)
          if(saved?.season){
            saved.season.revoked??={}
            saved.season.revoked[x.id]=(saved.season.revoked[x.id]??0)+1
          }
          if(saved?.season?.look[x.kind]===x.id)saved.season.look[x.kind]=''
        }else owned.push(x.id)
        added.push(x.name)
      }
      if(changed.length){
        rows.push({nick,uid,by:me?.hytpotchi||me?.username||'',actor:me?.id||'',action:remove?'revoke':'grant',at:Date.now(),items:changed.map(({name,id})=>({name,id}))})
        localStorage.setItem('demo.profileLog',JSON.stringify(rows))
        if(saved?.season){
          saved.season.owned=owned
          localStorage.setItem('demo.wall.'+uid,JSON.stringify(saved))
        }
        localStorage.setItem(key,JSON.stringify(owned))
      }
    }
    return {nick,uid,owned,added}
  }
  if(action==='money/coins'||action==='money/adjust'){
    if(demoRole()!=='owner')throw Error('Только владелец')
    const nick=String(body.nick||'').trim()
    const user=accounts.find(a=>(a.hytpotchi||a.username).toLowerCase()===nick.toLowerCase())
    if(nick&&!user)throw Error('В демо укажите ник Hytpotchi')
    const read=(id:string)=>JSON.parse(localStorage.getItem('hyt.wallet.'+id)||'null')??{balance:350,recent:[]}
    const data=user&&read(user.id)
    if(action==='money/adjust'&&user){
      const delta=Number(body.delta)
      if(!Number.isSafeInteger(delta)||!delta||data.balance+delta<0||body.expected!==data.balance)throw Error('Проверьте баланс')
      data.balance+=delta
      data.recent.unshift({id:'admin-'+body.attempt,item:delta>0?'Выдача HC':'Списание HC',delta,reason:body.reason,at:Date.now(),by:'Hytpotchi',balance:data.balance})
      localStorage.setItem('hyt.wallet.'+user.id,JSON.stringify(data))
    }
    const rows=(user?[user]:accounts).flatMap(a=>read(a.id).recent.map((v:object)=>({...v,nick:a.hytpotchi||a.username}))).sort((a,b)=>b.at-a.at)
    const start=body.before?rows.length-Number(body.before)+1:0
    return {nick,uid:user?.id,balance:data?.balance,total:rows.length,rows:rows.slice(start,start+30),next:start+30<rows.length?rows.length-start-29:null}
  }
  if (action === 'orders' || action.startsWith('orders/')) return demoOrder(action, body)
  if (action === 'shots') return { userId: 'u-demo', shots: demoFriendShots() }
  if (action === 'shots/get') return { data: demoPicture(String(body.id)).split(',')[1] }
  if (action.startsWith('moderation/')) return demoModeration(action, body)
  if (action === 'shots/delete') return { shots: demoFriendShots().filter((x) => x.id !== body.id) }
  if (action.startsWith('smm/')) return demoSmm(action, body)
  if (action === 'themes' || action.startsWith('themes/')) return demoThemesOp(action, body)
  if (action === 'makers' || action.startsWith('makers/')) {
    if (action === 'makers/me') return { maker: demoMakers.find((m) => m.nick === 'blockmaster') ?? null }
    if (action === 'makers/percent') {
      const nick = String(body.nick).toLowerCase()
      let m = demoMakers.find((x) => x.nick === nick)
      if (!m) demoMakers.push((m = { nick, percent: 0, earned: 0, paid: 0, sales: 0, payouts: [] }))
      m.percent = Number(body.percent)
      return { maker: m }
    }
    if (action === 'makers/payout') {
      const m = demoMakers.find((x) => x.nick === String(body.nick).toLowerCase())!
      const sum = Math.round(Number(body.sum) * 100)
      if (sum > m.earned - m.paid) throw new Error('Это больше, чем начислено')
      m.paid += sum
      m.payouts.unshift({ sum, note: String(body.note ?? ''), by: 'Hytpotchi', at: Date.now() })
      return { maker: m }
    }
    return { makers: demoMakers }
  }
  if (action === 'plus' || action.startsWith('plus/')) {
    if (action === 'plus/config') {
      if (body.price !== undefined) demoPlusAdmin.price = Number(body.price)
      if (body.discount !== undefined) demoPlusAdmin.discount = Number(body.discount)
    }
    if (action === 'plus/cape') demoPlusAdmin.cape = body.data ? 'demo' : null
    if (action === 'plus/animated-cape') demoPlusAdmin.animatedCape = body.data ? 'demo' : null
    if (action === 'plus/grant' || action === 'plus/adjust') {
      const nick = String(body.nick)
      let sub = demoSubs.find(x=>x.nick.toLowerCase()===nick.toLowerCase())
      const now = Date.now()
      const duration = Number(body.days)*86400000
      if(action === 'plus/grant'){
        if(!sub) demoSubs.push(sub={nick,until:0,paidUntil:0,months:0,periods:0,active:false,trialOnly:false})
        sub.until=Math.max(now,sub.until)+duration
        sub.paidUntil=Math.max(now,sub.paidUntil)+duration
        sub.trialOnly=false
        sub.periods++
      } else {
        if(!sub || sub.until!==body.expected) throw Error('Обновите список')
        sub.until=now+duration
        if(!sub.trialOnly) sub.paidUntil=sub.until
      }
      sub.active=sub.until>now
    }
    const d = new Date()
    const m = (k: number) => {
      const x = new Date(d.getFullYear(), d.getMonth() + k, 1)
      return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`
    }
    return {
      subs: demoSubs,
      stats: { active: demoSubs.filter(x=>x.active).length, renewed: demoSubs.filter(x=>x.active&&x.periods>1).length, lapsed: demoSubs.filter(x=>!x.active&&x.periods).length, total: demoSubs.length },
      config: { price: demoPlusAdmin.price, discount: demoPlusAdmin.discount, cape: demoPlusAdmin.cape, animatedCape: demoPlusAdmin.animatedCape },
      months: [
        { month: m(0), item: 'halo', winner: null, vote: null },
        { month: m(1), item: null, winner: 'crown', vote: { options: ['crown', 'santa_hat'], counts: { crown: 4, santa_hat: 2 } } },
        { month: m(2), item: null, winner: null, vote: null },
      ],
      income: { month: 149_700, year: 898_200, count: 3 },
    }
  }
  if (action === 'referral' || action === 'referral/set') {
    if (action === 'referral/set') demoRefConfig = { friend: (body.friend as string) || null, three: (body.three as string) || null }
    return { config: demoRefConfig, stats: { entered: 14, rewarded: 9, blocked: 2 } }
  }
  if (action === 'holiday' || action === 'holiday/set') {
    if (action === 'holiday/set') demoHolidayConfig = { ...demoHolidayConfig, ...(body as object) }
    return { config: demoHolidayConfig, active: demoHoliday() }
  }
  const userId = String(body.userId ?? '')
  const thread = () => {
    const t = (demoAdminBase('support/thread', { userId }) as { thread: Record<string, unknown> }).thread
    const by = demoEscalated.get(userId)
    return { ...t, ...(by !== undefined && { status: 'escalated', escalatedBy: by }) }
  }
  switch (action) {
    case 'support': {
      const r = demoAdminBase('support', body) as { threads: { userId: string }[] }
      return {
        threads: r.threads
          .filter((t) => !demoClosed.has(t.userId))
          .map((t) => ({ ...t, blocked: demoBlocks.has(t.userId), ...(demoEscalated.has(t.userId) && { status: 'escalated', escalatedBy: demoEscalated.get(t.userId) }) })),
      }
    }
    case 'support/thread':
      if (demoClosed.has(userId)) throw new Error('Открытого обращения нет')
      return { thread: thread(), block: demoBlocks.get(userId) ?? null, history: demoArchive.filter((a) => a.userId === userId) }
    case 'support/reply':
      demoAdminBase(action, body)
      return { thread: thread() }
    case 'support/escalate':
      if (body.on === false) demoEscalated.delete(userId)
      else demoEscalated.set(userId, demoRole() === 'support' ? 'Answerer' : 'Hytpotchi')
      return { thread: thread() }
    case 'support/close': {
      const t = thread() as { nick: string; messages: { text: string }[] }
      const row = { id: `${userId}:${Date.now()}`, userId, nick: t.nick, status: body.status === 'closed' ? ('closed' as const) : ('resolved' as const), by: 'Hytpotchi', at: Date.now(), count: t.messages.length, last: t.messages.at(-1)?.text ?? '', messages: t.messages }
      demoArchive.unshift(row)
      demoClosed.add(userId)
      demoEscalated.delete(userId)
      return { ticket: row }
    }
    case 'support/archive':
      return { tickets: demoArchive.filter((a) => !body.status || a.status === body.status) }
    case 'support/archived': {
      const ticket = demoArchive.find((a) => a.id === body.id)
      if (!ticket) throw new Error('Обращение не найдено')
      return { ticket }
    }
    case 'support/block':
      if (body.on === false) {
        demoBlocks.delete(userId)
        return { block: null }
      }
      demoBlocks.set(userId, { by: 'Hytpotchi', at: Date.now(), until: body.days == null ? null : Date.now() + Number(body.days) * 86_400_000, reason: String(body.reason ?? '') })
      return { block: demoBlocks.get(userId) }
    default:
      return demoAdminBase(action, body)
  }
}
/** Демо: привязан ли Telegram к аккаунту */
let demoTgLinked = false
/** Демо: сводка дня в Telegram (ROADMAP 48) */
let demoDigest = { enabled: true, time: '23:00' }
function demoAdminBase(action: string, body: Record<string, unknown>): unknown {
  const role = demoRole()
  switch (action) {
    case 'me': {
      const access = demoStaff()
        ? ['support', 'stats', 'sales', 'models', 'themes', 'smm', 'players', 'crashes', 'admins', 'announce', 'journal', 'moderation', 'money', 'payouts', 'servers', 'partner', 'events', 'plus', 'picks', 'orders', ...(role === 'owner' ? ['server'] : []), 'telegram']
        : role === 'support'
          ? ['support', 'players', 'telegram']
          : role === 'designer'
          ? ['themes', 'telegram']
          : role === 'accountant'
            ? ['money', 'payouts', 'telegram']
            : role === 'smm'
            ? ['smm']
            : role === 'promoter'
              ? ['promo']
              : ['models']
      return {
        admin: true, owner: role === 'owner', role, access, nick: 'Hytpotchi',
        unread: role === 'support' || demoStaff() ? 1 : 0,
        reports: demoStaff() ? demoReports.filter((r) => r.status === 'open').length : 0,
        review: demoStaff() ? demoModels.filter((m) => m.status === 'review').length : 0,
        smmReview: demoStaff() ? demoPosts.filter((p) => p.status === 'review').length : 0,
      }
    }
    case 'server':
      return {
        backupReady: true,
        telegram: true,
        backups: [0, 1, 2].map((i) => ({ date: day(29 - i), at: Date.now() - i * 86_400_000 - 3600_000, kv: 412 - i, hub: 988 - i * 3, blobs: 57, newBlobs: i ? 0 : 2, parts: 1, bytes: 1_840_000 })),
        monitor: { beatAt: Date.now() - 3 * 60_000, relayOk: true, vpsDown: false, chat: '@hytpotchi_owner' },
      }
    case 'server/backup':
      return { snapshot: { date: day(29), at: Date.now(), kv: 413, hub: 990, blobs: 57, newBlobs: 0, parts: 1, bytes: 1_850_000 } }
    case 'server/link':
      return { url: 'https://example.com/hytpotchi-backup.json' }
    case 'server/test':
      return { sent: true }
    case 'telegram':
      return { ready: true, linked: demoTgLinked ? { id: 111, name: '@hytpotchi_owner' } : null }
    case 'telegram/code':
      setTimeout(() => (demoTgLinked = true), 6000) // демо: «привязали» через 6 секунд
      return { code: 'k7m2p9xq4', bot: 'hytpotchi_bot', link: 'https://t.me/hytpotchi_bot?start=k7m2p9xq4', ttl: 600_000 }
    case 'telegram/unlink':
      demoTgLinked = false
      return { linked: null }
    case 'server/telegram':
      return { bot: 'hytpotchi_bot' }
    case 'server/digest':
      return { ...demoDigest, last: null }
    case 'server/digest/save':
      demoDigest = { enabled: body.enabled !== false, time: String(body.time ?? '23:00') }
      return { ...demoDigest, last: null }
    case 'journal': {
      const e = (id: number, minutesAgo: number, by: string, role: string, op: string, target: string | null, details: string, before: string | null = null, error: string | null = null) => ({
        id, at: Date.now() - minutesAgo * 60_000, by, role, op, target, details, before, ok: !error, error, source: 'launcher',
      })
      return {
        entries: [
          e(6, 4, 'Hytpotchi', 'owner', 'cosmetics', 'Steve', '{"nick":"Steve","grant":["santa_hat"]}'),
          e(5, 31, 'mod_anna', 'admin', 'announce', null, '{"text":"Турнир в субботу в 18:00"}', '"Турнир в пятницу"'),
          e(4, 70, 'mod_anna', 'admin', 'player/rename', 'Notch_ru', '{"nick":"Notch_ru","to":"Notch"}', null, 'Ник Notch уже занят'),
          e(3, 180, 'helper1', 'support', 'support/close', 'u_8f2c', '{"userId":"u_8f2c","status":"resolved"}'),
          e(2, 320, 'Hytpotchi', 'owner', 'holiday/set', null, '{"mode":"on"}', '{"mode":"auto","gift":null}'),
          e(1, 1440, 'mod_anna', 'admin', 'sales/save', 'winter', '{"sale":{"id":"winter","discount":25}}'),
        ],
        next: null,
      }
    }
    case 'models':
      return demoModelList()
    case 'models/save': {
      const prev = demoModels.find((m) => m.id === body.id)
      const m: DemoModel = { id: String(body.id), name: String(body.name || prev?.name || body.id), slot: String(body.slot), price: Number(body.price), meshes: [], rev: (prev?.rev ?? 0) + 1, by: 'Hytpotchi', at: Date.now(), ...(prev?.status ? { status: prev.status, author: prev.author } : !demoStaff() ? { status: 'draft' as const, author: 'blockmaster' } : body.draft === true ? { status: 'draft' as const, author: demoMe() } : {}) }
      demoModels = [...demoModels.filter((x) => x.id !== m.id), m]
      return demoModelList()
    }
    case 'models/publish':
      demoModels = demoModels.map((m) => (m.id === body.id ? { ...m, status: undefined, note: undefined } : m))
      return demoModelList()
    case 'models/delete':
      demoModels = demoModels.filter((m) => m.id !== body.id)
      return demoModelList()
    case 'models/submit':
      demoModels = demoModels.map((m) => (m.id === body.id ? { ...m, status: 'review' as const, note: undefined } : m))
      return demoModelList()
    case 'models/approve':
      demoModels = demoModels.map((m) => (m.id === body.id ? { ...m, status: undefined, note: undefined, name: String(body.name || m.name), price: Number(body.price) } : m))
      return demoModelList()
    case 'models/reject':
      if (!String(body.note ?? '').trim()) throw new Error('Напишите автору, что исправить')
      demoModels = demoModels.map((m) => (m.id === body.id ? { ...m, status: 'rejected' as const, note: String(body.note) } : m))
      return demoModelList()
    case 'models/states':
      return demoStates()
    case 'models/state': {
      const id = String(body.id)
      demoRetired = demoRetired.filter((x) => x !== id)
      demoRemoved = demoRemoved.filter((x) => x !== id)
      if (body.state === 'retired') demoRetired.push(id)
      if (body.state === 'removed') demoRemoved.push(id)
      return demoStates()
    }
    case 'models/wear':
      demoWorn = body.on === false ? demoWorn.filter((x) => x !== body.id) : [...demoWorn, String(body.id)]
      return { items: demoWorn }
    case 'stats':
      return {
        players: { total: 128, week: 17, day: 41, online: 6 },
        day: demoPeriod(1),
        week: demoPeriod(7),
        month: demoPeriod(30),
        chart: Array.from({ length: 30 }, (_, i) => ({ day: day(i), sales: (i * 37) % 400, crashes: i % 4, registrations: i % 5 })),
      }
    case 'support':
      return {
        threads: [
          { ...demoMsThread(), last: demoMsMessages[demoMsMessages.length - 1].text },
          { userId: 'u2', nick: 'Steve', updated: Date.now() - 600_000, unreadAdmin: 1, unreadPlayer: 0, last: 'Игра вылетает при входе в мир' },
        ],
      }
    case 'support/thread':
    case 'support/reply':
      if (String(body.userId).startsWith('ms-')) {
        if (action === 'support/reply') demoMsMessages.push({ from: 'admin', by: 'Hytpotchi', text: String(body.text), at: Date.now(), crashId: null })
        return { thread: { ...demoMsThread(), unreadAdmin: 0, messages: demoMsMessages } }
      }
      return {
        thread: {
          userId: 'u2',
          nick: 'Steve',
          updated: Date.now(),
          unreadAdmin: 0,
          unreadPlayer: 0,
          messages: [
            { from: 'player', by: 'Steve', text: 'Игра вылетает при входе в мир', at: Date.now() - 600_000, crashId: 'demo1' },
            ...(action === 'support/reply' ? [{ from: 'admin', by: 'Hytpotchi', text: String(body.text), at: Date.now(), crashId: null }] : []),
          ],
        },
      }
    case 'crashes': {
      if (body.id) return { crash: { id: String(body.id), cause: 'Не хватило памяти', log: 'java.lang.OutOfMemoryError: Java heap space (демо-лог)' } }
      const crashes = demoCrashes()
      if (body.groups !== true) return { crashes }
      // Как groupCrashes на сервере: одинаковая причина вместе, частые первыми
      const map = new Map<string, typeof crashes>()
      for (const c of crashes) map.set(c.cause, [...(map.get(c.cause) ?? []), c])
      return {
        groups: [...map.values()]
          .map((list) => ({
            cause: list[0].cause,
            count: list.length,
            players: new Set(list.filter((c) => c.nick).map((c) => c.nick)).size,
            anon: list.filter((c) => !c.nick).length,
            first: list[list.length - 1].at,
            last: list[0].at,
            games: [...new Set(list.map((c) => `${c.game} ${c.loader}`))],
            items: list.slice(0, 10),
          }))
          .sort((a, b) => b.count - a.count || b.last - a.last),
      }
    }
    case 'admins': {
      const key = DEMO_ROLE_DEFS.find((d) => d.key === (body.role ?? 'admin'))?.list ?? 'admins'
      if (typeof body.add === 'string' && body.add) {
        demoTeam[key] = [...new Set([...demoTeam[key], body.add.toLowerCase()])]
        demoRoleMeta[key] = { ...demoRoleMeta[key], [body.add.toLowerCase()]: { by: 'hytpotchi', at: Date.now() } }
      }
      if (typeof body.remove === 'string') demoTeam[key] = demoTeam[key].filter((n) => n !== body.remove)
      return { owners: ['hytpotchi'], ...demoTeam, meta: demoRoleMeta, defs: DEMO_ROLE_DEFS }
    }
    case 'player/link-microsoft': {
      const nick = String(body.nick).toLowerCase()
      if (!demoLicenses.has(nick)) throw new Error(`Лицензии с ником ${body.nick} нет`)
      demoLinked.add(nick)
      return demoAdminBase('player', { nick: body.nick })
    }
    case 'player/rename': {
      const from = String(body.nick)
      const to = String(body.to)
      if (demoTaken.has(to.toLowerCase())) throw new Error(`Ник ${to} уже занят`)
      demoTaken.delete(from.toLowerCase())
      demoTaken.add(to.toLowerCase())
      demoAliases.set(to.toLowerCase(), [from])
      return { from, to }
    }
    case 'player/ban':
      if (String(body.reason ?? '').trim().length < 3) throw new Error('Напишите причину — игрок её увидит')
      demoBans.set(String(body.nick).toLowerCase(), { reason: String(body.reason).trim(), until: (body.until as number | null) ?? null, by: 'Hytpotchi', at: Date.now() })
      return demoAdminBase('player', { nick: body.nick })
    case 'player/unban':
      demoBans.delete(String(body.nick).toLowerCase())
      return demoAdminBase('player', { nick: body.nick })
    case 'player/badges': {
      const lower = String(body.nick).toLowerCase()
      const id = String(body.id)
      const m = demoBadgeManual.get(lower) ?? { grant: [], revoke: [] }
      m.grant = m.grant.filter((x) => x !== id)
      m.revoke = m.revoke.filter((x) => x !== id)
      if (body.mode === 'grant') m.grant.push(id)
      if (body.mode === 'revoke') m.revoke.push(id)
      demoBadgeManual.set(lower, m)
      return { badges: demoBadgesOf(lower) }
    }
    case 'player':
      if (!demoTaken.has(String(body.nick).toLowerCase())) return { registered: false, owned: [], payments: [] }
      return {
        badges: demoBadgesOf(String(body.nick)),
        ban: demoBans.get(String(body.nick).toLowerCase()) ?? null,
        registered: true,
        nick: String(body.nick),
        microsoft: demoLinked.has(String(body.nick).toLowerCase()),
        password: true,
        aliases: demoAliases.get(String(body.nick).toLowerCase()) ?? [],
        created: Date.now() - 30 * 86_400_000, lastSeen: Date.now() - 3600_000, online: false, friends: 3, owned: ['crown'], payments: [demoPayment],
        // Демо: Plus — у Alex и Steve, у остальных не было
        plus: ['alex', 'steve'].includes(String(body.nick).toLowerCase())
          ? {
              active: true, trial: false, until: Date.now() + 12 * 86_400_000, paidUntil: Date.now() + 12 * 86_400_000, months: ['2026-11', '2026-12'], trialPending: null,
              history: [
                { from: Date.now() - 18 * 86_400_000, to: Date.now() + 12 * 86_400_000, days: 30, kind: 'paid', orderId: 'demo-plus-2' },
                { from: Date.now() - 48 * 86_400_000, to: Date.now() - 18 * 86_400_000, days: 30, kind: 'gift', by: 'Alex', orderId: 'demo-plus-1' },
                { from: Date.now() - 51 * 86_400_000, to: Date.now() - 48 * 86_400_000, days: 3, kind: 'trial', by: 'Alex' },
              ],
            }
          : null }
    // Возврат денег (ROADMAP 5)
    case 'payment/refund': {
      if (String(body.reason ?? '').trim().length < 3) throw new Error('Напишите причину возврата (3–300 символов)')
      const p = demoPayById(body.id)
      Object.assign(p, { status: 'refunding', refund: { reason: String(body.reason), by: 'hytpotchi', at: new Date().toISOString() } })
      return { payment: p }
    }
    case 'payment/refund/cancel': {
      const p = demoPayById(body.id)
      Object.assign(p, { status: 'succeeded', refund: undefined })
      return { payment: p }
    }
    case 'payment/refund/done': {
      const p = demoPayById(body.id)
      Object.assign(p, { status: 'refunded', refund: { ...p.refund!, done: new Date().toISOString(), how: 'manual', doneBy: 'hytpotchi' } })
      return { payment: p }
    }
    // «Деньги» (ROADMAP 35)
    case 'events':
    case 'events/save':
    case 'events/submit':
    case 'events/publish':
    case 'events/reject':
    case 'events/image':
    case 'events/remove':
    case 'events/winners':
    case 'events/prizes/set':
    case 'events/trust':
    case 'announce/queue':
    case 'announce/add':
    case 'announce/remove':
    case 'gift/targets':
    case 'gift/run':
      return demoEventsOp(action, body)
    case 'picks':
      return { picks: demoPicks }
    case 'picks/save':
      demoPicks = body.picks as typeof demoPicks
      return { picks: demoPicks }
    case 'servers':
    case 'servers/approve':
    case 'servers/reject':
    case 'servers/save':
    case 'servers/hide':
    case 'servers/remove':
    case 'servers/partner':
    case 'servers/image':
    case 'servers/health':
    case 'partner':
    case 'partner/save':
    case 'partner/address':
    case 'partner/image':
      return demoServersOp(action, body)
    case 'money':
    case 'money/csv':
      return demoMoney(action, body)
    case 'money/import':
      return { added: demoLedger.length, seen: demoLedger.length, cursor: null }
    case 'announce':
      return { announcement: body.text ? { text: body.text, at: Date.now() } : null, shared: body.text && demoAuto.announce ? 'failed' : null }
    case 'ratings':
      return {
        versions: [
          { version: '2.9.0', up: 41, down: 6, comments: [
            { nick: 'Alex', vote: 'up', text: 'Оценка прямо в окне — удобно', at: Date.now() - 3600_000 },
            { nick: 'Masha', vote: 'down', text: 'Долго грузится каталог', at: Date.now() - 7200_000 },
          ] },
          { version: '2.8.0', up: 87, down: 9, comments: [{ nick: 'Steve', vote: 'up', text: 'Подарки — огонь', at: Date.now() - 5 * 86_400_000 }] },
        ],
      }
    case 'sales/save':
      demoCustomSales = [...demoCustomSales.filter((x) => x.id !== (body.sale as { id?: string }).id), { ...(body.sale as object), id: 'c' + Date.now().toString(36), by: 'Hytpotchi', active: true }]
      return demoSales()
    case 'sales/delete':
      demoCustomSales = demoCustomSales.filter((x) => x.id !== body.id)
      return demoSales()
    case 'polls':
      return { polls: demoPolls }
    case 'polls/save':
      demoPollMine = null
      demoPolls = [
        { id: `p${Date.now()}`, question: String(body.question), options: body.options as string[], votes: (body.options as string[]).map(() => 0), by: 'Hytpotchi', at: Date.now(), end: body.end as number | null, closed: false },
        ...demoPolls.map((p) => ({ ...p, closed: true })),
      ]
      return { polls: demoPolls }
    case 'polls/close':
      demoPolls = demoPolls.map((p) => (p.id === body.id ? { ...p, closed: true } : p))
      return { polls: demoPolls }
    case 'polls/remove':
      demoPolls = demoPolls.filter((p) => p.id !== body.id)
      return { polls: demoPolls }
    case 'sales/window': {
      const { id, from, to } = body as { id: string; from: number | null; to: number | null }
      delete demoWindows[id]
      if (from !== null || to !== null) demoWindows[id] = { from, to }
      return demoSales()
    }
    case 'sales/set': {
      const set = body.set as (typeof demoSets)[number]
      demoSets = [...demoSets.filter((x) => x.id !== set.id), { ...set, id: set.id ?? `set_${Date.now().toString(36)}` }]
      return demoSales()
    }
    case 'sales/unset':
      demoSets = demoSets.filter((x) => x.id !== body.id)
      return demoSales()
    default:
      return demoSales()
  }
}
function demoSales() {
  return {
    holidays: [
      { id: 'newyear', name: 'Новый год', discount: 20, items: ['santa_hat', 'crown', 'halo', 'angel_wings'], from: [12, 20], to: [1, 10], disabled: false, active: false },
      { id: 'halloween', name: 'Хеллоуин', discount: 15, items: ['horns', 'demon_wings', 'dragon_tail'], from: [10, 25], to: [11, 3], disabled: false, active: false },
    ],
    custom: demoCustomSales,
    windows: { ...demoWindows },
    sets: demoSets,
  }
}

/** Демо «Админ» → «SMM» и «Продвижение» (ROADMAP 31) */
function demoSmm(action: string, body: Record<string, unknown>): unknown {
  const nick = demoRole() === 'smm' ? 'smmqueen' : 'hytpotchi'
  const find = (id: unknown) => {
    const p = demoPosts.find((x) => x.id === id)
    if (!p) throw new Error('Нет такого поста')
    return p
  }
  switch (action) {
    case 'smm/posts':
      return { posts: demoPosts }
    case 'smm/save': {
      const raw = (body.post ?? {}) as Record<string, unknown>
      const text = String(raw.text ?? '').trim()
      if (!text) throw new Error('Напишите текст поста')
      const channels = (raw.channels as string[]) ?? []
      if (!channels.length) throw new Error('Выберите хотя бы один канал')
      const link = String(raw.link ?? '')
      if (link && !/^https?:\/\//.test(link)) throw new Error('Ссылка должна начинаться с https://')
      if (raw.id) {
        const p = find(raw.id)
        Object.assign(p, { text, link, channels, status: 'draft', updated: Date.now() })
        return { post: p }
      }
      const p: DemoPost = { id: `p${Date.now()}`, author: nick, text, link, channels, status: 'draft', created: Date.now(), updated: Date.now() }
      demoPosts = [p, ...demoPosts]
      return { post: p }
    }
    case 'smm/submit': {
      const p = find(body.id)
      p.status = 'review'
      delete p.note
      return { post: p }
    }
    case 'smm/reject': {
      const p = find(body.id)
      p.status = 'rejected'
      p.note = String(body.note ?? '')
      return { post: p }
    }
    case 'smm/publish': {
      const p = find(body.id)
      p.results = Object.fromEntries(
        p.channels.map((c) => [c, c === 'vk' && !demoChannels.vk ? { ok: false, error: 'VK не настроен' } : { ok: true, ...(c === 'telegram' ? { url: 'https://t.me/hytpotchi/13' } : {}) }]),
      )
      p.status = Object.values(p.results).every((r) => r.ok) ? 'published' : 'failed'
      p.publishedAt = Date.now()
      return { post: p }
    }
    case 'smm/delete':
      demoPosts = demoPosts.filter((p) => p.id !== body.id)
      return { ok: true }
    case 'smm/channels':
      return { channels: demoChannels, auto: demoAuto }
    case 'smm/auto/set':
      demoAuto = { ...demoAuto, ...(body.auto as object) }
      return { auto: demoAuto }
    case 'smm/channels/set': {
      const c = (body.channels ?? {}) as Record<string, Record<string, string> | null>
      if (c.telegram !== undefined) demoChannels.telegram = c.telegram ? { chat: c.telegram.chat } : null
      if (c.discord !== undefined) demoChannels.discord = c.discord ? { webhook: `…${c.discord.webhook.slice(-4) || 'x9Qa'}` } : null
      if (c.vk !== undefined) demoChannels.vk = c.vk ? { group: c.vk.group, token: '…demo' } : null
      demoChannels = { ...demoChannels }
      return { channels: demoChannels }
    }
    case 'smm/bloggers':
      return { bloggers: demoTeam.promoters.includes('streamer') ? [demoBlogger] : [] }
    case 'smm/me':
      return { blogger: demoBlogger }
    case 'smm/blogger/set':
      if (body.percent !== undefined) demoBlogger.percent = Number(body.percent)
      if (typeof body.code === 'string' && body.code) demoBlogger.code = body.code
      return { blogger: demoBlogger }
    case 'smm/payout': {
      const sum = Math.round(Number(body.sum) * 100)
      if (!(sum > 0) || sum > demoBlogger.owed) throw new Error('Сумма больше долга')
      demoBlogger.paid += sum
      demoBlogger.owed -= sum
      demoBlogger.payouts = [{ at: Date.now(), sum, by: 'Hytpotchi', note: String(body.note ?? '') }, ...demoBlogger.payouts]
      return { blogger: demoBlogger }
    }
  }
  throw new Error('Нет такого действия')
}

/** Демо-журнал сессий за последние недели */
function mockPlayLog() {
  const day = 864e5
  const list = []
  for (let i = 40; i >= 0; i--) {
    const inst = instances[i % 3 === 0 ? 1 : 0]
    if (!inst || i % 4 === 2) continue
    list.push({
      instanceId: inst.id,
      instanceName: inst.name,
      gameVersion: inst.gameVersion,
      loader: inst.loader,
      started: new Date(Date.now() - i * day * 0.7 - 36e5 * (i % 5)).toISOString(),
      secs: 1200 + ((i * 937) % 7200),
      withFriends: i % 3 === 1,
    })
  }
  return list
}

// Скриншоты в профиле (демо)
let demoShots: { id: string; at: number; w: number; h: number; parts: number; thumbParts: number; img: string }[] = []
const DEMO_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMDAAAAQZgEBQ8w6pQAAAABJRU5ErkJggg=='
/** Демо: жалобы на скриншоты (ROADMAP 33) */
const demoReports: { id: string; owner: string; ownerNick: string; shot: string; byNick: string; reason: string; at: number; status: 'open' | 'ok' | 'removed' | 'removed_ban'; closedBy?: string; closedAt?: number }[] = [
  { id: 'r1', owner: 'u-grief', ownerNick: 'Griefer228', shot: 'a1b2c3d4e5f6a7b0', byNick: 'Alex', reason: 'Оскорбления на табличке', at: Date.now() - 36e5 },
  { id: 'r2', owner: 'u-grief', ownerNick: 'Griefer228', shot: 'a1b2c3d4e5f6a7b1', byNick: 'Steve', reason: 'Чужая постройка выдана за свою', at: Date.now() - 72e5 },
  { id: 'r3', owner: 'u-grief', ownerNick: 'Griefer228', shot: 'a1b2c3d4e5f6a7b2', byNick: 'Notch', reason: '', at: Date.now() - 9e6 },
  { id: 'r4', owner: 'u-mia', ownerNick: 'Mia', shot: 'a1b2c3d4e5f6a7c3', byNick: 'Alex', reason: 'Спам', at: Date.now() - 2e6 },
].map((r) => ({ ...r, status: 'open' as const }))
const demoModBans: { nick: string; until: number; reason: string; at: number }[] = []
function demoModQueue() {
  const open = demoReports.filter((r) => r.status === 'open')
  const count = (o: string, all: boolean) => demoReports.filter((r) => r.owner === o && (all || r.status === 'open')).length
  return {
    open: open
      .map((r) => ({ ...r, openOnOwner: count(r.owner, false), totalOnOwner: count(r.owner, true), parts: 1, thumbParts: 1 }))
      .sort((a, b) => Number(b.openOnOwner >= 3) - Number(a.openOnOwner >= 3) || b.at - a.at),
    closed: demoReports.filter((r) => r.status !== 'open').slice(0, 30),
    myBans: demoModBans.filter((b) => b.until > Date.now()),
  }
}
function demoModeration(action: string, body: Record<string, unknown>): unknown {
  switch (action) {
    case 'moderation/reports':
      return demoModQueue()
    case 'moderation/shot': {
      const r = demoReports.find((x) => x.id === body.id)
      if (!r) throw new Error('Жалоба не найдена')
      return { data: demoPicture(r.shot).split(',')[1] }
    }
    case 'moderation/resolve': {
      const r = demoReports.find((x) => x.id === body.id)
      if (!r) throw new Error('Жалоба не найдена')
      const status = body.action === 'ok' ? 'ok' : body.action === 'remove' ? 'removed' : 'removed_ban'
      for (const x of demoReports) if (x.shot === r.shot && x.status === 'open') Object.assign(x, { status, closedBy: 'Hytpotchi', closedAt: Date.now() })
      return demoModQueue()
    }
    case 'moderation/ban': {
      const nick = String(body.nick ?? '').trim()
      if (!nick) throw new Error('Укажите ник')
      if (String(body.reason ?? '').trim().length < 3) throw new Error('Напишите причину')
      demoModBans.unshift({ nick, until: Date.now() + Number(body.hours) * 36e5, reason: String(body.reason), at: Date.now() })
      return { ok: true }
    }
    case 'moderation/unban': {
      const i = demoModBans.findIndex((b) => b.nick === body.nick)
      if (i >= 0) demoModBans.splice(i, 1)
      return { ok: true }
    }
  }
  throw new Error('Неизвестное действие')
}
function demoFriendShots() {
  return [0, 1, 2].map((i) => ({ id: `a1b2c3d4e5f6a7b${i}`, at: Date.now() - i * 864e5, w: 1280, h: 720, parts: 1, thumbParts: 1 }))
}
function demoPicture(id: string) {
  const hue = (parseInt(id.slice(-2), 16) * 37) % 360
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,70%)"/><stop offset="1" stop-color="hsl(${hue},40%,25%)"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><rect y="130" width="320" height="50" fill="hsl(110,40%,30%)"/></svg>`
  return `data:image/svg+xml;base64,${btoa(svg)}`
}
function demoShotsMeta() {
  return demoShots.map((s) => ({ id: s.id, at: s.at, w: s.w, h: s.h, parts: s.parts, thumbParts: s.thumbParts }))
}
