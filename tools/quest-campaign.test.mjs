import test from 'node:test'
import assert from 'node:assert/strict'
import { campaign, campaignFiles, questCount } from '../src/lib/questCampaign.ts'
import { importChapter, parseSnbt } from '../src/lib/ftbQuests.ts'
import { readBook } from '../src/lib/studioQuests.ts'
import { buildPack, wishes } from '../src/lib/studioAssistant.ts'

const prompt = 'Создай RPG-сборку Minecraft 1.20.1 Forge «Эхо миров». 112 квестов с разнообразными наградами. 1. Первые шаги. 2. Исследование новых биомов. 3. Тайны подземелий. 4. Охота на боссов. 5. Путешествие в Ад. 6. Покорение Энда. 7. Легендарное снаряжение. 8. Финальные испытания.'

test('Echoes of worlds survives JSON and SNBT round trips with chapter gates',()=>{
  const chapters=campaign(prompt,['Механизмы'])
  assert.equal(questCount(chapters),112)
  assert.equal(chapters.length,8)
  const raw=JSON.stringify({format:1,chapters},null,2)
  assert.ok(Buffer.byteLength(raw)<512*1024)
  const files=campaignFiles(readBook(raw).chapters)
  assert.equal(new Set(files.map(f=>f.path)).size,8)
  const ids=new Set(), titles=new Set()
  let prev
  for(const [i,f] of files.entries()){
    const c=importChapter(f.text,f.path)
    assert.equal(c.title,chapters[i].title)
    assert.ok(prompt.includes(c.title))
    assert.equal(c.quests.length,14)
    const data=parseSnbt(f.text)
    assert.match(f.text,new RegExp('order_index: '+i+'\\n'))
    for(const [j,q] of c.quests.entries()){
      assert.deepEqual(data.quests[j].dependencies,prev?[prev]:[])
      assert.equal(q.tasks[0].item,chapters[i].quests[j].tasks[0].item)
      assert.equal(q.tasks[0].kind,chapters[i].quests[j].tasks[0].kind)
      assert.equal(q.tasks[0].count,chapters[i].quests[j].tasks[0].count)
      assert.ok(q.rewards.length)
      for(const id of [q.id,...q.tasks.map(t=>t.ftbId),...q.rewards.map(r=>r.ftbId)]){
        assert.match(id,/^[0-9A-F]{16}$/)
        assert.ok(!ids.has(id))
        ids.add(id)
      }
      titles.add(q.title)
      prev=q.id
    }
  }
  assert.equal(titles.size,112)
})

test('campaign respects counts, never inserts raw model output, and stays within limits',()=>{
  for(const [request,n] of [['100 квестов',100],['100+ квестов',101],['300 заданий',128],['8 глав',112]]){
    const chapters=campaign(request,['Техника','неизвестный:предмет'])
    assert.equal(questCount(chapters),n)
    assert.equal(chapters[0].title,'Механизмы')
    assert.ok(!JSON.stringify(chapters).includes('неизвестный:предмет'))
  }
})

test('large AI plans still reserve space for quests and both dimensions',async()=>{
  const queries=[]
  const result=await buildPack(wishes(prompt),{loader:'forge',performance:[],
    ai:{queries:['magic','dragons','rpg','map','armor','dungeons'],mods:[]},
    search:async query=>{queries.push(query);return []}})
  assert.ok(queries.includes('nether')&&queries.includes('end dimension')&&queries.includes('biomes worldgen'))
  assert.ok(result.picks.some(p=>p.key==='ftb-quests'))
  assert.equal(wishes(prompt+' Без квестов').quests,false)
})
