import {newChapter,newQuest,readBook,type Chapter,type QuestBook} from './studioQuests.ts'
import {chapterPath,exportChapter} from './ftbQuests.ts'

// Each route has sixteen distinct objectives. The first and last are milestones.
// Only known Minecraft IDs can become goals, even when the outline comes from a model.
const routes = [
 ['Первые шаги', /первые|начал|выжив|старт|first steps|survival/, [
 'crafting_table Верстак в лагере','stick:8 Запас палок','wooden_pickaxe Первая кирка','cobblestone:12 Добыча камня',
 'stone_axe Топор лесника','furnace Походная печь','coal:4 Топливо','torch:16 Свет в пещере',
 'chest Склад припасов','bread:3 Еда в дорогу','leather:3 Выделка кожи','white_bed Ночлег',
 'stone_pickaxe Каменные инструменты','campfire Костёр на привале','ladder:8 Спуск в шахту','shield Надёжная защита']],
 ['Исследование новых биомов',/биом|исслед|лес|природ|ландшафт|biome|exploration/,[
 'compass Курс на север','paper:12 Бумага для карт','map Карта экспедиции','oak_boat Речная переправа',
 'birch_log:8 Берёзовая роща','spruce_sapling Еловая тайга','cactus:3 Колючие дюны','snowball:8 Снежные вершины',
 'lily_pad Тихая заводь','sugar_cane:8 На берегу','kelp:6 Подводный лес','clay_ball:8 Речная глина',
 'vine:3 Лианы','bamboo:6 Бамбуковая чаща','cocoa_beans:3 Вкус джунглей','spyglass Дальний горизонт']],
 ['Тайны подземелий',/пещер|подзем|шахт|руд|cave|underground|dungeon/,[
 'raw_iron:6 Железная жила','iron_ingot:8 Плавка металла','iron_pickaxe Вглубь земли','bucket Подземный источник',
 'raw_copper:8 Медные залежи','lapis_lazuli:8 Синий камень','redstone:12 Красная пыль','gold_ingot:6 Золото глубин',
 'rail:8 Старая штольня','minecart Вагонетка','!cave_spider Опасная паутина','glow_berries Светящиеся ягоды',
 'amethyst_shard:4 Звонкая жеода','obsidian:4 Вулканическое стекло','emerald Горный самоцвет','diamond:3 Сокровище недр']],
 ['Охота на боссов',/босс|охот|битв|боев|монстр|hunt|boss/,[
 'bow Охотничий лук','arrow:16 Полный колчан','!zombie:4 Ночной дозор','!skeleton:3 Дуэль лучников',
 '!spider:3 Восемь глаз','!creeper:2 Тихая угроза','!slime Болотная охота','!drowned На дне реки',
 '!witch Ведьмина хижина','!pillager Патруль','!vindicator Страж особняка','!guardian Хранитель океана',
 '!enderman Странник','!ravager Разоритель','!evoker Заклинатель','!elder_guardian Древний страж']],
 ['Путешествие в Ад',/незер|ад(?:а|у|ом)?(?:\s|$)|nether|нижн/,[
 '@the_nether За порталом','netherrack:32 Багровая порода','quartz:12 Кварцевая жила','glowstone_dust:8 Сияние сводов',
 'soul_sand:8 Долина душ','magma_block:4 Горячая тропа','crimson_stem:6 Багровый лес','warped_stem:6 Искажённый лес',
 '!ghast Небесный призрак','!magma_cube Живая магма','!hoglin Клыки в тумане','nether_bricks:4 Стены крепости',
 'nether_wart:6 Адский нарост','!wither_skeleton Страж крепости','!blaze:3 Огненная схватка','blaze_rod:6 Пламя портала']],
 ['Покорение Энда',/энд|край|края|end\b/,[
 'ender_pearl:8 Жемчужины странников','blaze_powder:8 Огненный порошок','ender_eye:12 Путь к крепости','@the_end За гранью',
 'end_stone:16 Камень Края','glass_bottle:3 Сосуды для дыхания','dragon_breath Дыхание дракона','!ender_dragon Освобождение Края',
 'chorus_fruit:6 Странный плод','chorus_flower Цветок хоруса','popped_chorus_fruit Запечённый хорус','purpur_block:4 Пурпурный город',
 'end_rod Свет в башне','!shulker Страж сокровищ','shulker_shell:2 Панцирь','elytra Крылья Края']],
 ['Легендарное снаряжение',/легенд|снаряж|брон|кузн|gear|equipment/,[
 'brewing_stand Мастерская алхимика','book:3 Первые записи','bookshelf:6 Зал знаний','enchanting_table Стол чар',
 'anvil Наковальня','grindstone Точильный камень','smithing_table Кузница','diamond_pickaxe Алмазная кирка',
 'diamond_boots Шаг героя','diamond_helmet Шлем исследователя','diamond_leggings Надёжные поножи','diamond_chestplate Алмазная защита',
 'ancient_debris:4 Древние обломки','netherite_scrap:4 Очищенный сплав','netherite_ingot Незеритовый слиток','netherite_chestplate Доспех легенды']],
 ['Финальные испытания',/финал|испытан|конец|final|challenge/,[
 'ender_chest Тайник между мирами','shulker_box Походный склад','firework_rocket:32 Высший пилотаж','dragon_head Нос корабля',
 'heart_of_the_sea Морская реликвия','nautilus_shell:8 Раковины','conduit Сила океана','totem_of_undying Второй шанс',
 'golden_apple:3 Запас здоровья','golden_carrot:16 Рацион чемпиона','wither_skeleton_skull:3 Три черепа','!wither Иссушитель',
 'nether_star Звезда глубин','iron_block:9 Основание пирамиды','diamond_block Сокровищница','beacon Маяк победы']],
 ['Ферма и кухня',/ферм|урожай|кухн|готовк/,[
 'wheat_seeds:8 Посевная','stone_hoe Грядки','wheat:12 Жатва','hay_block Сноп сена',
 'carrot:8 Оранжевый урожай','potato:8 Картофельное поле','beetroot:6 Корнеплоды','pumpkin Тыквенная бахча',
 'melon_slice:8 Сочные дольки','egg:4 Курятник','milk_bucket Молочная ферма','sugar:6 Сахарный запас',
 'pumpkin_pie Осенний пирог','beetroot_soup Овощной суп','cookie:8 Какао и печенье','cake Праздничный торт']],
 ['Механизмы',/техн|механ|автомат|инженер|космо|ракет/,[
 'lever Рычаг','stone_button Кнопка','redstone_torch Сигнал','repeater Задержка',
 'piston Толкатель','slime_ball Связующее','sticky_piston Обратный ход','hopper Сортировка',
 'dispenser Раздатчик','dropper Выбрасыватель','observer Датчик','comparator Сравнение',
 'redstone_lamp Освещение','powered_rail Ускорение','daylight_detector Солнечный датчик','redstone_block Энергия завода']],
 ['Алхимия и магия',/магия|магич|алхим|колдов/,[
 'cauldron Котёл','glass:6 Стеклодув','brown_mushroom Грибница','spider_eye Глаз паука',
 'fermented_spider_eye Брожение','rabbit_foot Лапка кролика','magma_cream Огненный крем','pufferfish Иглобрюх',
 'glistering_melon_slice Золотой ломтик','ghast_tear Слеза призрака','phantom_membrane Мембрана','gunpowder:4 Взрывная смесь',
 'experience_bottle Опыт в бутылке','enchanted_book Тайные знания','end_crystal Кристалл','enchanting_table Архимаг']]
] as const

