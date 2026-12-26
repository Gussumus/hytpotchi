import { useState,useEffect } from 'react'
import { Crown,Shirt,Palette,Sparkles,Box,ShoppingBag } from 'lucide-react'
import { activeAccount,useStore } from '../store'
import { scenes } from '../lib/localArt'
import './Shop.css'
import { Cosmetics } from './Cosmetics'
import { Plus } from './Plus'
import { SeasonPanel } from '../components/Season'

import { profileSocial,type ProfileSocial,type WallAction } from '../lib/profileSocial'
import type {Account} from '../lib/types'

const tabs=[['Косметика',Shirt],['Plus',Crown],['Темы',Palette],['Оформление',Sparkles],['3D-заказы',Box]] as const
function ProfileShop({account}:{account:Account}){
  const nick=account.hytpotchi||account.username
  const [data,set]=useState<ProfileSocial>()
  const [busy,work]=useState(false)
  const [error,warn]=useState('')
  async function run(action:WallAction){
    work(true)
    try{
      const result=await profileSocial(account,nick,action)
      if(!result.season)throw Error('Магазин профиля пока недоступен')
      set(result);warn('');return true
    }catch(e){warn((e as Error).message);return false}
    finally{work(false)}
  }
  useEffect(()=>{void run({action:'list'})},[account.id,nick])
  return <section className="pcard hc-profile">
    {error&&<div className="pc-note">{error} <button className="btn ghost sm" onClick={()=>void run({action:'list'})}>Обновить</button></div>}
    {data?<SeasonPanel tab="Магазин" data={data} busy={busy} run={run} nick={nick}/>:busy&&<span className="spinner"/>}
  </section>
}

export function Shop(){
  const account=useStore(activeAccount)
  const screen=useStore(s=>s.screen)
  const navigate=useStore(s=>s.setScreen)
  const [index,select]=useState(0)
  const tab=screen==='plus'?1:index
  const signed=account&&(account.kind!=='microsoft'||account.hytpotchi)
  return <div className="screen hc-shop" data-store={tab} style={{'--hc-scene':'url('+scenes[[0,2,1,1,0][tab]].url+')'} as React.CSSProperties}>
    <nav className="hc-tabs" aria-label="Разделы магазина">
      <strong><ShoppingBag size={19}/> Магазин</strong>
      {tabs.map(([label,Icon],i)=><button key={label} aria-pressed={i===tab} onClick={()=>{
        select(i===1?0:i)
        if((i===1)!==(screen==='plus'))navigate(i===1?'plus':'cosmetics')
      }}><Icon size={16}/>{label}</button>)}
    </nav>
    {tab===1?<Plus/>:!signed?<Cosmetics/>:tab===3?<ProfileShop key={account.id} account={account}/>:
      <Cosmetics key={tab} section={tab===2?'themes':tab===4?'orders':'items'}/>}
  </div>
}
