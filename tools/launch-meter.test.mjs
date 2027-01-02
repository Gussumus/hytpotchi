import test from 'node:test'
import assert from 'node:assert/strict'
import {rate,remaining} from '../src/lib/launchMeter.ts'

test('download rate uses real elapsed time and ignores counter resets',()=>{
  assert.equal(rate(3500,500,1500),2000)
  assert.equal(rate(50,100,800),0)
  assert.equal(rate(50,0,0),0)
})
test('stage estimate waits for a sample and hides at completion',()=>{
  assert.equal(remaining(10,40,5),'≈ 15 с')
  assert.equal(remaining(1,13,10),'≈ 2 мин')
  for(const sample of [[0,100,3],[1,1,1],[1,0,3],[1,100,.2]])assert.equal(remaining(...sample),null)
})
