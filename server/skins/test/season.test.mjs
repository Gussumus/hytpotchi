import test from 'node:test'
import assert from 'node:assert/strict'
import { calendar,login,act,play,rewards,dayMs } from '../src/season.ts'
import { social,checkIn,recordGame } from '../src/profile-social.ts'

test('weekly streak, daily reset and expiry',()=>{
  const now=Date.UTC(2026,5,1)
  const s=calendar(now)
  for(let i=0;i<7;i++){calendar(now+i*dayMs,s);login(s);login(s)}
  assert.equal(s.balance,80)
  assert.equal(s.days,7)
  const end=now+7*dayMs+60000
  calendar(end,s)
  play(s,end-3660000,end)
  assert.equal(s.weekly,60000)
  assert.equal(s.today,60000)
  assert.deepEqual(s.badges,['2026-06'])
  calendar(now+8*dayMs,s)
  login(s)
  assert.equal(s.streak,1)
  calendar(Date.UTC(2026,6,1),s)
  assert.equal(s.monthly,0)
  assert.equal(s.badges.length,1)
})
test('quests, shop and ownership',()=>{
  const s=calendar(Date.now())
  const b={action:'claim',reward:rewards(s).quests[0].id}
  assert.ok(act(s,b))
  s.today=600000
  assert.equal(act(s,b),undefined)
  assert.ok(act(s,b))
  assert.equal(s.balance,5)
  assert.ok(act(s,{action:'buy',item:'tide'}))
  assert.ok(act(s,{action:'wear',item:'tide'}))
  s.balance=20
  assert.equal(act(s,{action:'buy',item:'tide'}),undefined)
  act(s,{action:'wear',item:'tide'})
  assert.equal(s.look.frame,'tide')
  assert.equal(s.balance,0)
})
test('profile permissions and rankings',async()=>{
  const user={id:'a',nick:'Alex'}
  const map=new Map([['acc:a',user]])
  const db={get:k=>structuredClone(map.get(k)),put:(k,v)=>map.set(k,v),delete:k=>map.delete(k),list:({prefix})=>new Map([...map].filter(([k])=>k.startsWith(prefix)))}
  const now=Date.now()
  await checkIn(db,'a',now)
  await recordGame(db,'a',{since:now-3600000,instance:'game'},now)
  const call=(action,body={},me=user)=>social(db,me,user,false,{action,...body},now)
  const other={id:'b'}
  assert.equal((await call('rank',{listed:true},other)).status,403)
  assert.equal((await (await call('list',{},other)).json()).season,undefined)
  assert.deepEqual((await (await call('rank',{listed:true})).json()).leaders,[{nick:'Alex',xp:60}])
  assert.deepEqual((await (await call('rank',{listed:false})).json()).leaders,[])
  const reward=rewards(map.get('season:a')).quests[0].id
  assert.equal((await call('claim',{reward:'unknown'})).status,400)
  assert.equal((await call('claim',{reward})).status,200)
  assert.equal((await call('claim',{reward})).status,400)
})
