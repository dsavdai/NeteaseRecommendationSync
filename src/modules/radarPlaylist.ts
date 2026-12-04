import {
  createSpotifyPlaylist,
  readSpotifyPlaylistItems,
  replaceSpotifyTracks,
  spotifyApiRequest,
} from 'api/spotify'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { store } from 'store'
import { spotifyRadarPlaylistChanged } from 'store/spotifySlice'

const playlistName = '网易云私人雷达'

export async function refreshRadarPlaylist(uris: string[], date: string) {
  const expected = [...new Set(uris)]
  if (
    !expected.length ||
    expected.length > 100 ||
    expected.some((uri) => !/^spotify:track:[a-zA-Z0-9]+$/.test(uri))
  ) {
    throw new Error(
      'radar: no complete valid replacement, keeping the previous playlist',
    )
  }
  const me = await spotifyApiRequest('/v1/me')
  if (!me.id) throw new Error('radar: Spotify owner could not be verified')
  const configuredId = process.env.SPOTIFY_RADAR_PLAYLIST_ID?.trim()
  const saved = store.getState().spotify.radarPlaylist
  let id =
    configuredId || (saved && saved.ownerId === me.id ? saved.id : undefined)
  if (id && !/^[a-zA-Z0-9]+$/.test(id))
    throw new Error('radar: invalid playlist ID')
  const description = `由网易云音乐「私人雷达」同步，每日覆盖更新，只保留当天匹配成功的歌曲。更新日期：${date}。`
  if (!id) {
    const matches: any[] = []
    for (let offset = 0; ; offset += 50) {
      const page = await spotifyApiRequest(
        `/v1/me/playlists?limit=50&offset=${offset}`,
      )
      matches.push(
        ...page.items.filter(
          (item: any) => item.name === playlistName && item.owner?.id === me.id,
        ),
      )
      if (!page.next) break
      if (!page.items.length)
        throw new Error('radar: invalid playlist pagination')
    }
    if (matches.length > 1)
      throw new Error(
        'radar: multiple playlists found, configure SPOTIFY_RADAR_PLAYLIST_ID',
      )
    id =
      matches[0]?.id || (await createSpotifyPlaylist(playlistName, description))
  }
  const playlistId = id as string
  const playlist = await spotifyApiRequest(`/v1/playlists/${playlistId}`)
  if (playlist.owner?.id !== me.id)
    throw new Error('radar: target playlist belongs to another account')
  // Save the binding before writing, so a retry also reuses a newly created playlist.
  store.dispatch(
    spotifyRadarPlaylistChanged({ id: playlistId, ownerId: me.id }),
  )
  const before = await readSpotifyPlaylistItems(playlistId)
  const backupDirectory = path.resolve('state/radar-backups')
  await mkdir(backupDirectory, { recursive: true, mode: 0o700 })
  await writeFile(
    path.join(
      backupDirectory,
      `${Date.now()}-${randomUUID()}-${playlistId}.json`,
    ),
    JSON.stringify({
      at: new Date().toISOString(),
      date,
      playlistId,
      snapshotId: playlist.snapshot_id,
      description: playlist.description,
      previousUris: before.map((item) => item?.uri || null),
      replacementUris: expected,
    }),
    { flag: 'wx', mode: 0o600 },
  )
  const sameContents = (items: any[]) =>
    items.length === expected.length &&
    items.every(
      (item, index) =>
        item?.uri === expected[index] ||
        item?.linked_from?.uri === expected[index],
    )
  if (!sameContents(before)) await replaceSpotifyTracks(playlistId, expected)
  const after = await readSpotifyPlaylistItems(playlistId)
  if (!sameContents(after))
    throw new Error(
      'radar: playlist verification failed, retry the full replacement',
    )
  await spotifyApiRequest(`/v1/playlists/${playlistId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ description }),
  })
  return { playlistId, count: expected.length }
}
