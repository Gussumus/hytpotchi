import { test } from 'node:test'
import assert from 'node:assert/strict'
import { modelUpload } from '../src/lib/modelUpload.ts'
import { prepareModel } from '../server/skins/src/cosmetics-custom.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const other = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const mesh = {format:1,textures:['tex20.png'],groups:[{texture:0,v:[0,0,0,0,0,0,0,-1,1,1,1,2,0,0,1,0,0,0,-1,1,1,1,0,-2,0,0,1,0,0,-1,1,1,1],i:[0,1,2]}]}
const parts = ['left','right'].map(side=>({bone:'head',mesh:'cosmetics/orb/m2-'+side+'.json'}))
const body = {id:'test_orb',name:'Сфера',price:0,slot:'float'}
test('resave on desktop retains distinct PNGs and passes the real model validator', async()=>{
  const payload = await modelUpload(parts,async path=>({mesh,textures:['data:image/png;base64,'+(path.includes('left')?png:other)]}))
  assert.equal(payload.files['tex0.png'],png)
  assert.equal(payload.files['tex1.png'],other)
  const {model,files}=prepareModel({...body,...payload},undefined,'Demo')
  assert.deepEqual(Buffer.from(files.get('tex10.png')),Buffer.from(png,'base64'))
  assert.deepEqual(Buffer.from(files.get('tex11.png')),Buffer.from(other,'base64'))
  const updated=prepareModel({...body,...payload,name:'Сфера 2',price:100},model,'Demo')
  assert.equal(updated.model.rev,2)
  assert.deepEqual(JSON.parse(updated.files.get('m2-right.json')).textures,['tex21.png'])
})
test('browser loads actual PNG bytes and deduplicates shared textures',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(Buffer.from(png,'base64')))
  const payload=await modelUpload(parts,async()=>({mesh,textures:['/server/skins/assets/cosmetics/orb/tex20.png']}))
  assert.equal(payload.files['tex0.png'],png)
  assert.equal(payload.files['tex1.png'],undefined)
  prepareModel({...body,...payload},undefined,'Demo')
})
test('asset URLs and malformed image data cannot be sent as base64',async()=>{
  for(const url of ['http://asset.localhost/tex0.png','data:image/png;base64,invalid']){
    await assert.rejects(modelUpload(parts,async()=>({mesh,textures:[url]})),/PNG/)
  }
})

test('client rejects the ninth texture before upload',async()=>{
  const many=Array.from({length:9},(_,i)=>'data:image/png;base64,'+png+i)
  await assert.rejects(modelUpload(
    many.map((_,i)=>({bone:'head',mesh:'cosmetics/orb/m2-'+i+'.json'})),
    async path=>({mesh, textures:[many[Number(path.match(/m2-(\d+)/)?.[1]??0)]]}),
  ),/текстур/)
})
