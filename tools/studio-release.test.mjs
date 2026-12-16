import test from 'node:test'
import assert from 'node:assert/strict'
import {notesBetween, studioInBeta} from '../src/lib/whatsnew.ts'

test('Studio remains in beta until the stable release', () => {
  for (const version of ['2.12.1', '3.0.0-rc.1']) {
    assert.equal(studioInBeta(version), true)
    assert.equal(notesBetween('2.12.1', version).length, 0)
  }
  assert.equal(studioInBeta('3.0.0'), false)
  assert.equal(studioInBeta('3.0.1'), false)
  assert.deepEqual(notesBetween('2.12.1', '3.0.0').map(x => x.version), ['3.0.0'])
  assert.deepEqual(notesBetween('3.0.0', '3.0.0'), [])
})
