const assert = require('node:assert/strict')
const { test } = require('node:test')

function replaceModule(name, exports) {
  const filename = require.resolve(name)
  require.cache[filename] = { id: filename, filename, loaded: true, exports }
}

let enriched = false
let targetDuration = 240000
let requestHandler
const source = {
  id: 1,
  name: 'Song',
  artists: ['Artist'],
  album: '',
  reason: '',
}
replaceModule('../src/api/netease.ts', {
  enrichNeteaseSong: async (song) => {
    enriched = true
    return { ...song, artistId: 100, durationMs: 200000, album: 'Album' }
  },
})
replaceModule('../src/action/spotifyAuth.ts', {
  refreshSpotifyAccessToken: async () => {},
})
replaceModule('../src/modules/logger.ts', {
  logger: { debug() {}, info() {}, warn() {}, error() {} },
})
replaceModule('../src/store.ts', {
  store: {
    getState: () => ({
      spotify: { auth: { accessToken: 'unit-test', expiresAt: Infinity } },
    }),
  },
})
replaceModule('node-fetch', {
  __esModule: true,
  default: async (url, init) => {
    if (requestHandler) return requestHandler(url, init)
    assert.equal(
      enriched,
      true,
      'legacy metadata must be enriched before accepting search results',
    )
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          tracks: {
            next: null,
            items: [
              {
                id: 'track',
                uri: 'spotify:track:track',
                name: 'Song',
                artists: [{ name: 'Artist' }],
                album: { name: 'Album' },
                duration_ms: targetDuration,
              },
            ],
          },
        }),
    }
  },
})
const {
  searchSpotify,
  replaceSpotifyTracks,
  readSpotifyPlaylistItems,
  spotifyApiRequest,
} = require('../src/api/spotify.ts')

test('enriches old records before selecting a candidate and rejects a different recording length', async () => {
  assert.equal(await searchSpotify(source), null)
  enriched = false
  targetDuration = 200000
  assert.equal((await searchSpotify(source)).id, 'track')
})

test('replaces the entire playlist with deduplicated URIs and accepts empty success responses', async () => {
  const requests = []
  requestHandler = async (url, init) => {
    requests.push({ url, ...init })
    return { status: 200, text: async () => '' }
  }
  await replaceSpotifyTracks('radar', [
    'spotify:track:a',
    'spotify:track:b',
    'spotify:track:a',
  ])
  assert.equal(requests[0].method, 'PUT')
  assert.equal(
    requests[0].url,
    'https://api.spotify.com/v1/playlists/radar/items',
  )
  assert.deepEqual(JSON.parse(requests[0].body), {
    uris: ['spotify:track:a', 'spotify:track:b'],
  })
  await spotifyApiRequest('/v1/playlists/radar', { method: 'PUT' })
  const count = requests.length
  await assert.rejects(replaceSpotifyTracks('radar', []))
  await assert.rejects(replaceSpotifyTracks('radar', ['not-a-track']))
  await assert.rejects(
    replaceSpotifyTracks(
      'radar',
      Array.from({ length: 101 }, (_, index) => 'spotify:track:t' + index),
    ),
  )
  assert.equal(requests.length, count)
  requestHandler = undefined
})

test('reads all playlist pages using both Spotify item response formats', async () => {
  const paths = []
  requestHandler = async (url) => {
    paths.push(url)
    const second = url.endsWith('offset=2')
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          items: second
            ? [{ item: { uri: 'spotify:track:c' } }]
            : [
                { track: { uri: 'spotify:track:a' } },
                { item: { uri: 'spotify:track:b' } },
              ],
          next: second ? null : 'next-page',
        }),
    }
  }
  const items = await readSpotifyPlaylistItems('radar')
  assert.deepEqual(
    items.map((item) => item.uri),
    ['spotify:track:a', 'spotify:track:b', 'spotify:track:c'],
  )
  assert.equal(paths.length, 2)
  requestHandler = undefined
})
