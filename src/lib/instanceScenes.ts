import { scenes } from './localArt'
import { dealCovers } from './coverDeck'
import harbor from '../assets/profile/harbor.jpg'
import mushroom from '../assets/profile/mushroom.jpg'
import oasis from '../assets/profile/oasis.jpg'
import orbitals from '../assets/profile/orbitals.jpg'
import sakura from '../assets/profile/sakura.jpg'
import summit from '../assets/profile/summit.jpg'

// Draw once per palette. Each panorama uses a separate seed for the skyline.
function panorama(seed:number, palette:string) {
  const [sky,haze,sun,far,mid,near] = palette.split(' ').map(c=>'#'+c)
  let state=seed*719
  const rand=()=>((state=Math.imul(1664525,state)+1013904223>>>0)/4294967296)
  const x=235+Math.floor(rand()*200), y=68+Math.floor(rand()*31)
  const disk=16+Math.floor(rand()*19)
  let art=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 200" width="1536" height="600" shape-rendering="crispEdges">
    <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="${haze}"/></linearGradient>
    <linearGradient id="water" x2="0" y2="1"><stop stop-color="${mid}"/><stop offset="1" stop-color="${near}"/></linearGradient></defs>
    <path fill="url(#sky)" d="M0 0H512V150H0Z"/>`
  for(let i=0;i<62;i++)art+=`<rect x="${Math.floor(rand()*512)}" y="${Math.floor(rand()*72)}" width="1" height="1" fill="${sun}" opacity=".65"/>`
  for(const r of [disk+19,disk+9,disk])art+=`<circle cx="${x}" cy="${y}" r="${r}" fill="${sun}" opacity="${r===disk?1:0.11}"/>`
  for(let i=0;i<26;i++)art+=`<path fill="${sun}" opacity=".24" d="M${Math.floor(rand()*512)} ${Math.floor(rand()*85)+20}h${Math.floor(rand()*70)+12}v2h-18v2h-28Z"/>`
  for(const [layer,color] of [far,mid,near].entries()){
    let d='M0 156',trees=''
    const phase=rand()*6
    let noise=0
    for(let i=0;i<=512;i+=2){
      noise=noise*.91+rand()*5-2.5
      const ridge=140-Math.abs(i-x)*.18-(2-layer)*16+Math.sin(i/34+phase)*12+noise
      const h=Math.round(Math.min(151,ridge+(layer===2?18:0)))
      d+='H'+i+'V'+h
      if(layer>0&&rand()<.36&&Math.abs(i-x)>58){
        const t=Math.floor((4+rand()*12)*(layer===2?2:1))
        trees+=`M${i} ${h-t}l${t/5} ${t+4}h-${2*t/5}Z`
      }
    }
    art+=`<path fill="${color}" d="${d}V156H0Z ${trees}"/>`
  }
  art+='<path fill="url(#water)" d="M0 151H512V200H0Z"/>'
  for(let i=0;i<155;i++){
    const px=Math.floor(rand()*512),py=Math.floor(rand()*49)
    art+=`<path stroke="${Math.abs(px-x)<24+py*.6?sun:haze}" opacity="${Math.abs(px-x)<35?.76:.23}" d="M${px} ${151+py}h${Math.floor(rand()*19)+2}"/>`
  }
  art+=`<path fill="${near}" d="M0 133L145 154L65 161L184 176L29 189H0ZM512 140L421 159L501 168L390 193H512Z"/></svg>`
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(art)
}

const palettes=[
  ['Лавандовый вечер','302150 f9aacb fff1cb a56b9f 604678 201d3c'],
  ['Синий час','0a1746 5caaff c3efff 437ccb 264b8b 101934'],
  ['Осенний лес','87363b ffce75 fffad2 d97a41 943b2b 321e29'],
  ['Ледяная бухта','254865 b5f3ff ffffea 79b9cc 387091 102539'],
  ['Бирюзовый берег','03283d 50ffcd e2ffeb 32adad 14676d 052334'],
  ['Багровая луна','250d29 eb425a ffd595 9d2456 511d42 1c1028'],
  ['Золотая дымка','246486 ffd696 fff6cf 858d87 465769 152532'],
  ['Аметист','201343 c786ff ffdffe 9150cd 572891 1e1645'],
  ['Розовый рассвет','60568d ffb593 fff9e1 dd807e 82496d 30243e'],
  ['Хвойный край','10414b dced98 fffacf 709f6f 276356 0d302f'],
  ['Полярная ночь','070d26 447993 c7fcff 305077 223657 070f21'],
  ['Огни заката','422757 ff8047 ffe18e c84d55 74254b 241834'],
]

export const instanceScenes=[
  ...scenes,
  {id:'harbor',name:'Гавань',url:harbor},{id:'mushroom',name:'Грибной лес',url:mushroom},
  {id:'oasis',name:'Оазис',url:oasis},{id:'orbitals',name:'Орбита',url:orbitals},
  {id:'sakura',name:'Сакура',url:sakura},{id:'summit',name:'Вершины',url:summit},
  ...palettes.map(([name,colors],i)=>({id:'horizon-'+i,name,url:panorama(i+1,colors)})),
]
const storageKey='hyt.instance-scenes.v1'
let assignments=new Map<string,string>()
export function assignInstanceScenes(ids:string[]){
  if(!ids.length)return
  try{
    const raw=localStorage.getItem(storageKey)
    if(raw)assignments=new Map(JSON.parse(raw))
  }catch{ /* Keep the in-memory deck when local storage is unavailable. */ }
  assignments=dealCovers(ids,instanceScenes.map(scene=>scene.id),assignments)
  try{
    const value=JSON.stringify([...assignments])
    if(localStorage.getItem(storageKey)!==value)localStorage.setItem(storageKey,value)
  }catch{ /* Session only. */ }
}
export function automaticScene(id:string){
  return instanceScenes.find(scene=>scene.id===assignments.get(id))??instanceScenes[0]
}
