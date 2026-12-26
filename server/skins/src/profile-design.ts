export function cleanDesign(input: Record<string,unknown>, plus: boolean) {
  const text = (value:unknown,max:number) => typeof value==='string' ? value.trim().slice(0,max) : ''
  const banner = text(input.banner,240000)
  if (banner && !['lake','north','valley'].includes(banner)) {
    if (!/^data:image\/webp;base64,[a-zA-Z0-9+/]+={0,2}$/.test(banner)) throw Error('Неверный формат баннера')
    const raw = atob(banner.split(',')[1])
    if (!raw.startsWith('RIFF') || raw.slice(8,12)!=='WEBP') throw Error('Повреждённый баннер')
  }
  const packs = Array.isArray(input.packs) ? input.packs.slice(0,3).map(p=>({
    name:text(p?.name,64),version:text(p?.version,32),hours:Math.min(99999,Math.max(0,Number(p?.hours)||0))
  })).filter(p=>p.name) : []
  return {
    title:text(input.title,24),
    effect:['stars','aurora','drift'].includes(String(input.effect))?text(input.effect,12):'none',
    showcase:Array.isArray(input.showcase)?[...new Set(input.showcase.map(v=>text(v,80)))].slice(0,3):[],
    banner:banner||'lake', bio:text(input.bio,240), status:text(input.status,64),
    frame:plus && ['orbit','polar','ember'].includes(String(input.frame)) ? text(input.frame,10) : 'none',
    pins:Array.isArray(input.pins) ? input.pins.slice(0,3).map(v=>text(v,64)) : [], packs,
  }
}

// Accept a bounded GIF stream. Reject oversized canvases, truncated blocks and trailing data.
export function validGif(raw:string) {
  if (!/^GIF8[79]a/.test(raw) || raw.length<14 || raw.length>524288) return false
  const byte=(i:number)=>raw.charCodeAt(i)
  const word=(i:number)=>byte(i)+byte(i+1)*256
  const table=(flags:number)=>flags&128 ? 6 << (flags&7) : 0
  const w=word(6),h=word(8)
  if (!w || !h || w>1024 || h>1024) return false
  let i=13+table(byte(10)), frames=0
  while (i<raw.length) {
    const kind=byte(i++)
    if (kind===59) return i===raw.length && frames>0
    if (kind===44) {
      if (++frames>180 || frames*w*h>48000000 || word(i)+word(i+4)>w || word(i+2)+word(i+6)>h) return false
      i+=9+table(byte(i+8))
      if (byte(i)<2 || byte(i)>8) return false
      i++
    } else if (kind===33) i++
    else return false
    while (i<raw.length && byte(i)) i+=1+byte(i)
    i++
  }
  return false
}
