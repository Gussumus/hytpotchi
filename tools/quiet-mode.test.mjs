import test from 'node:test'
import assert from 'node:assert/strict'
import { migrateQuietPrefs, quietWanted, windowActionOnLaunch, shouldRestoreWindow,
  whenAwake, setQuiet, isQuietNow, deferredCount } from '../src/lib/quietMode.ts'

test('quiet mode migrates the old tray preference and respects explicit settings', () => {
  assert.deepEqual(migrateQuietPrefs({}), {quietMode:true, quietMinimize:'none'})
  assert.equal(migrateQuietPrefs({hideOnLaunch:true}).quietMinimize, 'tray')
  assert.deepEqual(migrateQuietPrefs({hideOnLaunch:true, quietMode:false, quietMinimize:'taskbar'}),
    {quietMode:false, quietMinimize:'taskbar'})
  assert.equal(migrateQuietPrefs({quietMinimize:'invalid'}).quietMinimize, 'none')
})

test('quiet mode follows all running games and window restoration respects crashes', () => {
  const games = [{running:false}, {running:true}]
  assert.equal(quietWanted({quietMode:true},games),true)
  assert.equal(quietWanted({quietMode:false},games),false)
  assert.equal(quietWanted({quietMode:true},[]),false)
  assert.deepEqual(['none','tray','taskbar'].map(windowActionOnLaunch),[null,'hide','minimize'])
  assert.equal(shouldRestoreWindow(true,false,true),false)
  assert.equal(shouldRestoreWindow(true,true,true),true)
  assert.equal(shouldRestoreWindow(false,true,false),false)
  assert.equal(shouldRestoreWindow(true,false,false),true)
})

test('deferred checks run once, keep the newest task and isolate failures', () => {
  const calls = []
  whenAwake('start',()=>calls.push('start'))
  setQuiet(true)
  whenAwake('broken',()=>{throw Error('test')})
  whenAwake('update',()=>calls.push('old'))
  setQuiet(true)
  whenAwake('update',()=>calls.push('new'))
  whenAwake('holiday',()=>calls.push('holiday'))
  assert.equal(deferredCount(),3)
  assert.deepEqual(calls,['start'])
  setQuiet(false)
  setQuiet(false)
  assert.equal(isQuietNow(),false)
  assert.equal(deferredCount(),0)
  assert.deepEqual(calls,['start','new','holiday'])
})
