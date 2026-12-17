import { newChapter, newQuest, type Chapter } from './studioQuests.ts'

export const tasks = ['Сборка','Оптимизация','Вылеты','Квесты','Маркет'] as const
export type Task = typeof tasks[number]
export type Advice={answer:string;name:string;description:string;mods:string[];queries:string[];quests:string[]}
export type AssistantInput = {task:Task;prompt:string;version:string;loader:string}
const query=/^[a-z0-9][a-z0-9 '+&-]{1,39}$/i
export function normalizeAdvice(raw:unknown):Advice {
  if(!raw||typeof raw!=='object')throw Error('Нет ответа')
  const obj=raw as Record<string,unknown>
  const text=(v:unknown,n:number)=>typeof v==='string'?v.trim().slice(0,n):''
  const answer=text(obj.answer,1600)
  if(!answer)throw Error('Нет пояснения')
  const mods=Array.isArray(obj.mods)?obj.mods.filter((s):s is string=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{1,63}$/.test(s)).slice(0,12):[]
  const queries=Array.isArray(obj.queries)?obj.queries.filter((s):s is string=>typeof s==='string'&&query.test(s.trim())&&!/https?|www|\.(com|org|net|ru)\b/i.test(s)).map(s=>s.trim().toLowerCase()):[]
  const quests=Array.isArray(obj.quests)?obj.quests.map(q=>text(q,60)).filter(Boolean).slice(0,8):[]
  return {answer,name:text(obj.name,48),description:text(obj.description,1000),mods:[...new Set(mods)],queries:[...new Set(queries)].slice(0,6),quests}
}

// Темы запроса: русские основы слов → английские поисковые фразы Modrinth.
// Это не готовые сборки: по фразам лаунчер ищет моды под версию и загрузчик игрока.
type Concept={id:string;label:string;pattern:RegExp;queries:string[];names:string[];take?:number}
const concepts:Concept[]=[
  {id:'space',label:'Космос',pattern:/космо|планет|ракет|лун[ауеы]|орбит|галакт|звёзд|звезд|space/i,queries:['space planets rocket','galaxy dimension'],names:['За орбитой','Звёздный путь','Новые миры']},
  {id:'tech',label:'Механизмы',pattern:/техн|механизм|завод|индустр|автоматиз|машин|шестер|create/i,queries:['automation machines','industrial technology'],names:['Мастерская','Шестерёнки','Фабрика']},
  {id:'energy',label:'Энергия',pattern:/энерги|электри|генератор|провод/i,queries:['energy generators','power cables'],names:['Под напряжением']},
  {id:'magic',label:'Магия',pattern:/маги|волшеб|заклин|колдов|чародей|ведьм|мана/i,queries:['magic spells','magic mana'],names:['Тайное знание','Школа чар','Колдовской лес']},
  {id:'farm',label:'Ферма и кухня',pattern:/ферм|готовк|приготов|кулинар|кухн|(?<![а-яё])ед[аыу](?![а-яё])|урожа|огород|садов/i,queries:['farming crops','cooking food'],names:['Тихая ферма','Сельская жизнь']},
  {id:'animals',label:'Животные',pattern:/животн|звер|питом|фаун/i,queries:['animals wildlife','pets'],names:['Дикая природа']},
  {id:'mobs',label:'Новые мобы',pattern:/(?<![а-яё])моб|монстр|чудов|существ/i,queries:['new mobs creatures','monsters'],names:['Ночные твари']},
  {id:'bosses',label:'Боссы',pattern:/босс|сражен|битв/i,queries:['bosses','boss fights'],names:['Охота на боссов']},
  {id:'dragons',label:'Драконы',pattern:/дракон/i,queries:['dragons'],names:['Драконье гнездо']},
  {id:'dungeons',label:'Подземелья',pattern:/подземел|данж|руин|сокровищ|лут/i,queries:['dungeons structures','loot ruins'],names:['Путь исследователя','Забытые руины']},
  {id:'explore',label:'Исследование',pattern:/приключен|исследов|путешеств|экспедиц/i,queries:['exploration structures','adventure'],names:['Дальние дали','Путь исследователя']},
  {id:'biomes',label:'Биомы',pattern:/биом|ландшафт|природ|рельеф|(?<![а-яё])гор[аыу]?(?![а-яё])|(?<![а-яё])лес[аоу]?(?![а-яё])/i,queries:['biomes worldgen','terrain generation'],names:['Дикие земли','Новые горизонты']},
  {id:'caves',label:'Пещеры',pattern:/пещер|шахт/i,queries:['caves','cave generation'],names:['Глубины']},
  {id:'ocean',label:'Море',pattern:/океан|мор[еяю]|остров|пират|корабл|лодк/i,queries:['ocean','ships boats'],names:['Под парусом']},
  {id:'nether',label:'Незер и Энд',pattern:/незер|(?<![а-яё])(?:ад|энд)(?:ом|а|у|е)?(?![а-яё])|(?<![а-яё])кра[йя](?![а-яё])/i,queries:['nether','end dimension'],names:['Иные измерения']},
  {id:'dimensions',label:'Измерения',pattern:/измерени|портал/i,queries:['new dimensions'],names:['Сквозь порталы']},
  {id:'build',label:'Строительство',pattern:/строи|декор|мебел|(?<![а-яё])дом[аоу]?(?![а-яё])|интерьер|(?<![а-яё])блок/i,queries:['decoration furniture','building blocks'],names:['Уютный дом','Архитектор']},
  {id:'storage',label:'Хранение',pattern:/хранени|сундук|склад|инвентар|рюкзак/i,queries:['storage','backpacks'],names:['Всё по полочкам']},
  {id:'transport',label:'Транспорт',pattern:/транспорт|поезд|железн|самол[её]т|машин[ау]|лифт/i,queries:['transportation','trains'],names:['В пути']},
  {id:'weapons',label:'Оружие и броня',pattern:/оруж|(?<![а-яё])меч|брон|(?<![а-яё])лук[иа]?(?![а-яё])|(?<![а-яё])бо[йи]|сражат|пвп|pvp/i,queries:['weapons combat','armor'],names:['Арсенал']},
  {id:'survival',label:'Сложное выживание',pattern:/хардкор|выжива|сложн|реализм|жажд/i,queries:['survival difficulty','realistic survival'],names:['Выжить любой ценой']},
  {id:'horror',label:'Хоррор',pattern:/хоррор|страш|ужас|жутк/i,queries:['horror'],names:['После заката']},
  {id:'zombie',label:'Зомби',pattern:/зомби|апокалип|постапок/i,queries:['zombie apocalypse','abandoned cities'],names:['После заката','Последний город']},
  {id:'villages',label:'Деревни',pattern:/деревн|жител|торгов|экономик/i,queries:['villages villagers','trading economy'],names:['Ярмарка']},
  {id:'medieval',label:'Средневековье',pattern:/средневек|рыцар|замк|королев/i,queries:['medieval','castles'],names:['Королевство']},
  {id:'rpg',label:'RPG',pattern:/rpg|рпг|прокачк|навык|уровн|класс[ыа]?(?![а-яё])/i,queries:['rpg skills leveling','classes'],names:['Герой']},
  {id:'coop',label:'Игра вместе',pattern:/друз|(?<![а-яё])друг[оау]?(?![а-яё])|вдво[её]м|втро[её]м|двоих|троих|кооп|команд|сервер/i,queries:['voice chat','teams'],names:['На двоих','Вместе'],take:1},
  {id:'map',label:'Карта',pattern:/карт[ауыео]|миникарт|навигац/i,queries:['minimap'],names:['Путеводитель'],take:2},
  {id:'recipes',label:'Рецепты',pattern:/рецепт|крафт/i,queries:['recipe viewer'],names:['Книга рецептов'],take:1},
  {id:'qol',label:'Удобство',pattern:/удобств|интерфейс|мелоч|qol/i,queries:['quality of life','inventory tweaks'],names:['Без лишних хлопот']},
  {id:'music',label:'Звук и атмосфера',pattern:/музык|звук|атмосфер|уют/i,queries:['ambient sounds','atmosphere'],names:['Тихий вечер']},
]
const latinStop=/^(minecraft|mod|mods|fabric|forge|neoforge|quilt|fps|rpg|pvp|qol|the|and|with|for)$/i
const negation=/^\s*(без|убери|исключи|не хочу|не надо|не нужн\S*)\s/
// Начало уточнения: новый запрос продолжает прошлый, а не начинает сборку заново.
export const refines=(prompt:string)=>/^\s*(и|а|ещё|еще|плюс|также|добавь|добавить|убери|убрать|без|исключи|не хочу|не надо|замени|вместо|полегче|потяжелее|поменьше|побольше|только|теперь|давай)(?![а-яё])/i.test(prompt)

export type Wishes={concepts:Concept[];removed:string[];extra:string[];performance:boolean;shaders:boolean|null;quests:boolean|null}
export function wishes(prompt:string):Wishes{
  const picked:Concept[]=[],removed=new Set<string>(),extra:string[]=[]
  let performance=false,shaders:boolean|null=null,quests:boolean|null=null
  const clauses=prompt.toLowerCase().split(/[,.;!?\n]|(?=(?:^|\s)(?:без|убери|исключи|не хочу|не надо|добавь|и ещё|плюс)\s)/)
  for(const clause of clauses){
    const negative=negation.test(clause)||/\sне\s+(нужн|надо|хочу|над[оа])/.test(clause)
    for(const c of concepts){
      if(!c.pattern.test(clause))continue
      if(negative){removed.add(c.id);const i=picked.indexOf(c);if(i>=0)picked.splice(i,1)}
      else if(!picked.includes(c)){picked.push(c);removed.delete(c.id)}
    }
    if(/шейдер|shader|красив.*граф/i.test(clause))shaders=!negative
    if(/квест|задани|сюжет/i.test(clause))quests=!negative
    if(/слаб|fps|фпс|оптимиз|полегче|лаг|тормоз|ноутбук|производительн/i.test(clause)&&!negative)performance=true
    // Латинские слова, которые не тема: вероятно, название мода — ищем как есть.
    if(!negative)for(const word of clause.match(/[a-z][a-z0-9'-]{2,}/g)??[])
      if(!latinStop.test(word)&&!concepts.some(c=>c.pattern.test(word))&&!extra.includes(word))extra.push(word)
  }
  return {concepts:picked,removed:[...removed],extra:extra.slice(0,3),performance,shaders,quests}
}

export type Hit={slug:string;title:string;categories:string[];downloads:number}
export type Search=(query:string,limit:number)=>Promise<Hit[]>
export type Pick={key:string;title:string;reason:string}
export type Pack={picks:Pick[];name:string;description:string;known:boolean}
const library=(h:Hit)=>h.categories.includes('library')||/\b(api|lib|library|core)\b/i.test(h.title)&&!/ferrite/i.test(h.title)
/** Собирает сборку поиском по Modrinth. round > 0 — «другие варианты»: те же темы, но без уже показанных модов. */
export async function buildPack(w:Wishes,opts:{loader:string;performance:string[];ai?:{queries:string[];mods:string[];name?:string};shown?:Set<string>;round?:number;search:Search}):Promise<Pack>{
  const shown=opts.shown??new Set<string>(),round=opts.round??0
  const picks:Pick[]=[],taken=new Set<string>()
  const add=(key:string,title:string,reason:string)=>{if(!taken.has(key)&&picks.length<16){taken.add(key);picks.push({key,title,reason})}}
  // Что искать: сначала фразы ИИ, потом темы, потом названия модов, которые игрок написал латиницей.
  const jobs:{query:string;reason:string;take:number}[]=[]
  if(w.quests)add('ftb-quests','FTB Quests','Квесты')
  if(w.performance)for(const key of opts.performance.slice(0,2))add(key,key,'Производительность')
  for(const c of w.concepts.filter(c=>c.id==='nether'||c.id==='biomes'))
    for(const query of c.queries)jobs.push({query,reason:c.label,take:1})
  for(const q of opts.ai?.queries??[])if(!jobs.some(j=>j.query===q))jobs.push({query:q,reason:'по запросу',take:w.concepts.length>3?1:2})
  for(const c of w.concepts)for(const [i,q] of c.queries.entries())
    if((i===0||w.concepts.length<=3)&&!jobs.some(j=>j.query===q))jobs.push({query:q,reason:c.label,take:c.take??(i===0?2:1)})
  for(const word of w.extra)jobs.push({query:word,reason:'по названию',take:1})
  const results=await Promise.all(jobs.slice(0,10).map(j=>opts.search(j.query,12).catch(()=>[] as Hit[])))
  results.forEach((hits,i)=>{
    const job=jobs[i]
    const fresh=hits.filter(h=>!library(h)&&!taken.has(h.slug))
    const popular=fresh.filter(h=>h.downloads>=5000)
    const pool=(popular.length?popular:fresh)
    const unseen=pool.filter(h=>!shown.has(h.slug))
    const list=round&&unseen.length?unseen:pool
    for(const h of list.slice(0,job.take))add(h.slug,h.title,job.reason)
  })
  for(const key of opts.ai?.mods??[])add(key,key,'совет ИИ')
  if(w.shaders)add(opts.loader==='forge'||opts.loader==='neoforge'?'oculus':'iris','Шейдеры','Шейдеры')
  if(w.performance)for(const key of opts.performance)add(key,key,'Производительность')
  const lead=w.concepts[0]
  const name=opts.ai?.name||(lead?lead.names[round%lead.names.length]:'')
  const labels=[...w.concepts.map(c=>c.label),...(w.quests?['Квесты']:[]),...(w.performance?['Лёгкая для слабых ПК']:[])]
  return {picks,name,description:labels.join(' · '),known:jobs.length>0}
}

export function questDraft(prompt:string,titles:string[]=[]):Chapter{
  const space=/космо|ракет|орбит/i.test(prompt)
  const farm=/ферм|урожай/i.test(prompt)
  const steps:[string,string,number][]=farm?
    [['Подготовить грядки','wheat_seeds',4],['Первый урожай','wheat',6],['Испечь хлеб','bread',2]]:
    space?[['Корпус ракеты','iron_ingot',8],['Проводка','redstone',6],['Проверить компас','compass',1]]:
    [['Верстак','crafting_table',1],['Каменный век','cobblestone',8],['Плавильня','furnace',1],['Запас железа','iron_ingot',4]]
  const chapter=newChapter(1)
  chapter.title=space?'Подготовка к полёту':farm?'Первый урожай':'Начало пути'
  steps.forEach(([title,item,count],i)=>{
    const q=newQuest(100+i*160,140)
    q.title=titles[i]||title
    q.description='Соберите minecraft:'+item+' × '+count
    q.tasks=[{item:'minecraft:'+item,count}]
    q.rewards=[{item:'xp',count:10*(i+1)}]
    if(i)q.requires=[chapter.quests[i-1].id]
    chapter.quests.push(q)
  })
  return chapter
}
