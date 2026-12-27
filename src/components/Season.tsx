import { useWallet,Coin } from './Wallet'
import { activeAccount,useStore } from '../store'
import { useRef, useState } from 'react'
import { Award, Check, Flame, Sparkles, Trophy, Orbit } from 'lucide-react'
import { giftItems,frameClass } from '../../server/skins/src/profile-custom'
import { tones, rewards, type Look } from '../../server/skins/src/season'
import type { ProfileSocial, WallAction } from '../lib/profileSocial'
import { profileBackdrop } from '../lib/profileBackdrops'
import { scenes } from '../lib/localArt'
import './Season.css'
import './ProfileShop.css'
import { PublicAvatar } from './PublicAvatar'

type Props={data:ProfileSocial;run:(a:WallAction)=>Promise<boolean>;busy:boolean;tab:string;nick:string}
export function Collection({data}:{data:ProfileSocial}){
  if(!data.badges?.length&&!data.collection?.length)return null
  return <section className="pc-shelf"><h4><Award size={16}/> Коллекция профиля</h4><div>
    {data.badges?.map(m=><article className="sz-medal" key={m}><Award/>Звёздные выходные <small>{m}</small></article>)}
    {giftItems.filter(i=>data.collection?.includes(i.id)).map(i=><article key={i.id} className={'sz-token sz-'+i.id}><Orbit size={18}/>{i.name}</article>)}
  </div></section>
}
export function SeasonPanel({data,run,busy,tab,nick}:Props){
  const viewer=useStore(activeAccount)
  const wallet=useWallet(tab==='Магазин'?viewer?.id:undefined)
  const [sort,setSort]=useState(false)
  const [preview,peek]=useState<Partial<Pick<Look,'frame'|'back'|'fx'>>>({})
  const [category,filter]=useState('all')
  const stage=useRef<HTMLDivElement>(null)

  const [color,tint]=useState(data.look?.color??'')
  const s=data.season
  if(tab==='Рейтинг')return <section className="sz">
    <div className="sz-row"><h4><Trophy size={17}/> Лучшие игроки · топ 50</h4>
    <button className="btn ghost sm" onClick={()=>setSort(!sort)}>По {sort?'уровню':'времени'} ⇅</button></div>
    {s&&<label><input type="checkbox" checked={s.listed} disabled={busy} onChange={e=>void run({action:'rank',listed:e.target.checked})}/> Показывать мой ник, уровень и время игры в рейтинге</label>}
    <small>1 XP за минуту игры · 120 XP за уровень</small>
    {data.leaders?.length===0&&<p>Пока никто не участвует. Станьте первым!</p>}
    {data.leaders?.slice().sort((a,b)=>sort?Math.floor(b.xp/120)-Math.floor(a.xp/120)||a.nick.localeCompare(b.nick):b.xp-a.xp).map(({nick:n,xp},i)=>
      <div key={n} className={'sz-rank '+(i<3?'podium':'')}><b>{i+1}</b><strong>{n}{nick===n?' · Вы':''}</strong><span>{Math.floor(xp/60)} ч {xp%60} мин</span><b>Ур. {1+Math.floor(xp/120)}</b></div>)}
  </section>
  if(!s)return null
  const balance=<b className="sz-stars">★ {s.balance}</b>
  if(tab==='Магазин'){
    const shop=giftItems.filter(i=>'cost' in i||s.owned.includes(i.id))
    const selected=shop.filter(x=>preview[x.kind]===x.id)
    const look:Look={...s.look,...preview}
    const visible=shop.filter(x=>category==='all'||(category==='mine'?s.owned.includes(x.id):category===x.kind))
    function clearSlot(kind:keyof typeof preview){
      peek(old=>{const next={...old};delete next[kind];return next})
    }
    return <section className="sz">
      <div className="sz-row"><h4><Sparkles size={16}/> Студия профиля</h4>{wallet.panel}{balance}</div>
      <div ref={stage} className={'sz-preview sz-'+look.back+' sz-'+look.fx} style={{backgroundImage:'url('+profileBackdrop(look.back)+')'}}>
        <div className={'pc-portrait pc-'+(frameClass(look.frame)||'none')}><span className="pc-face"><PublicAvatar nick={nick}>{nick[0]}</PublicAvatar></span></div>
        <div><strong style={{color:color||'white'}}>{nick}</strong><div>{selected.map(x=>x.name).join(' · ')}</div></div>
        {selected.length>0&&<button className="btn ghost sm" onClick={()=>peek({})}>Сбросить примерку</button>}
      </div>
      <div className="sz-row sz-edit">
        <div>{tones.map((c,i)=><button key={c} title={c||'Стандартный цвет'} aria-pressed={color===c} style={{background:c||'var(--glass)'}} onClick={()=>tint(c)}>{color===c?<Check size={14}/>:!i?'А':''}</button>)}</div>

        <button className="btn primary sm" disabled={busy||color===s.look.color} onClick={()=>void run({action:'style',color})}>Сохранить</button>
      </div>
      <small>Цвет ника виден всем. Звёзды можно заработать за задания и входы.</small>
      <div className="profile-filters">{Object.entries({all:'Все',frame:'Рамки',back:'Фоны',fx:'Эффекты',mine:'Мои'}).map(([key,title])=>
        <button key={key} className="btn ghost sm" aria-pressed={category===key} onClick={()=>filter(key)}>{title}</button>)}</div>
      {!visible.length&&<p>Здесь появятся купленные и подаренные предметы.</p>}
      <div className="sz-items">{visible.map((x,i)=>{
        const cost='cost' in x?x.cost:0
        const owned=s.owned.includes(x.id),active=s.look[x.kind]===x.id
        return <article key={x.id} className={preview[x.kind]===x.id?'chosen':''}>
          <button aria-label={'Примерить · '+x.name} className={'sz-art sz-'+x.id} style={{backgroundImage:'url('+profileBackdrop(x.id,i%3)+')'}} onClick={()=>{
            if(preview[x.kind]===x.id)clearSlot(x.kind)
            else peek(old=>({...old,[x.kind]:x.id}))
            stage.current?.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
          }}>
            {x.kind==='frame'&&<span className={'pc-portrait pc-'+frameClass(x.id)}><span className="pc-face">{nick[0]}</span></span>}
            <small>{preview[x.kind]===x.id?'Отменить':active?'Надето':'Примерить'}</small>
          </button>
          <div><small>{{frame:'Рамка',back:'Фон',fx:'Эффект'}[x.kind]}</small><strong>{x.name}</strong></div>
          {!owned&&<button className="btn primary sm" disabled={busy} onClick={async()=>{
            if(await run({action:'buyHC',item:x.id,price:cost})){
              window.dispatchEvent(new Event('wallet-change'))
            }
          }}><Coin/> Купить за {cost} HC</button>}
          <button className="btn ghost sm" disabled={busy||!owned&&s.balance<cost} onClick={async()=>{if(await run({action:owned?'wear':'buy',item:x.id})&&owned)clearSlot(x.kind)}}>{active?'Снять':owned?'Применить':'Купить · ★ '+cost}</button>
        </article>
      })}</div>
    </section>
  }
  const {quests}=rewards(s)
  function claim(r:typeof quests[number]){
    const taken=s!.claimed.includes(r.id)
    return <button className={'btn sm '+(taken||r.value<r.goal?'ghost':'primary')} title={taken?'Получено':'Забрать звёзды'} disabled={busy||taken||r.value<r.goal} onClick={()=>void run({action:'claim',reward:r.id})}>{taken?<Check size={14}/>:null}★ {r.amount}</button>
  }
  return <section className="sz">
    <div className="sz-hero" style={{backgroundImage:'linear-gradient(90deg,#061c22f5,#061c2233),url('+scenes[1].url+')'}}>
      <div><b>АКТИВНОСТЬ · {s.month}</b><h2>Задания</h2>{Math.floor(s.monthly/60000)} мин в игре за месяц</div>{balance}
    </div>
    <div className="sz-row"><h4><Flame size={17}/> Входы подряд · {s.streak}</h4>
      <div className="sz-days">{Array.from({length:7},(_,i)=><b key={i} className={i<((s.streak-1)%7)+1?'lit':''}>{i===6?'★50':i+1}</b>)}</div></div>
    <small>+5 ★ за вход каждый день, +50 ★ вместо 5 за каждый седьмой подряд. Начисляются автоматически.</small>
    <div className="sz-quests">{quests.map((q,i)=><article key={q.id}>
      <div><small>{i<2?'Сегодня':'На неделе'} · {Math.min(q.goal,q.value)}/{q.goal} {i===2?'дн.':'мин'}</small><strong>{q.name}</strong><progress value={q.value} max={q.goal}/></div>{claim(q)}
    </article>)}</div>
    <article className="sz-medal"><Award/><div><strong>Звёздные выходные · {s.month}</strong><small>{s.badges.includes(s.month)?'Редкий значок в коллекции':Math.floor(s.weekend/60000)+'/60 минут игры по субботам и воскресеньям за месяц'}</small></div></article>
    <small>Сброс в 00:00 UTC. Неделя начинается в понедельник. Заберите награды до сброса.</small>
  </section>
}
