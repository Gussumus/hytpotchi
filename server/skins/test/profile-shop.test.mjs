import test from 'node:test'
import assert from 'node:assert/strict'
import { act, calendar, shop } from '../src/season.ts'
import { giftItems } from '../src/profile-custom.ts'

test('profile store has distinct items and independent wearable slots',()=>{
  assert.equal(new Set(giftItems.map(x=>x.id)).size,giftItems.length)
  const state=calendar(Date.now())
  for(const kind of ['frame','back','fx']){
    const items=shop.filter(x=>x.kind===kind)
    assert.ok(items.length>=8)
    for(const {id:item,cost} of items){
      const look={...state.look}
      state.balance=cost
      assert.ok(act(state,{action:'wear',item}))
      assert.equal(act(state,{action:'buy',item}),undefined)
      assert.equal(state.balance,0)
      state.balance=cost
      assert.ok(act(state,{action:'buy',item}))
      assert.equal(state.balance,cost)
      act(state,{action:'wear',item})
      assert.deepEqual(state.look,{...look,[kind]:item})
      act(state,{action:'wear',item})
      assert.equal(state.look[kind],'')
      act(state,{action:'wear',item})
    }
  }
})
