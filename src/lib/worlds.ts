export function supportsWorldLaunch(version: string) {
  const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version)
  return !!match && (Number(match[1]) >= 26 || (match[1] === '1' && Number(match[2]) >= 20))
}
