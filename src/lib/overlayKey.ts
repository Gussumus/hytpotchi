export const overlayKeys = ['Tab','F8','F9'] as const
export function overlayKey(){
  const saved = localStorage.getItem('hyt.overlay.key')
  return overlayKeys.find(key=>key===saved) ?? 'Tab'
}