const mobs:Record<string,string>={cave_spider:'пещерный паук',zombie:'зомби',skeleton:'скелет',spider:'паук',creeper:'крипер',slime:'слизень',drowned:'утопленник',witch:'ведьма',pillager:'разбойник',vindicator:'поборник',guardian:'страж',enderman:'эндермен',ravager:'разоритель',evoker:'заклинатель',elder_guardian:'древний страж',ghast:'гаст',magma_cube:'лавовый куб',hoglin:'хоглин',wither_skeleton:'скелет-иссушитель',blaze:'ифрит',ender_dragon:'дракон Края',shulker:'шалкер',wither:'иссушитель'}
const colors=['#62e4b7','#9ed75b','#73befa','#f7a963','#f56d64','#bf98fa','#f6d05f','#70ddd8']

const journal=[
  'На месте старого лагеря остался только знак компаса. Обустройте базу, прежде чем отправляться по следу экспедиции.',
  'Потерянная карта состоит из образцов разных биомов. Начните с компаса и отмечайте места находок.',
  'Под лагерем тянется заброшенная шахта. Возьмите факелы и добудьте материалы для похода.',
  'Ночные патрули перекрыли путь к руинам. Подготовьте оружие для охоты.',
  'Портал ведёт в раскалённую долину. Запишите координаты выхода, пока не отправились на поиски крепости.',
  'Крепость скрыта под землёй. Запаситесь жемчугом и следите, куда полетит око Эндера.',
  'Восстановите мастерскую экспедиции. Для зачарований понадобятся книги, лазурит и опыт.',
  'Осталось вернуть сигнал из затерянного мира. Подготовьте припасы и переносное хранилище.',
  'Лагерю нужен постоянный запас еды. Начните с посевов рядом с водой.',
  'В заброшенном цехе погас свет. Соберите цепь и проверьте, как проходит сигнал.',
  'В лаборатории уцелели записи о редких ингредиентах. Подготовьте место для опытов.',
]

