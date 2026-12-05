import { refreshSpotifyAccessToken } from 'action/spotifyAuth'
import { NeteaseSong, enrichNeteaseSong } from 'api/netease'
import { logger } from 'modules/logger'
import {
  selectSpotifyMatch,
  spotifySearchQueries,
  spotifySearchTitles,
} from 'modules/spotifyMatch'
import fetch, { RequestInit } from 'node-fetch'
import { setTimeout as sleep } from 'node:timers/promises'
import { store } from 'store'

export async function spotifyApiRequest(
  path: string,
  init?: RequestInit | undefined,
  retries = 0,
): Promise<any> {
  let auth = store.getState().spotify.auth
  if (!auth) throw new Error('spotify: not logged in')

  if (auth.expiresAt < Date.now()) {
    logger.info('spotify: access token expired (by time), refreshing')
    // refresh token
    await refreshSpotifyAccessToken()
    auth = store.getState().spotify.auth
    if (!auth) throw new Error('spotify: no token after refresh')
  }

  const response = await fetch('https://api.spotify.com' + path, {
    ...init,
    headers: {
      ...init?.headers,
      Authorization: `Bearer ${auth.accessToken}`,
    },
  })
  if (response.status === 429) {
    const header = response.headers.get('retry-after')
    const seconds = header && /^\d+$/.test(header) ? Number(header) : 30
    if (retries >= 4 || seconds > 60)
      throw new Error('spotify: rate limited; retry later')
    await sleep(Math.max(1, seconds) * 1000)
    return spotifyApiRequest(path, init, retries + 1)
  }
  const body = await response.text()
  const json = body ? JSON.parse(body) : {}
  if (json.error?.status === 401 && retries < 4) {
    logger.info('spotify: access token expired (by response body), refreshing')
    // refresh token
    await refreshSpotifyAccessToken()
    return spotifyApiRequest(path, init, retries + 1)
  }

  if (response.status >= 400 || json.error) {
    logger.error(
      { status: response.status, body: json },
      'spotify: non-200 response',
    )
    throw new Error(
      `spotify: non-200 response: ${response.status} ${JSON.stringify(json)}`,
    )
  }

  return json
}

async function searchSpotifyQuery(query: string, offset = 0) {
  const response = await spotifyApiRequest(
    `/v1/search?q=${encodeURIComponent(
      query,
    )}&type=track&limit=10&offset=${offset}`,
  )
  return {
    tracks: response.tracks.items as any[],
    next: !!response.tracks.next,
  }
}

export async function searchSpotify(song: NeteaseSong) {
  logger.debug(
    { song },
    `spotify: searching song "${song.name}" with multiple strategies`,
  )
  let source = song
  if (!source.artistId || !source.durationMs) {
    source = await enrichNeteaseSong(source)
  }
  const firstQuery = spotifySearchQueries(source)[0]
  if (!firstQuery) return null
  const firstPage = await searchSpotifyQuery(firstQuery)
  const candidates = new Map(firstPage.tracks.map((track) => [track.id, track]))
  let track = selectSpotifyMatch(source, [...candidates.values()])
  if (!track) {
    source = await enrichNeteaseSong(source)
    track = selectSpotifyMatch(source, [...candidates.values()])
  }
  for (const query of spotifySearchQueries(source).filter(
    (query) => query !== firstQuery,
  )) {
    if (track) break
    const page = await searchSpotifyQuery(query)
    page.tracks.forEach((candidate) => candidates.set(candidate.id, candidate))
    track = selectSpotifyMatch(source, [...candidates.values()])
  }
  // Spotify currently allows ten results per page. Look beyond popular covers.
  for (const title of spotifySearchTitles(source).slice(0, 2)) {
    if (track) break
    for (const offset of [10, 20]) {
      const page = await searchSpotifyQuery(title, offset)
      page.tracks.forEach((candidate) =>
        candidates.set(candidate.id, candidate),
      )
      track = selectSpotifyMatch(source, [...candidates.values()])
      if (track || !page.next) break
    }
  }
  if (track) {
    logger.info(
      `spotify: song "${song.name} - ${song.artists.join(', ')}" matched: ${
        track.name
      } - ${track.artists.map((artist: any) => artist.name).join(', ')}`,
    )
    return track
  }
  logger.warn(
    `spotify: no verified title/artist match for "${
      song.name
    } - ${song.artists.join(', ')}"; skipped`,
  )
  return null
}

export async function createSpotifyPlaylist(name: string, description: string) {
  const playlist = await spotifyApiRequest('/v1/me/playlists', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name,
      description,
      public: false,
    }),
  })
  return playlist.id
}

export async function listSpotifyPlaylists() {
  const playlists = await spotifyApiRequest(`/v1/me/playlists`)
  return playlists.items
}

export interface SpotifySavedTrack {
  track?: {
    id?: string | null
    is_local?: boolean
    linked_from?: { id?: string | null }
  } | null
}

export async function* listSpotifyLikedPages(): AsyncGenerator<
  (SpotifySavedTrack | null)[]
> {
  const endpoint = 'https://api.spotify.com/v1/me/tracks'
  let next = endpoint + '?limit=50&offset=0'
  let previousOffset = -1
  while (next) {
    const url = new URL(next, endpoint)
    const offset = url.searchParams.get('offset') || ''
    if (
      url.origin + url.pathname !== endpoint ||
      !/^\d+$/.test(offset) ||
      !Number.isSafeInteger(Number(offset)) ||
      Number(offset) <= previousOffset
    )
      throw new Error('spotify: invalid saved-track pagination')
    previousOffset = Number(offset)
    const page = await spotifyApiRequest(url.pathname + url.search)
    if (!Array.isArray(page.items) || (page.next && !page.items.length))
      throw new Error('spotify: invalid saved-track page')
    yield page.items
    next = page.next
  }
}

export async function addSpotifyTracks(
  playlistId: string,
  trackUris: string[],
) {
  const modification = await spotifyApiRequest(
    `/v1/playlists/${playlistId}/items`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        uris: trackUris,
      }),
    },
  )

  return modification.snapshot_id
}

export async function replaceSpotifyTracks(
  playlistId: string,
  trackUris: string[],
) {
  const uris = [...new Set(trackUris)]
  // Radar currently contains 35 songs. Keep replacement to one atomic request.
  if (
    !uris.length ||
    uris.length > 100 ||
    uris.some((uri) => !/^spotify:track:[a-zA-Z0-9]+$/.test(uri))
  ) {
    throw new Error('spotify: radar replacement requires 1 to 100 valid tracks')
  }
  return spotifyApiRequest(`/v1/playlists/${playlistId}/items`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uris }),
  })
}

export async function readSpotifyPlaylistItems(playlistId: string) {
  const items: any[] = []
  let offset = 0
  while (true) {
    const page = await spotifyApiRequest(
      `/v1/playlists/${playlistId}/items?limit=50&offset=${offset}`,
    )
    items.push(
      ...page.items.map((entry: any) => entry.item || entry.track || null),
    )
    if (!page.next) break
    if (!page.items.length)
      throw new Error('spotify: invalid playlist pagination')
    offset += page.items.length
  }
  return items
}
