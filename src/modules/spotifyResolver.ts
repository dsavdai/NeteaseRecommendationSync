import { NeteaseSong } from 'api/netease'
import { searchSpotify } from 'api/spotify'
import { logger } from 'modules/logger'
import { recordProgress } from 'modules/progress'
import pLimit from 'p-limit'

export async function resolveSpotifySongsFromNeteaseSongs(
  neteaseRecommendations: NeteaseSong[],
) {
  const limiter = pLimit(1)
  recordProgress('recommendations', {
    total: neteaseRecommendations.length,
    stage: 'matching',
  })
  return (
    await Promise.all(
      neteaseRecommendations.map((song, index) =>
        limiter(async () => {
          recordProgress('song-start', { song, index })
          const track = await searchSpotify(song)
          recordProgress('song-result', {
            song,
            track,
            index,
            reason: track ? undefined : 'no-confident-match',
          })
          if (!track) {
            logger.info(
              `spotify: netease song "${song.name}" not found in spotify`,
            )
          }
          return {
            ...track,
            originalId: song.id,
            originalName: song.name,
            originalArtists: song.artists.join(', '),
            originalAlbum: song.album,
            originalReason: song.reason,
          }
        }),
      ),
    )
  ).filter((track) => !!track.uri)
}
