import {test} from 'node:test'
import assert from 'node:assert/strict'
import {vpsFiles} from '../src/creatorVps.ts'
import {readFileSync} from 'node:fs'

test('both Workers support redirect:error for authenticated storage and runner requests',()=>{
  for(const path of ['../wrangler.toml','../../creator-check/wrangler.toml']){
    const config=readFileSync(new URL(path,import.meta.url),'utf8')
    assert.match(config,/^compatibility_flags\s*=\s*\[[^\]]*"fetch_redirect_error"/m,path)
  }
})

test('VPS storage keeps authorization private and validates ranges',async t=>{
  const files=vpsFiles('test-key')
  const key='parts/test/'+'a'.repeat(64)
  let count=0
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    count++
    assert.equal(url,'https://hytpotchi.hugitorch.ru/creator-store/'+key)
    assert.equal(opts.headers.get('authorization'),'Bearer test-key')
    assert.equal(opts.redirect,'error')
    if(opts.method==='HEAD')return new Response(null,{status:404})
    if(opts.method==='PUT')return new Response(null,{status:507})
    assert.equal(opts.headers.get('range'),'bytes=3-5')
    return new Response('abc',{status:206,headers:{'content-length':'3'}})
  })
  assert.equal(await files.head(key),null)
  assert.equal((await files.get(key,{range:{offset:3,length:3}})).size,3)
  await assert.rejects(files.put(key,new ArrayBuffer(1)),/места/)
  await assert.rejects(files.head('../'+key),/ключ/)
  assert.equal(count,3)
})
