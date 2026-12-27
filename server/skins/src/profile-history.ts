export type ProfileEntry={at:number;action:'grant'|'revoke';nick:string;uid:string;by:string;actor:string;items:{id:string;name:string}[]}
export function matchesHistory(row:ProfileEntry,filters:unknown){
  const f=(filters??{}) as Record<string,unknown>
  return (!f.action||row.action===f.action)&&(!f.item||row.items.some(x=>x.id===f.item))&&
    (!f.by||[row.by,row.actor].some(v=>v.toLowerCase().includes(String(f.by).trim().toLowerCase())))&&
    (!f.from||row.at>=Number(f.from))&&(!f.to||row.at<Number(f.to))
}
