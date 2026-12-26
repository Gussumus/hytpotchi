import test from 'node:test'
import assert from 'node:assert/strict'
import {changeWallet,coinHistory} from '../src/wallet.ts'
import {Orders} from '../src/orders.ts'
import {social} from '../src/profile-social.ts'

function setup(){
  const data=new Map()
  const db={put:(k,v)=>data.set(k,structuredClone(v)),get:k=>structuredClone(data.get(k))}
  const change=(action,body={})=>changeWallet(db,{uid:'alice',action,...body})
  return {change,db}
}
test('wallet rejects invalid prices, isolates accounts and serializes pending delivery',async()=>{
  const {change}=setup()
  const bill={id:'a',sum:100,item:'coins'}
  for(const sum of [0,-5,Infinity,1.5])assert.ok((await change('credit',{...bill,sum})).error)
  await change('credit',bill)
  assert.equal((await change('credit',bill)).balance,100)
  assert.equal((await change('read',{uid:'bob'})).balance,0)
  const order={id:'b',sum:65,item:'hat',reserve:true,attempt:'n1'}
  assert.equal((await change('spend',order)).balance,35)
  assert.ok((await change('spend',{...order,id:'c',sum:1,attempt:'n2'})).error)
  await change('finish',{id:'b'})
  assert.equal((await change('spend',{...order,id:'d'})).balance,35)
  assert.ok((await change('spend',{...order,id:'d',attempt:'n3'})).error)
  assert.equal((await change('reverse',order)).balance,100)
  assert.equal((await change('reverse',order)).balance,100)
})
test('model payment and cancellation restore coins once',async()=>{
  const {change,db}=setup()
  const orders=new Orders(db,Date.now)
  const id='abc123'
  db.put('order:'+id,{id,userId:'alice',price:100,paid:0,status:'priced',edits:0})
  await change('credit',{id:'test',sum:150,item:'coins'})
  await assert.rejects(orders.pay('alice',id,1))
  assert.equal((await orders.pay('alice',id,100)).status,'work')
  await assert.rejects(orders.pay('alice',id,100))
  assert.equal((await change('read')).balance,50)
  await orders.cancel('alice',id)
  assert.equal((await change('read')).balance,150)
})
test('wallet history covers all entries beyond the recent list and stays stable',async()=>{
  const {db,change}=setup()
  for(let n=1;n<=64;n++)await change('credit',{id:String(n),sum:1,item:'coins'})
  const p=await coinHistory(db,'alice')
  await change('credit',{id:'65',sum:1,item:'coins'})
  const q=await coinHistory(db,'alice',p.next)
  const last=await coinHistory(db,'alice',q.next)
  assert.deepEqual([...p.rows,...q.rows,...last.rows].map(x=>x.balance),Array.from({length:64},(_,i)=>64-i))
  assert.equal(last.next,null)
  assert.equal((await coinHistory(db)).total,65)
})
test('profile purchases use server price and reject repeats',async()=>{
  const {change,db}=setup()
  const u={id:'alice',nick:'Alice'}
  const buy=price=>social(db,u,u,false,{action:'buyHC',item:'tide',price},Date.now())
  await change('credit',{id:'test',sum:50,item:'coins'})
  assert.equal((await buy(1)).status,400)
  assert.equal((await buy(20)).status,200)
  assert.equal((await buy(20)).status,400)
  assert.equal((await change('read')).balance,30)
})
