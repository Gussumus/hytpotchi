export type Award={id:string;kind:'badge'|'title';name:string;color:string;icon:string}
export function createAward(value:unknown,existing:Award[]):Award{
  const v=value as Award
  const name=typeof v?.name==='string'?v.name.trim():''
  if(!name||name.length>36||!['badge','title'].includes(v.kind)||!/^#[0-9a-f]{6}$/i.test(v.color))throw Error('Проверьте название и цвет')
  if(existing.some(x=>x.kind===v.kind&&x.name.toLowerCase()===name.toLowerCase()))throw Error('Такое название уже есть')
  const icon=v.kind==='badge'?v.icon:''
  if(v.kind==='badge'&&!['✦','♛','⚡','◆','✿','☾','♜','★'].includes(icon)){
    if(typeof icon!=='string'||icon.length>9000||!/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(icon))throw Error('Проверьте значок')
    const raw=atob(icon.split(',')[1])
    if(!raw.startsWith('RIFF')||raw.slice(8,12)!=='WEBP')throw Error('Повреждённая картинка')
  }
  if(existing.length>=100)throw Error('В каталоге уже 100 наград')
  return {id:'award-'+crypto.randomUUID(),kind:v.kind,name,color:v.color,icon}
}
export function awardsFor(list:Award[],owned:string[],revoked?:Record<string,number>){
  return list.filter(x=>owned.includes(x.id)).map(x=>({...x,id:x.id+'-'+(revoked?.[x.id]??0)}))
}
export const gradients={mint:['#52efbf','#a4daff'],sun:['#ffce68','#ff849f'],iris:['#c69bff','#7ad7ff']}
export const plusMotions={fireflies:'Светлячки',prism:'Призма'}
