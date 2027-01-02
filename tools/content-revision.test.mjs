import test from 'node:test'
import assert from 'node:assert/strict'
import {contentSettled, latestScan, watchContent} from '../src/lib/contentRevision.ts'

test('optimization, rollback and related writes invalidate the active scan',async()=>{
  let count=3, rows
  const scan=latestScan(async()=>Array.from({length:count},(_,id)=>({id,size:10})),r=>{rows=r},assert.fail)
  const off=watchContent(id=>{if(id==='test')void scan.run()})
  try {
    await scan.run()
    assert.equal(rows.length,3)
    for(const command of ['speedup_apply','speedup_undo','shaders_apply','shaders_undo','drop_import','mod_updates_apply','studio_version_restore']){
      count=count===3?8:3
      contentSettled(command,{instanceId:'test'})
      await Promise.resolve()
      assert.equal(rows.length,count)
      assert.equal(rows.reduce((n,r)=>n+r.size,0),count*10)
      assert.equal(rows.some(r=>r.id===7),count===8)
    }
  }finally{off()}
})

test('a late result cannot overwrite a fresh scan',async()=>{
  const pending=[],commits=[]
  const scan=latestScan(()=>new Promise(resolve=>pending.push(resolve)),v=>commits.push(v),assert.fail)
  const old=scan.run(),fresh=scan.run()
  pending[1](8)
  await fresh
  pending[0](3)
  await old
  assert.deepEqual(commits,[8])
})
