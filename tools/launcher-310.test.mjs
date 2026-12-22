import {test} from 'node:test'
import assert from 'node:assert/strict'
import {supportsWorldLaunch} from '../src/lib/worlds.ts'
import {helpFor} from '../src/lib/launcherHelp.ts'
import {notesBetween} from '../src/lib/whatsnew.ts'
import {archiveDependencyProblem,archiveProfile,canRepairPack,profileTitle,publicationError,unsupportedProfile} from '../src/lib/creatorMarket.ts'

test('a saved Medieval pack must include the Forge AutoConfig provider',()=>{
  const pack={dependencies:{minecraft:'1.20.1',forge:'47.4.28'},files:[{path:'mods/medieval-1.20.1-2.0.6.jar'}]}
  assert.match(archiveDependencyProblem(pack),/Cloth Config API/)
  pack.files.push({path:'mods/cloth-config-11.1.136-forge.jar'})
  assert.equal(archiveDependencyProblem(pack),undefined)
})

test('Creator matches the exact saved runtime and distinguishes missing images from broken mods',()=>{
  const key=archiveProfile({forge:'47.4.28',minecraft:'1.20.1'})
  assert.equal(key,'1.20.1-forge-47.4.28')
  assert.equal(profileTitle(key),'Minecraft 1.20.1 · Forge 47.4.28')
  assert.equal(archiveProfile({minecraft:'1.20.1'}),'1.20.1')
  assert.equal(profileTitle(archiveProfile({minecraft:'1.21.1','fabric-loader':'0.16.0'})),'Minecraft 1.21.1 · Fabric 0.16.0')
  assert.equal(unsupportedProfile(key,{profiles:['1.20.1','1.20.1-forge-47.4.10']}),true)
  assert.equal(unsupportedProfile(key,{profiles:[key]}),false)
  assert.equal(unsupportedProfile(key,{}),false)
  const msg=publicationError('Сборка не прошла тестовый запуск. Нет образа для этой версии игры и загрузчика',key)
  assert.match(msg,/Forge 47.4.28/)
  assert.equal(canRepairPack(msg),false)
  assert.equal(canRepairPack('Сборка не прошла тестовый запуск. Не хватает зависимости'),true)
  assert.equal(canRepairPack('Стенд запуска недоступен'),false)
  assert.match(publicationError('ошибка сервера (500 Internal Server Error)'),/Уже принятые части/)
})

test('world quick play is offered for release versions that may support it',()=>{
  for(const s of ['1.20','1.20.1','1.21.11','26.1']) assert.ok(supportsWorldLaunch(s))
  for(const s of ['1.19.4','1.12.2','1.8','1.21-snapshot','']) assert.ok(!supportsWorldLaunch(s))
})
test('new help topics lead to their actual tools',()=>{
  for(const [prompt,detail] of [
    ['Что делать с NoClassDefFoundError me/shedaniel/autoconfig/ConfigData','Cloth Config API'],
    ['как восстановить мир из бэкапа','Восстановить мир из копии'],
    ['как поставить несколько модов','В очередь'],
    ['галерея скриншотов','Галерея всех сборок'],
    ['как закрепить сборку','Настроить главную']
  ]) assert.ok(helpFor(prompt,'home').answer.includes(detail),prompt)
})
test('single release from 3.0.3 to 3.1.0',()=>{
  assert.deepEqual(notesBetween('3.0.3','3.1.0').map(n=>n.version),['3.1.0'])
})

test('подписи копий миров и вопросы о компьютере', async () => {
  const { archiveTitle } = await import('../src/lib/worlds.ts')
  const { pcQuestion } = await import('../src/lib/launcherHelp.ts')
  assert.equal(archiveTitle('auto_0123456789_abcdef0123_Новый_мир_2026-12-22_18-30-00.zip'), 'Новый мир, автокопия от 22.12.2026 18:30')
  assert.equal(archiveTitle('Дом_2026-12-20_12-00-00_1a2b3c4d.zip'), 'Дом, копия от 20.12.2026 12:00')
  assert.equal(archiveTitle('чужой.zip'), 'чужой.zip')
  for (const q of ['Проверить мой компьютер', 'проверь пк', 'потянет ли у меня эта сборка']) assert.ok(pcQuestion.test(q), q)
  for (const q of ['как проверить обновления модов', 'проверь сборку']) assert.ok(!pcQuestion.test(q), q)
})
