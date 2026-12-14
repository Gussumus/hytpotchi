// Три версии документа. Независимые поля объединяются, пересекающиеся правки
// требуют явного выбора. Для глав и квестов порядок задаётся стабильными ID.
export function mergeEdits(base:unknown,local:unknown,remote:unknown):unknown {
  const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
  if(same(local,base))return remote
  if(same(remote,base)||same(local,remote))return local
  const values=[base,local,remote]
  if(values.every(a=>Array.isArray(a)&&a.every(x=>typeof x?.id==='string'))){
    const [a,b,c]=(values as {id:string}[][]).map(arr=>new Map(arr.map(item=>[item.id,item])))
    return [...new Set([...c.keys(),...b.keys()])].map(id=>mergeEdits(a.get(id),b.get(id),c.get(id))).filter(Boolean)
  }
  if(values.every(v=>!!v&&typeof v==='object'&&!Array.isArray(v))){
    const [a,b,c]=values as Record<string,unknown>[]
    return Object.fromEntries([...new Set([...Object.keys(c),...Object.keys(b)])].map(key=>[key,mergeEdits(a[key],b[key],c[key])]).filter(([,v])=>v!==undefined))
  }
  throw Error('Одно поле изменено одновременно. Выберите версию.')
}