export function questCount(chapters:Chapter[]){
  return chapters.reduce((n,c)=>n+c.quests.length,0)
}

export function campaign(prompt:string,outline:string[]=[]):Chapter[]{
  const requested=prompt.match(/(\d{1,4})\s*(\+)?\s*(?:сюжетных\s+)?(?:квест|задани)/i)
  const total=Math.max(1,Math.min(128,requested?Number(requested[1])+(requested[2]?1:0):112))
  const headings=Array.from(prompt.matchAll(/(?:^|\s)\d{1,2}[.)]\s+([^.!?;\n]{2,62})/g),m=>m[1].trim())
  const n=Math.min(total,8,Math.max(Math.ceil(total/16),Number(prompt.match(/(\d+)\s*глав/i)?.[1])||headings.length||Math.ceil(total/14)))
  const choices=headings.length?headings:outline
  const used=new Set<number>()
  const find=(s:string)=>routes.findIndex(([,re],i)=>!used.has(i)&&re.test(s.toLowerCase()))
  const sequence=Array.from({length:n},(_,i)=>{
    const index=find(choices[i]??'')
    if(index>=0)used.add(index)
    return index
  })
  const preferred=routes.map(([,re],i)=>i>=8&&re.test(prompt.toLowerCase())?i:-1).filter(i=>i>=0)
  const order=[0,...preferred,1,2,3,4,5,6,7,8,9,10]
  const campaignId=crypto.randomUUID()
  return sequence.map((id,i)=>{
    const index=id>=0?id:order.find(k=>!used.has(k))!
    used.add(index)
    const [title,,pool]=routes[index]
    const c=newChapter(i+1)
    c.campaignId=campaignId
    c.title=title
    c.color=colors[i]
    const count=Math.floor(total/n)+(i<total%n?1:0)
    // Keep progression milestones and remove optional errands first.
    const optional=[5,9,10,6,12,1,4,8,13,2,11,14,3,7,0]
    const goals=pool.filter((_,k)=>!optional.slice(0,16-count).includes(k))
    goals.forEach((line,j)=>{
      const [token,...words]=line.split(' ')
      const [key,amount]=token.split(':')
      const kind=key.startsWith('!')?'kill':key.startsWith('@')?'dimension':'item'
      const item=key.replace(/^[!@]/,'')
      const qty=Number(amount||1)
      const row=Math.floor(j/4),col=row%2?3-j%4:j%4
      const q=newQuest(96+col*165,72+row*135)
      q.title=words.join(' ')
      q.tasks=[{item:'minecraft:'+item,kind,count:qty}]
      q.description=kind==='kill'?'Победите противника «'+mobs[item]+'» × '+qty+'.':
        kind==='dimension'?'Пройдите через портал в '+(item==='the_end'?'Край':'Незер')+'.':
        'Соберите '+qty+' шт. для этапа «'+q.title+'». Предмет должен быть в инвентаре.'
      if(!j)q.description=journal[index]+'\n'+q.description
      if(item==='beacon')q.description+='\nЗажгите маяк на открытом месте. Теперь путешественники увидят дорогу домой.'
      if(kind==='item')q.icon='minecraft:'+item
      const last=j===count-1
      q.shape=last?'diamond':kind==='kill'?'square':'circle'
      q.size=last?64:48
      q.rewards=[{kind:'xp',item:'xp',count:(i+1)*10+(last?50:j*2)}]
      if(last||j%3===2)q.rewards.push({kind:'item',item:'minecraft:'+['baked_potato','torch','cooked_beef','gold_ingot','emerald','lapis_lazuli','golden_carrot','diamond'][i],count:last?4:2})
      if(j)q.requires=[c.quests[j-1].id]
      c.quests.push(q)
    })
    return c
  })
}

export function campaignFiles(chapters:Chapter[],offset=0){
  const book:QuestBook={format:1,chapters}
  readBook(JSON.stringify(book))
  return chapters.map((chapter,i)=>({
    path:chapterPath(chapter),
    text:exportChapter(chapter,null,offset+i,chapters[i-1]?.quests.at(-1)?.id)
  }))
}
