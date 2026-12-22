import type { Files } from './creatorParts.ts'

export class CreatorStorageError extends Error {
  readonly status:number
  constructor(status:number){
    super(status===507?'Недостаточно места в хранилище сборок. Обратитесь к администратору.'
      :status===413?'Превышен размер части архива. Проверьте размер сборки.'
      :status===422?'Не совпала контрольная сумма. Повторите передачу.'
      :'Хранилище сборок временно недоступно. Принятые части можно использовать повторно.')
    this.status=status
  }
}

export function vpsFiles(token: string): Files {
  async function request(key:string, method:string, body?:ArrayBuffer|ReadableStream<Uint8Array>, range?:{offset:number;length:number}) {
    if(!/^(parts|uploads)\/[a-zA-Z0-9_-]{1,80}\/([a-f0-9]{64}|bundle-[a-f0-9]{64}-[0-9]{1,2})$/.test(key)) throw Error('Неверный ключ архива')
    const headers = new Headers({Authorization:'Bearer '+token})
    if(range) headers.set('Range','bytes='+range.offset+'-'+(range.offset+range.length-1))
    const res=await fetch('https://hytpotchi.hugitorch.ru/creator-store/'+key,{method,headers,body,redirect:'error'})
      .catch(()=>{throw new CreatorStorageError(503)})
    if(res.status===404 && method!=='PUT')return null
    if(!res.ok || (range && res.status!==206))throw new CreatorStorageError(res.status)
    return res
  }
  return {
    async head(key){
      const r=await request(key,'HEAD')
      return r?{size:Number(r.headers.get('content-length'))}:null
    },
    async get(key,opts){
      const r=await request(key,'GET',undefined,opts?.range)
      return r?.body?{size:Number(r.headers.get('content-length')),body:r.body}:null
    },
    async put(key,body,opts){
      if(opts && !key.endsWith('/'+opts.sha256))throw Error('Неверный хеш архива')
      await request(key,'PUT',body)
    },
  }
}
