export function supportsWorldLaunch(version: string) {
  const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version)
  return !!match && (Number(match[1]) >= 26 || (match[1] === '1' && Number(match[2]) >= 20))
}

/** Подпись копии мира: «Новый мир, автокопия от 22.12.2026 18:30» вместо имени файла */
export function archiveTitle(file: string): string {
  const m = /^(auto_[0-9a-f]{10}_[0-9a-f]{10}_)?(.+)_(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-\d\d(?:_[0-9a-f]{8})?\.zip$/.exec(file)
  if (!m) return file
  return `${m[2].replace(/_/g, ' ').trim() || 'Мир'}, ${m[1] ? 'автокопия' : 'копия'} от ${m[5]}.${m[4]}.${m[3]} ${m[6]}:${m[7]}`
}
