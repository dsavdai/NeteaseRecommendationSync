import { refreshPlaylist } from 'modules/refreshPlaylist'

export function refreshRadarPlaylist(uris: string[], date: string) {
  return refreshPlaylist('radar', uris, date)
}
