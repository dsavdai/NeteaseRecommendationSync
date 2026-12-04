const assert = require('node:assert/strict')
const { test } = require('node:test')

function replaceModule(name, exports) {
  const filename = require.resolve(name)
  require.cache[filename] = { id: filename, filename, loaded: true, exports }
}

let enriched = false
let targetDuration = 240000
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
  default: async () => {
    assert.equal(
      enriched,
      true,
      'legacy metadata must be enriched before accepting search results',
    )
    return {
      status: 200,
      json: async () => ({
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
const { searchSpotify } = require('../src/api/spotify.ts')

test('enriches old records before selecting a candidate and rejects a different recording length', async () => {
  assert.equal(await searchSpotify(source), null)
  enriched = false
  targetDuration = 200000
  assert.equal((await searchSpotify(source)).id, 'track')
})
