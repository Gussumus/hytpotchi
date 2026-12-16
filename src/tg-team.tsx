import { createRoot } from 'react-dom/client'
import { Admin } from './screens/Admin'
import { Toasts } from './components/Toasts'
import { useStore } from './store'
import { api } from './lib/ipc'
import '@fontsource-variable/manrope'
import './styles.css'
import './styles-v2.css'
import './styles-v3.css'
import './styles-motion.css'
import './styles-appearance.css'
import './styles-friends.css'
import './styles-shop.css'
import './styles-admin.css'
import './styles-ux.css'
import './styles-profile.css'
import './styles-redesign.css'
import './styles-studio.css'
import './tg-team.css'

const root = createRoot(document.getElementById('root')!)
const tg = (window as Window & {Telegram?:{WebApp:{ready():void;expand():void;initData:string}}}).Telegram?.WebApp
let key = ''
async function post<T>(path:string, body:unknown):Promise<T>{
  const res = await fetch(path,{method:'POST',redirect:'error',cache:'no-store',
    headers:{'content-type':'application/json',...(key?{'x-hyt-team':key}:{})},body:JSON.stringify(body)})
  const data = await res.json()
  if(!res.ok) throw new Error(data.error || 'Ошибка '+res.status)
  return data
}
async function get(path:string){
  const res=await fetch(path)
  if(!res.ok)throw new Error('Не удалось загрузить данные')
  return res.json()
}
async function start(){
  tg?.ready()
  tg?.expand()
  if(!tg?.initData)throw new Error('Откройте кабинет через Telegram')
  const {session,nick}=await post<{session:string;nick:string}>('/api/tg/team',{initData:tg.initData})
  key=session
  api.adminCall=(_id,action,body={})=>post('/api/admin/'+action,body)
  api.creator=body=>post('/api/creator',body)
  api.cosmeticsAdmin=(_id,nick,grant,revoke)=>post('/api/admin/cosmetics',{nick,grant,revoke})
  api.cosmeticsCatalog=()=>get('/api/cosmetics/catalog?retired=1')
  api.cosmeticsGet=()=>get('/api/cosmetics/'+encodeURIComponent(nick))
  api.cosmeticsMesh=async path=>{
    const url=new URL('/'+path.replace(/^\//,''),location.origin)
    if(url.origin!==location.origin||!url.pathname.startsWith('/cosmetics/'))throw new Error('Неверный путь модели')
    const mesh=await get(url.href)
    const textures=await Promise.all(mesh.textures.map(async (file:string)=>{
      const target=new URL(file,url)
      if(target.origin!==url.origin||!target.pathname.startsWith('/cosmetics/'))throw new Error('Неверный путь текстуры')
      const res=await fetch(target)
      if(!res.ok)throw new Error('Нет текстуры '+file)
      const blob=await res.blob()
      return new Promise<string>((resolve,reject)=>{
        const reader=new FileReader()
        reader.onload=()=>resolve(String(reader.result))
        reader.onerror=()=>reject(reader.error)
        reader.readAsDataURL(blob)
      })
    }))
    return {mesh,textures}
  }
  api.modpackInfos=ids=>Promise.all(ids.map(async id=>{
    const p=await get('https://api.modrinth.com/v2/project/'+encodeURIComponent(id))
    if(p.project_type!=='modpack')throw new Error('Нужна сборка Modrinth')
    return {projectId:p.id,title:p.title,description:p.description,icon:p.icon_url||''}
  }))
  useStore.setState({screen:'admin',accounts:[{id:'tg',username:nick,uuid:'',active:true,kind:'hytpotchi',skinUrl:null}]})
  await useStore.getState().checkAdmin()
  if(!useStore.getState().admin)throw new Error('Не удалось загрузить права. Откройте кабинет заново.')
  root.render(<><div className="tgbar"><a href="/tg/app?player">Серверы и мои заявки</a><button onClick={()=>location.reload()}>Обновить</button></div><Admin/><Toasts/></>)
}
start().catch(e=>root.render(<main className="tgbar">{String(e.message)} <a href="/tg/app?player">Кабинет игрока</a></main>))
