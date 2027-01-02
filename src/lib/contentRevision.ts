// A failed multi-file operation may already have changed the filesystem.
const mutations = new Set([
  'speedup_apply','speedup_undo','shaders_apply','shaders_undo','share_apply',
  'studio_install','studio_add_preset','studio_version_restore','studio_add_files','studio_remove_file',
  'mod_updates_apply','mod_toggle','mod_remove','cf_install','modrinth_install','modrinth_install_version',
  'drop_import','mrpack_import','modpack_install','cf_modpack_install','library_restore','share_install',
  'repair_apply','repair_undo',
])
type Listener = (id?:string)=>void
const listeners = new Set<Listener>()
export function watchContent(listener:Listener){
  listeners.add(listener)
  return ()=>{ listeners.delete(listener) }
}
export function contentSettled(command:string, args?:Record<string,unknown>){
  if (!mutations.has(command)) return
  const id = typeof args?.instanceId==='string' ? args.instanceId : undefined
  for (const listener of listeners) listener(id)
}

export function latestScan<T>(scan:()=>Promise<T>, commit:(value:T)=>void, fail:(error:unknown)=>void){
  let generation=0
  return {
    async run(){
      const current=++generation
      try {
        const value=await scan()
        if(current===generation)commit(value)
      } catch(error) {
        if(current===generation)fail(error)
      }
    },
    invalidate(){ generation++ },
  }
}
