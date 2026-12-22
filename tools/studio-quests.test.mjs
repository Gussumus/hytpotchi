import test from 'node:test'
import assert from 'node:assert/strict'
import {arrangeQuests,link,newChapter,newQuest,readBook} from '../src/lib/studioQuests.ts'
import {importChapter,exportChapter,parseSnbt,chapterPath} from '../src/lib/ftbQuests.ts'
import {mergeEdits} from '../src/lib/liveMerge.ts'

const [a,b,c]=[1,2,3].map(n=>newQuest(n*90,80))
const graph=link(link([a,b,c],a.id,b.id),b.id,c.id)
const encode=quests=>JSON.stringify({format:1,chapters:[{...newChapter(1),quests}]})

test('links preserve previous drafts and reject cycles',()=>{
  assert.deepEqual(b.requires,[])
  assert.deepEqual(graph[1].requires,[a.id])
  assert.equal(link(graph,a.id,b.id),graph)
  assert.throws(()=>link(graph,c.id,a.id))
  assert.throws(()=>link(graph,a.id,a.id))
})
test('chapter round trip including objectives, layout and rewards',()=>{
  assert.deepEqual(readBook(encode(graph)).chapters[0].quests,graph)
})
test('new chapter uses stable FTB ids and typed counts',()=>{
  const c={...newChapter(1),quests:graph}
  const raw=exportChapter(c,null)
  const out=importChapter(raw,chapterPath(c))
  assert.equal(out.quests[1].requires[0],out.quests[0].id)
  assert.equal(out.quests[0].tasks[0].count,4)
  assert.equal(out.quests[0].rewards[0].kind,'xp')
  assert.deepEqual(parseSnbt(exportChapter(out,raw)),parseSnbt(raw))
})
test('repeated SNBT export keeps negative coordinates stable',()=>{
  const chapter={...newChapter(1),quests:[newQuest(88,70)]}
  const first=exportChapter(chapter,null)
  assert.equal(exportChapter(chapter,first),first)
  const imported=importChapter(first,chapterPath(chapter))
  imported.quests[0].x+=24
  imported.quests[0].y-=12
  const moved=exportChapter(imported,first)
  assert.equal(exportChapter(imported,moved),moved)
})
test('edits preserve foreign task types and external dependencies',()=>{
  const raw='{id:"1234567890123456",quests:[{id:"1234567890123457",title:"A",dependencies:["external"],tasks:[{id:"1234567890123458",type:"custom",extra:23b}]}]}'
  const c=importChapter(raw,'chapter.snbt')
  c.quests[0].title='B'
  const q=parseSnbt(exportChapter(c,raw)).quests[0]
  assert.equal(q.title,'B')
  assert.deepEqual(q.dependencies,['external'])
  assert.equal(q.tasks[0].extra.raw,'23b')
})
test('live edits merge separate fields and detect competing changes',()=>{
  const original=[{id:'q',x:0,title:'old'}]
  const ours=[{...original[0],x:42}]
  assert.deepEqual(mergeEdits(original,ours,[{...original[0],title:'new'}]),[{id:'q',x:42,title:'new'}])
  assert.throws(()=>mergeEdits(original,ours,[{...original[0],x:12}]))
  assert.throws(()=>mergeEdits(original,ours,[]))
})
test('invalid data is rejected before editing',()=>{
  for(const quests of [[a,a],[graph[1]],[{...a,tasks:[{item:'xp',count:-1}]}],[{...a,x:null}]])
    assert.throws(()=>readBook(encode(quests)))
  assert.throws(()=>readBook('{"format":2,"chapters":[]}'))
})

test('quest layout handles joins, keeps order and rejects cycles',()=>{
  const a=newQuest(1,1), b=newQuest(2,2), c=newQuest(3,3)
  c.requires=[a.id,b.id]
  const [end,left,right]=arrangeQuests([c,a,b])
  assert.ok(end.x>left.x && end.x>right.x)
  assert.notEqual(left.y,right.y)
  assert.equal(c.x,3)
  a.requires=[c.id]
  assert.throws(()=>arrangeQuests([a,b,c]),/Циклическая/)
})
