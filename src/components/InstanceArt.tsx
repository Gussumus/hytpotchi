import { useEffect, useState } from 'react'
import { fileSrc } from '../lib/ipc'
import type { Instance } from '../lib/types'
import { useLocalArt } from '../lib/localArt'
import { automaticScene, instanceScenes } from '../lib/instanceScenes'

/** Обложка сборки: своя картинка, если задана, иначе пиксельный пейзаж */
export function InstanceArt({ inst }: { inst: Instance; cols?: number; rows?: number }) {
  const [image, setImage] = useState<{path:string;src:string}>()
  const [cover] = useLocalArt('cover', inst.id)
  const scene = instanceScenes.find(item => item.id === cover)
  const path = scene ? null : inst.coverPath

  useEffect(() => {
    let active=true
    if(path) void fileSrc(path).then(src=>{if(active)setImage({path,src})}).catch(()=>{if(active)setImage(undefined)})
    return ()=>{active=false}
  }, [path])

  if (path && image?.path===path && image.src) {
    return <img className="cover-img" src={image.src} alt="" onError={() => setImage(undefined)} />
  }
  const art=scene??automaticScene(inst.id)
  return <img className="cover-img scene-cover" data-scene={art.id} src={art.url} alt="" />
}
