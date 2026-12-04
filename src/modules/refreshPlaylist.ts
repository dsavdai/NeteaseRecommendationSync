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
import {
  spotifyDailyPlaylistChanged,
  spotifyRadarPlaylistChanged,
} from 'store/spotifySlice'

const dailyName = /^Netease Daily (\d{4}-\d{2}-\d{2})$/

export async function refreshPlaylist(
  mode: 'daily' | 'radar',
  uris: string[],
  date: string,
) {
  const daily = mode === 'daily'
  const setting = daily
    ? 'SPOTIFY_DAILY_PLAYLIST_ID'
    : 'SPOTIFY_RADAR_PLAYLIST_ID'
  const name = daily ? `Netease Daily ${date}` : '网易云私人雷达'
  const description = daily
    ? `Netease Daily crawled at ${date}. 每日覆盖更新，只保留当天匹配成功的歌曲。`
    : `由网易云音乐「私人雷达」同步，每日覆盖更新，只保留当天匹配成功的歌曲。更新日期：${date}。`
  const expected = [...new Set(uris)]
  if (
    !expected.length ||
    expected.length > 100 ||
    expected.some((uri) => !/^spotify:track:[a-zA-Z0-9]+$/.test(uri))
  ) {
    throw new Error(
      `${mode}: no complete valid replacement, keeping the previous playlist`,
    )
  }
  const me = await spotifyApiRequest('/v1/me')
  if (!me.id) throw new Error(`${mode}: Spotify owner could not be verified`)
  const configuredId = process.env[setting]?.trim()
  const spotify = store.getState().spotify
  const saved = daily ? spotify.dailyPlaylist : spotify.radarPlaylist
  let id: string | undefined =
    configuredId || (saved && saved.ownerId === me.id ? saved.id : undefined)
  if (!id) {
    const matches: { id: string; date: string; description?: string }[] = []
    for (let offset = 0; ; ) {
      const page = await spotifyApiRequest(
        `/v1/me/playlists?limit=50&offset=${offset}`,
      )
      for (const item of page.items) {
        if (item.owner?.id !== me.id) continue
        const playlistDate = daily ? dailyName.exec(item.name)?.[1] : ''
        if (daily ? playlistDate : item.name === name) {
          matches.push({
            id: item.id,
            date: playlistDate || '',
            description: item.description,
          })
        }
      }
      if (!page.next) break
      if (!page.items.length)
        throw new Error(`${mode}: invalid playlist pagination`)
      offset += page.items.length
    }
    matches.sort((a, b) => b.date.localeCompare(a.date))
    let matchedDate: string | undefined
    for (const match of matches) {
      if (id && match.date !== matchedDate) break
      if (daily) {
        // Spotify can omit descriptions in playlist listings.
        const details =
          match.description == null
            ? await spotifyApiRequest(`/v1/playlists/${match.id}`)
            : match
        if (!details.description?.startsWith('Netease Daily crawled at '))
          continue
      }
      if (id)
        throw new Error(
          `${mode}: multiple playlists found, configure ${setting}`,
        )
      id = match.id
      matchedDate = match.date
    }
    if (!id) id = await createSpotifyPlaylist(name, description)
  }
  if (!id || !/^[a-zA-Z0-9]+$/.test(id))
    throw new Error(`${mode}: invalid playlist ID`)
  const playlistId = id
  const playlist = await spotifyApiRequest(`/v1/playlists/${playlistId}`)
  if (playlist.owner?.id !== me.id)
    throw new Error(`${mode}: target playlist belongs to another account`)
  // Save the binding before writing, so a retry also reuses a newly created playlist.
  const saveBinding = daily
    ? spotifyDailyPlaylistChanged
    : spotifyRadarPlaylistChanged
  store.dispatch(saveBinding({ id: playlistId, ownerId: me.id }))
  const before = await readSpotifyPlaylistItems(playlistId)
  const backupDirectory = path.resolve(`state/${mode}-backups`)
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
      name: playlist.name,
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
      `${mode}: playlist verification failed, retry the full replacement`,
    )
  await spotifyApiRequest(`/v1/playlists/${playlistId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(daily ? { name, description } : { description }),
  })
  return { playlistId, count: expected.length }
}
