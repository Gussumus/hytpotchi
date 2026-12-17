import test from 'node:test'
import assert from 'node:assert/strict'
import {cases} from './help-cases.mjs'
import {modelCases} from './help-cases.mjs'
import {ask} from '../src/assistant.ts'
import {helpIndex,helpFor} from '../../../src/lib/launcherHelp.ts'

test('pack creation takes precedence over incidental words and keeps existing FAQ routes',()=>{
 const prompt='Создай масштабную приключенческую RPG-сборку Minecraft 1.20.1 Forge с разнообразными наградами, новыми биомами и квестами. Проверь совместимость модов.'
 for(const screen of ['home','studio','cosmetics']){
   const reply=helpFor(prompt,screen)
   assert.equal(reply.target,'studio')
   assert.equal(reply.transfer,true)
   assert.equal(reply.localOnly,true)
   assert.match(reply.answer,/Помощник Studio/)
 }
 assert.equal(helpFor('Хочу выложить свой модпак','home').transfer,false)
 assert.equal(helpFor('Как переключать образы?','home').target,'cosmetics')
 assert.notEqual(helpFor('Каким образом сделать квесты?','home').target,'cosmetics')
})

const topics=new Map(helpIndex.map((t,i)=>[i+1,t]))
const contains=(text,expected)=>text.toLowerCase().includes(expected.toLowerCase())
test('100 FAQ questions from every screen return the intended topic and key detail',()=>{
 assert.equal(cases.length,100)
 assert.equal(new Set(cases.map(row=>row.prompt)).size,100)
 for(const {prompt,index,detail} of cases){
   const expected=topics.get(index)
   for(const screen of new Set(helpIndex.map(t=>t.section))){
     const reply=helpFor(prompt,screen)
     assert.ok(reply.known,prompt)
     assert.equal(reply.question,expected.question,prompt)
     assert.equal(reply.target,expected.section,prompt)
     assert.ok(contains(reply.answer,detail),prompt)
   }
 }
})

for(const engine of ['granite','glm']){
 test(engine+' — 100 offline routing, grounding and response-format checks (simulated AI)',async()=>{
   let calls=0
   const prompts=new Set()
   for(const row of modelCases(engine)){
     const {prompt,index,detail}=row
     prompts.add(prompt)
     const topic=topics.get(index)
     const env={AI_PROVIDER:'workers-free',AI_DAILY_NEURONS:'9000',AI_DAILY_REQUESTS:'20',
       AI:{run:async(id,options)=>{
         calls++
         assert.ok(id.includes(engine),id)
         const [sys,user]=options.messages
         assert.ok(contains(sys.content,detail),prompt)
         assert.ok(sys.content.includes(topic.question))
         assert.deepEqual(JSON.parse(user.content).prompt,prompt)
         const text='Тестовый ответ '+calls
         return engine==='glm'?{choices:[{message:{content:text},finish_reason:'stop'}]}:{response:text}
       }}}
     const result=await ask(env,{task:'launcher',screen:'home',prompt,consent:true},async()=>Response.json({ok:true}))
     assert.equal(result.status,200,prompt)
     assert.equal((await result.json()).answer,'Тестовый ответ '+calls,prompt)
   }
   assert.equal(calls,100)
   assert.equal(prompts.size,100)
 })
}

test('Studio accepts both structured Workers AI response formats and charges only once',async()=>{
 const advice={answer:'Подобрал план',quests:['Первые шаги','Биомы','Подземелья','Охота','Незер','Энд','Снаряжение','Финал']}
 for(const [prompt,output] of [['Сборка с квестами',{response:advice}],['Проверь зависимости модов',{choices:[{message:{content:JSON.stringify(advice)},finish_reason:'stop'}]}]]){
   let calls=0
   const env={AI_PROVIDER:'workers-free',AI_DAILY_NEURONS:'9000',AI_DAILY_REQUESTS:'20',
     AI:{run:async(_,params)=>{assert.equal(params.response_format.type,'json_object');return output}}}
   const reply=await ask(env,{task:'Сборка',prompt,version:'1.20.1',loader:'forge',consent:true},async()=>{calls++;return Response.json({ok:true})})
   assert.equal(reply.status,200)
   assert.equal(calls,1)
   assert.deepEqual((await reply.json()).quests,advice.quests)
 }
})

test('failed or incomplete inference returns a recoverable error without a second call',async()=>{
 for(const bad of [{},{response:'   '},{choices:[{finish_reason:'length',message:{content:'часть'}}]},{choices:[{message:{content:null}}]}]){
   let calls=0
   const env={AI_PROVIDER:'workers-free',AI_DAILY_NEURONS:'9000',AI_DAILY_REQUESTS:'20',AI:{run:async()=>{calls++;return bad}}}
   const r=await ask(env,{task:'launcher',screen:'home',prompt:'Почему игра не запускается?',consent:true},async()=>Response.json({ok:true}))
   assert.equal(r.status,502)
   assert.equal(calls,1)
 }
})

test('technical questions mentioning the launcher still get technical guidance',()=>{
 for(const [prompt,detail] of [
   ['Какой лаунчер лучше для модов?','рекомендую Hytpotchi'],
   ['Что лучше Fabric или Forge в лаунчере?','загрузчика'],
   ['какая версия джавы лучше для лаунчера','Java'],
   ['что лучше для лаунчера 4 или 8 гб памяти','Оперативная память'],
   ['как лучше настроить лаунчер','Настройки'],
   ['Почему Hytpotchi не открывается?','Windows'],
   ['где скачать майнкрафт','Играть']
 ])assert.ok(contains(helpFor(prompt,'home').answer,detail),prompt)
})
