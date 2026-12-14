import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=new URL('../site/hosting/net.js',import.meta.url)
test('order fallback preserves the checkout key and never replays legacy orders',{skip:!existsSync(source)},async()=>{
 const calls=[]
 const context={window:{},setTimeout,clearTimeout,AbortController,fetch:async(url,options)=>{
   calls.push({url,body:options.body})
   if(calls.length===1)throw Error('response lost')
   return new Response('{}',{headers:{'x-hytpotchi-proxy':'1'}})
 }}
 runInNewContext(readFileSync(source,'utf8'),context)
 const order=attempt=>context.window.hytNet.request('/api/shop/order',{
   method:'POST',body:JSON.stringify({nick:'Test',item:'sample',attempt})
 },{once:true})
 await assert.rejects(order(),/response lost/)
 assert.equal(calls.length,1)
 calls.length=0
 await order(crypto.randomUUID())
 assert.equal(calls.length,2)
 assert.equal(calls[0].body,calls[1].body)
 assert.notEqual(calls[0].url,calls[1].url)
})
