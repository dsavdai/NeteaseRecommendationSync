const assert = require('node:assert/strict')
const { test, after } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const originalDirectory = process.cwd()
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nrs-radar-'))
const originalId = process.env.SPOTIFY_RADAR_PLAYLIST_ID
process.chdir(temporaryDirectory)
after(() => {
  process.chdir(originalDirectory)
  if (originalId === undefined) delete process.env.SPOTIFY_RADAR_PLAYLIST_ID
  else process.env.SPOTIFY_RADAR_PLAYLIST_ID = originalId
})
function replaceModule(name, exports) {
  const filename = require.resolve(name)
  require.cache[filename] = { id: filename, filename, loaded: true, exports }
}
let state, items, calls, owner, multiple, created, mismatch, discover
function reset() {
  state = { spotify: {} }
  items = [{ uri: 'spotify:track:yesterday' }]
  calls = []
  owner = 'owner'
  multiple = false
  created = 0
  mismatch = false
  discover = true
  process.env.SPOTIFY_RADAR_PLAYLIST_ID = 'radarId'
}
replaceModule('../src/store.ts', {
  store: {
    getState: () => state,
    dispatch: (action) => {
      state.spotify.radarPlaylist = action.payload
    },
  },
})
replaceModule('../src/api/spotify.ts', {
  createSpotifyPlaylist: async () => {
    created++
    items = []
    return 'radarId'
  },
  readSpotifyPlaylistItems: async () => items,
  replaceSpotifyTracks: async (id, uris) => {
    calls.push(['replace', id, uris])
    items = uris.map((uri) => ({ uri }))
    if (mismatch) items.push({ uri: 'spotify:track:yesterday' })
  },
  spotifyApiRequest: async (route, init) => {
    calls.push([route, init])
    if (route === '/v1/me') return { id: 'owner' }
    if (route.startsWith('/v1/me/playlists')) {
      if (!discover) return { items: [], next: null }
      if (route.endsWith('offset=0'))
        return { items: [{ name: 'Other playlist' }], next: 'next' }
      const entry = {
        id: 'radarId',
        name: '网易云私人雷达',
        owner: { id: 'owner' },
      }
      return {
        items: multiple ? [entry, { ...entry, id: 'ambiguous' }] : [entry],
        next: null,
      }
    }
    if (route === '/v1/playlists/radarId')
      return {
        owner: { id: owner },
        snapshot_id: 'old-snapshot',
        description: 'Append only',
      }
    throw Error('Unexpected route ' + route)
  },
})
const { refreshRadarPlaylist } = require('../src/modules/radarPlaylist.ts')

test('removes yesterday tracks, keeps today order, saves a backup and makes retries idempotent', async () => {
  reset()
  const uris = [
    'spotify:track:today1',
    'spotify:track:today2',
    'spotify:track:today1',
  ]
  assert.deepEqual(await refreshRadarPlaylist(uris, '2026-12-04'), {
    playlistId: 'radarId',
    count: 2,
  })
  assert.deepEqual(
    items.map((item) => item.uri),
    uris.slice(0, 2),
  )
  assert.deepEqual(state.spotify.radarPlaylist, {
    id: 'radarId',
    ownerId: 'owner',
  })
  const backups = fs.readdirSync('state/radar-backups')
  const backup = JSON.parse(
    fs.readFileSync(path.join('state/radar-backups', backups[0]), 'utf8'),
  )
  assert.deepEqual(backup.previousUris, ['spotify:track:yesterday'])
  assert.deepEqual(backup.replacementUris, uris.slice(0, 2))
  await refreshRadarPlaylist(uris, '2026-12-04')
  assert.equal(calls.filter((call) => call[0] === 'replace').length, 1)
  assert(
    calls.some(
      ([route, init]) =>
        route === '/v1/playlists/radarId' &&
        init?.method === 'PUT' &&
        JSON.parse(init.body).description.includes('每日覆盖更新'),
    ),
  )
})

test('finds an existing owned radar on later pages and reuses the saved binding', async () => {
  reset()
  delete process.env.SPOTIFY_RADAR_PLAYLIST_ID
  await refreshRadarPlaylist(['spotify:track:today'], '2026-12-04')
  assert(calls.some(([route]) => route.endsWith('offset=50')))
  assert.equal(created, 0)
  const listCalls = calls.filter(([route]) =>
    route.startsWith('/v1/me/playlists'),
  ).length
  await refreshRadarPlaylist(['spotify:track:tomorrow'], '2026-12-05')
  assert.equal(
    calls.filter(([route]) => route.startsWith('/v1/me/playlists')).length,
    listCalls,
  )
  assert.deepEqual(items, [{ uri: 'spotify:track:tomorrow' }])
})

test('refuses empty, oversized, invalid, ambiguous and foreign replacements before changing tracks', async () => {
  reset()
  await assert.rejects(refreshRadarPlaylist([], '2026-12-04'))
  await assert.rejects(
    refreshRadarPlaylist(
      Array.from({ length: 101 }, (_, index) => 'spotify:track:t' + index),
      '2026-12-04',
    ),
  )
  await assert.rejects(refreshRadarPlaylist(['invalid'], '2026-12-04'))
  assert.equal(calls.length, 0)
  owner = 'another-account'
  await assert.rejects(
    refreshRadarPlaylist(['spotify:track:today'], '2026-12-04'),
  )
  delete process.env.SPOTIFY_RADAR_PLAYLIST_ID
  owner = 'owner'
  multiple = true
  await assert.rejects(
    refreshRadarPlaylist(['spotify:track:today'], '2026-12-04'),
  )
  assert.equal(calls.filter((call) => call[0] === 'replace').length, 0)
  assert.deepEqual(items, [{ uri: 'spotify:track:yesterday' }])
})

test('creates a missing radar only once and rejects a mismatched read-back', async () => {
  reset()
  delete process.env.SPOTIFY_RADAR_PLAYLIST_ID
  discover = false
  mismatch = true
  await assert.rejects(
    refreshRadarPlaylist(['spotify:track:today'], '2026-12-04'),
    /verification failed/,
  )
  assert.equal(created, 1)
  assert(
    !calls.some(
      ([route, init]) =>
        route === '/v1/playlists/radarId' && init?.method === 'PUT',
    ),
  )
  mismatch = false
  await refreshRadarPlaylist(['spotify:track:today'], '2026-12-04')
  assert.equal(created, 1)
  assert.deepEqual(items, [{ uri: 'spotify:track:today' }])
})
