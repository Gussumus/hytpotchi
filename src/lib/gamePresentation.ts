import { convertFileSrc } from '@tauri-apps/api/core'
import { automaticScene, instanceScenes } from './instanceScenes'
import type { Instance } from './types'

export function presentationPrefs(){
  return {
    intro: localStorage.getItem('hyt.game.intro')!=='off',
    borderless: localStorage.getItem('hyt.game.borderless')!=='off',
    panorama: localStorage.getItem('hyt.game.panorama')!=='off',
  }
}

// Wrap a landscape around the horizon twice, reversing the second half at
// the seam. Fade both poles to solid colours so the six faces meet cleanly.
export async function cubeFaces(url:string){
  const image=new Image()
  image.crossOrigin='anonymous'
  let timeout=0
  try{
    await new Promise<void>((resolve,reject)=>{
      image.onload=()=>resolve()
      image.onerror=()=>reject(new Error('Ошибка чтения обложки'))
      timeout=window.setTimeout(()=>reject(new Error('Обложка недоступна')),1800)
      image.src=url
    })
  }finally{clearTimeout(timeout)}
  const size=256
  const canvas=document.createElement('canvas')
  canvas.width=size*2
  canvas.height=size
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!
  const scale=Math.max(canvas.width/image.width,size/image.height)
  ctx.drawImage(image,(canvas.width-image.width*scale)/2,(size-image.height*scale)/2,image.width*scale,image.height*scale)
  const source=ctx.getImageData(0,0,size*2,size).data
  canvas.width=size
  const faces:string[]=[]
  const output=ctx.createImageData(size,size)
  for(let side=0;side<6;side++){
    for(let x=0;x<size;x++){
      const u=2*(x+.5)/size-1
      const col=Math.floor((.5+Math.atan(u)*2/Math.PI)*size)
      const sx=[col,size+col,2*size-col-1,size-col-1,0,0][side]
      for(let y=0;y<size;y++){
        const v=side>=4?(side===4?-1:1):(2*(y+.5)/size-1)/Math.sqrt(1+u*u)
        const fade=Math.min(1,Math.max(0,(Math.abs(v)-.32)/.38))
        const sy=Math.min(size-1,Math.max(0,Math.floor((.5+v*.78)*size)))
        const src=(sy*size*2+sx)*4, dst=(y*size+x)*4
        const weight=(1-fade)*source[src+3]/255
        const pole=v<0?0x182b48:0x09131f
        for(let c=0;c<3;c++)output.data[dst+c]=source[src+c]*weight+((pole>>(16-8*c))&255)*(1-weight)
        output.data[dst+3]=255
      }
    }
    ctx.putImageData(output,0,0)
    faces.push(canvas.toDataURL('image/png').split(',')[1])
  }
  return faces
}

export async function gamePresentation(inst:Instance){
  const {intro,borderless,panorama}=presentationPrefs()
  const selected=instanceScenes.find(s=>s.id===localStorage.getItem('hyt.cover.'+inst.id))
  const scene=selected??automaticScene(inst.id)
  const custom=!selected&&!!inst.coverPath
  const url=custom?convertFileSrc(inst.coverPath!):scene.url
  let faces:string[]=[]
  if(panorama){
    try {faces=await cubeFaces(url)}
    catch {if(custom)faces=await cubeFaces(scene.url).catch(()=>[])}
  }
  return {intro,borderless,scene:scene.id,custom,faces}
}
