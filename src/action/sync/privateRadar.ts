import { SyncContext } from 'action/sync/dispatcher'
import {
  getNeteasePlayListAllTrack,
  getNeteaseRecommendPlayLists,
} from 'api/netease'
import { logger } from 'modules/logger'
import { recordProgress } from 'modules/progress'
import { refreshRadarPlaylist } from 'modules/radarPlaylist'
import { resolveSpotifySongsFromNeteaseSongs } from 'modules/spotifyResolver'

export async function syncPrivateRadar({
  dailyFlushDate: nowDateInShanghai,
}: SyncContext) {
  recordProgress('stage', { stage: 'radar-loading' })
  const { playLists } = await getNeteaseRecommendPlayLists()
  const privateRadarId =
    playLists.find((playList) => /^私人雷达/.test(playList.name))?.id || null
  if (!privateRadarId) {
    recordProgress('stage', { stage: 'radar-not-found' })
    logger.error('netease: private radar playlist not found')
    return false
  }

  const { tracks: neteasePrivateRadarTracks } =
    await getNeteasePlayListAllTrack(privateRadarId)
  logger.info(
    `netease: got ${neteasePrivateRadarTracks.length} song from privateRadar`,
  )

  const spotifyTracks = await resolveSpotifySongsFromNeteaseSongs(
    neteasePrivateRadarTracks,
  )
  logger.info(`spotify: found ${spotifyTracks.length} tracks`)

  neteasePrivateRadarTracks.forEach((song) => {
    const track = spotifyTracks.find((track) => track.originalId === song.id)
    if (!track) {
      logger.warn(`spotify: netease song "${song.name}" not found in spotify`)
    } else {
      song.spotifyId = track.id
    }
  })

  const spotifyTrackUris = spotifyTracks.map((track) => track.uri)
  recordProgress('stage', { stage: 'writing-playlist' })
  const { playlistId: spotifyPlaylistId, count } = await refreshRadarPlaylist(
    spotifyTrackUris,
    nowDateInShanghai,
  )
  recordProgress('playlist', { playlistId: spotifyPlaylistId })
  logger.info(
    'spotify: radar replaced and verified with %s current tracks',
    count,
  )
  recordProgress('saved', { stage: 'saved', count })
  return true
}
