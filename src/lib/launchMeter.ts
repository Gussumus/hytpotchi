export function rate(bytes:number,previous:number,ms:number){
  return ms>0 ? Math.max(0,bytes-previous)*1000/ms : 0
}

export function remaining(done:number,total:number,elapsed:number){
  if(done<=0||done>=total||elapsed<1)return null
  const seconds=Math.ceil((total-done)*elapsed/done)
  if(!Number.isFinite(seconds)||seconds>86400)return null
  return seconds<60 ? `≈ ${seconds} с` : `≈ ${Math.ceil(seconds/60)} мин`
}
