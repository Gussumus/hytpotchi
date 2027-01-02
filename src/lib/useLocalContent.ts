import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from './ipc'
import { useStore } from '../store'
import { useDownloads } from '../components/Downloads'
import { latestScan, watchContent } from './contentRevision'
import type { LocalContent } from './types'

export function useLocalContent(id?:string) {
  const [snapshot,setSnapshot]=useState<{id:string;items:LocalContent[]}>()
  const revision=useDownloads(s=>s.revision)
  const drop=useStore(s=>s.dropTick)
  const scan=useMemo(()=>id ? latestScan(
    ()=>api.localContent(id),
    items=>setSnapshot({id,items}),
    error=>useStore.getState().toast('error','Не удалось обновить состав сборки. '+String(error)),
  ) : null,[id])
  const reload=useCallback(()=>{void scan?.run()},[scan])
  useEffect(()=>{
    const stop=watchContent(changed=>{if(!changed||changed===id)reload()})
    return ()=>{stop();scan?.invalidate()}
  },[id,scan,reload])
  useEffect(reload,[reload,revision,drop])
  const items=snapshot && snapshot.id===id ? snapshot.items : null
  const key=useMemo(()=>JSON.stringify([id,items?.map(i=>[i.filename,i.enabled,i.projectId,i.versionNumber,i.size])]),[id,items])
  return {items,reload,key}
}
