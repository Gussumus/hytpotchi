const models={
  granite:{id:'@cf/ibm-granite/granite-4.0-h-micro',label:'Granite 4.0 Micro',input:1542,output:10158},
  glm:{id:'@cf/zai-org/glm-4.7-flash',label:'GLM 4.7 Flash',input:5500,output:36400}
}
type Engine=keyof typeof models
type Usage={prompt_tokens?:number;completion_tokens?:number}
type Result={response?:string|Record<string,unknown>;choices?:{message?:{content?:string};finish_reason?:string}[];usage?:Usage}
type Message={role:string;content:string}
export type WorkersEnv={
  AI?:{run(model:string,input:Record<string,unknown>):Promise<Result>}
  AI_PROVIDER?:string
  AI_DAILY_NEURONS?:string
}
export type Ticket={day:string;units:number}
export type Reservation=(ticket?:Ticket)=>Promise<Response>
export type Settlement=(ticket:Ticket,actual:number)=>Promise<void>
export function dailyCap(env:WorkersEnv){
  const n=Number(env.AI_DAILY_NEURONS)
  return Number.isSafeInteger(n)&&n>0?Math.min(n,9000)*1000:0
}

export function selectEngine(prompt:string,task:string):Engine{
  if(task==='Вылеты'||prompt.length>220||
    /вылет|краш|crash|не запуска|не работает|ошибк|конфликт|несовмест|зависимост|исключени|exception|пошагов|сравни|разниц|почему|диагност|exit code|мод.*не вид/i.test(prompt))return 'glm'
  return 'granite'
}

// Integer milli-Neurons. Rates are Neurons per million tokens.
function cost(engine:Engine,input:number,output:number){
  const m=models[engine]
  return Math.ceil((input*m.input+output*m.output)/1000)
}
export async function infer(env:WorkersEnv,prompt:string,task:string,messages:Message[],authorize:Reservation,settle?:Settlement){
  const engine=selectEngine(prompt,task)
  const model=models[engine]
  const max=task==='launcher'?(engine==='glm'?800:320):1024
  const bytes=new TextEncoder().encode(JSON.stringify(messages)).length
  const ticket={day:new Date().toISOString().slice(0,10),units:cost(engine,bytes+256,max)}
  const permission=await authorize(ticket)
  if(!permission.ok)return permission
  let timer:ReturnType<typeof setTimeout>|undefined
  try{
    const reply=await Promise.race([
      env.AI!.run(model.id,{messages,temperature:0.2,
        ...(task==='launcher'?{}:{response_format:{type:'json_object'}}),
        ...(engine==='glm'?{max_completion_tokens:max,chat_template_kwargs:{enable_thinking:false}}:{max_tokens:max})}),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),28000)})
    ])
    const input=reply.usage?.prompt_tokens,output=reply.usage?.completion_tokens
    if(settle&&typeof input==='number'&&typeof output==='number'&&Number.isSafeInteger(input)&&Number.isSafeInteger(output)&&input>0&&output>0){
      await settle(ticket,cost(engine,input,output)).catch(()=>{})
    }
    const choice=reply.choices?.[0]
    if(choice?.finish_reason==='length')throw Error('truncated')
    const body=choice?.message?.content??reply.response
    const raw=task!=='launcher'&&body&&typeof body==='object'?JSON.stringify(body):body
    if(typeof raw!=='string')throw Error('empty')
    const text=raw.replace(/<think>[\s\S]*?<\/think>/gi,'').trim()
    if(!text||/<\/?think>/i.test(text))throw Error('no final answer')
    return {text,model:model.label}
  }finally{if(timer!==undefined)clearTimeout(timer)}
}
