export const shop=[
  {id:'luna',kind:'frame',name:'Лунный серп',cost:45},
  {id:'jade',kind:'frame',name:'Нефрит',cost:30},
  {id:'frost',kind:'frame',name:'Ледяные грани',cost:40},
  {id:'blaze',kind:'frame',name:'Пламя',cost:60},
  {id:'circuit',kind:'frame',name:'Импульс',cost:55},
  {id:'pearl',kind:'frame',name:'Жемчуг',cost:35},
  {id:'sakura',kind:'back',name:'Мост сакуры',cost:55},
  {id:'harbor',kind:'back',name:'Неоновая гавань',cost:60},
  {id:'orbitals',kind:'back',name:'За кольцами',cost:65},
  {id:'oasis',kind:'back',name:'Оазис',cost:40},
  {id:'summit',kind:'back',name:'Вершины',cost:45},
  {id:'mushroom',kind:'back',name:'Светящийся лес',cost:55},
  {id:'petals',kind:'fx',name:'Лепестки',cost:40},
  {id:'snowfall',kind:'fx',name:'Снегопад',cost:30},
  {id:'bubbles',kind:'fx',name:'Пузырьки',cost:35},
  {id:'embers',kind:'fx',name:'Угли',cost:45},
  {id:'shimmer',kind:'fx',name:'Блик',cost:25},
  {id:'rainfall',kind:'fx',name:'Ливень',cost:30},
  {id:'tide',kind:'frame',name:'Прилив',cost:20},
  {id:'flare',kind:'frame',name:'Корона солнца',cost:65},
  {id:'polar',kind:'back',name:'Полярная ночь',cost:40},
  {id:'rose',kind:'back',name:'Розовый рассвет',cost:55},
  {id:'rain',kind:'fx',name:'Метеоры',cost:30},
  {id:'veil',kind:'fx',name:'Световые волны',cost:45},
] as const

export const giftItems=[
  ...shop,
  {id:'orbit',name:'Орбита',kind:'frame'},
  {id:'ember',name:'Искры',kind:'frame'},
  {id:'polar-ring',name:'Сияние',kind:'frame'},
] as const
export const frameClass=(id:string)=>id==='polar-ring'?'polar':id
export const defaults={
  title:'',accent:'#55e1ad',ink:'#f0fff9',end:'#83e7ca',surface:'#101b1c',
  gradient:true,round:true,glow:28,position:50,shade:10,
  frame:'custom',fx:'',back:''
}
export type ProfileArt=typeof defaults
export function cleanArt(value:unknown):ProfileArt{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Проверьте оформление')
  const obj=value as Record<string,unknown>
  const art={...defaults}
  for(const k of ['ink','accent','end','surface'] as const){
    const c=obj[k]
    if(typeof c!=='string'||!/^#[0-9a-f]{6}$/i.test(c))throw Error('Проверьте цвет')
    art[k]=c
  }
  for(const k of ['glow','position','shade'] as const){
    const v=obj[k]
    if(typeof v!=='number'||!Number.isFinite(v))throw Error('Проверьте настройки')
    art[k]=Math.max(0,Math.min(k==='shade'?80:100,Math.round(v)))
  }
  for(const k of ['frame','fx','back'] as const){
    const id=obj[k]
    if(id==='custom'&&k==='frame')continue
    if(id!==''&&!giftItems.some(x=>x.kind===k&&x.id===id))throw Error('Неизвестный предмет')
    art[k]=String(id)
  }
  art.title=typeof obj.title==='string'?obj.title.trim().slice(0,48):''

  art.gradient=obj.gradient===true
  art.round=obj.round===true
  return art
}
