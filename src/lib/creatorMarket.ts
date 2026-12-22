export type MarketStand={profiles?:string[];ready:boolean;paused:boolean;full:boolean}

export function archiveProfile(deps?:Record<string,string>){
  if(!deps?.minecraft)return
  const loaders=Object.entries(deps).filter(([key])=>key!=='minecraft')
  if(loaders.length>1)return
  return [deps.minecraft,...loaders.flat()].join('-')
}

export function profileTitle(profile:string){
  return 'Minecraft '+profile.replace(/-(forge|neoforge|fabric-loader|quilt-loader)-/,(_,loader:string)=>
    ' · '+({forge:'Forge',neoforge:'NeoForge','fabric-loader':'Fabric','quilt-loader':'Quilt'}[loader]??loader)+' ')
}

export function unsupportedProfile(profile?:string,stand?:MarketStand){
  return !!(profile&&stand?.profiles&&!stand.profiles.includes(profile))
}

export function archiveDependencyProblem(review?:{dependencies?:Record<string,string>;files:{path:string}[]}){
  if(review?.dependencies?.minecraft!=='1.20.1'||!review.dependencies.forge)return
  const paths=review.files.map(f=>f.path.toLowerCase())
  if(paths.includes('mods/medieval-1.20.1-2.0.6.jar')&&!paths.some(p=>/^mods\/cloth[-_]config.*\.jar$/.test(p))){
    return 'Medieval 2.0.6 требует Cloth Config API для Forge 1.20.1. Верните библиотеку в архив или установите её через ремонт, затем пересоберите архив.'
  }
}

export function publicationError(message:string,profile?:string){
  if(/нет образа для этой версии|не поддерживает эту версию/i.test(message)){
    return 'Стенд пока не поддерживает '+(profile?profileTitle(profile):'эту версию игры или загрузчика')+
      '. Архив сохранён. Когда нужная версия появится, продолжите отправку без повторной упаковки.'
  }
  if(/500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout/i.test(message)){
    return 'Сервис публикации временно недоступен. Архив сохранён. Нажмите «Загрузить или продолжить» позже. Уже принятые части проверятся автоматически.'
  }
  return message
}

export function canRepairPack(message:string){
  return !/стенд|очеред|хранилище|нет образа|сервис публикации/i.test(message)
    && /classnotfound|noclassdeffound|exception|minecraft|запуск|зависим|вылет|требует мод|игра закрылась|mixin|дубликаты модов|несовместимая версия java/i.test(message)
}
