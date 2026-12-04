const assert = require('node:assert/strict')
const { test, after } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const originalDirectory = process.cwd()
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nrs-radar-'))
const originalId = process.env.SPOTIFY_RADAR_PLAYLIST_ID
const originalDailyId = process.env.SPOTIFY_DAILY_PLAYLIST_ID
process.chdir(temporaryDirectory)
after(() => {
  process.chdir(originalDirectory)
  if (originalId === undefined) delete process.env.SPOTIFY_RADAR_PLAYLIST_ID
  else process.env.SPOTIFY_RADAR_PLAYLIST_ID = originalId
  if (originalDailyId === undefined)
    delete process.env.SPOTIFY_DAILY_PLAYLIST_ID
  else process.env.SPOTIFY_DAILY_PLAYLIST_ID = originalDailyId
})
function replaceModule(name, exports) {
  const filename = require.resolve(name)
  require.cache[filename] = { id: filename, filename, loaded: true, exports }
}
let state, items, calls, owner, multiple, created, mismatch, discover
let dailyListings, dailyTracks, dailySnapshots, progress
function reset() {
  state = { spotify: {} }
  items = [{ uri: 'spotify:track:yesterday' }]
  calls = []
  owner = 'owner'
  multiple = false
  created = 0
  mismatch = false
  discover = true
  dailyListings = undefined
  process.env.SPOTIFY_RADAR_PLAYLIST_ID = 'radarId'
}
replaceModule('../src/store.ts', {
  store: {
    getState: () => state,
    dispatch: (action) => {
      const key = action.type.endsWith('spotifyDailyPlaylistChanged')
        ? 'dailyPlaylist'
        : 'radarPlaylist'
      state.spotify[key] = action.payload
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
      if (dailyListings) return { items: dailyListings, next: null }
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
    if (route === '/v1/playlists/latestDaily') {
      return {
        owner: { id: owner },
        name: 'Netease Daily 2026-12-04',
        description: 'Netease Daily crawled at 2026-12-04T06:10:00+08:00',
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
replaceModule('../src/api/netease.ts', {
  getNeteaseRecommendations: async () => ({
    recommendations: Array.from({ length: 10 }, (_, id) => ({ id })),
    original: {},
  }),
})
replaceModule('../src/modules/spotifyResolver.ts', {
  resolveSpotifySongsFromNeteaseSongs: async () => dailyTracks,
})
replaceModule('../src/action/sync/snapshot.ts', {
  persistDailyRecommendationSynchronizationContext: async (snapshot) =>
    dailySnapshots.push(snapshot),
})
replaceModule('../src/modules/progress.ts', {
  recordProgress: (event, data) => progress.push({ event, data }),
})
replaceModule('../src/modules/logger.ts', {
  logger: { info() {}, warn() {} },
})
const {
  syncDailyRecommendation,
} = require('../src/action/sync/dailyRecommendation.ts')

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
  assert(calls.some(([route]) => route.endsWith('offset=1')))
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

test('daily sync adopts the newest generated playlist, replaces and renames it on each date, and saves both histories', async () => {
  reset()
  delete process.env.SPOTIFY_DAILY_PLAYLIST_ID
  dailyListings = [
    {
      id: 'olderDaily',
      name: 'Netease Daily 2026-12-03',
      description: 'Netease Daily crawled at 2026-12-03',
      owner: { id: owner },
    },
    {
      id: 'latestDaily',
      name: 'Netease Daily 2026-12-04',
      description: null,
      owner: { id: owner },
    },
    {
      id: 'unrelated',
      name: 'Netease Daily 2026-12-05',
      description: 'My music',
      owner: { id: owner },
    },
  ]
  dailySnapshots = []
  progress = []
  for (const day of ['05', '06']) {
    dailyTracks = [
      { id: 'day' + day, uri: 'spotify:track:day' + day, originalId: 1 },
    ]
    const date = '2026-12-' + day
    await syncDailyRecommendation({
      syncId: day,
      nowISO: date + 'T06:10:00+08:00',
      dailyFlushDate: date,
    })
    assert.deepEqual(items, [{ uri: 'spotify:track:day' + day }])
  }
  assert.equal(created, 0)
  assert.equal(
    calls.filter(([route]) => route.startsWith('/v1/me/playlists')).length,
    1,
  )
  assert.deepEqual(
    calls
      .filter(
        ([route, init]) =>
          route === '/v1/playlists/latestDaily' && init?.method === 'PUT',
      )
      .map(([, init]) => JSON.parse(init.body).name),
    ['Netease Daily 2026-12-05', 'Netease Daily 2026-12-06'],
  )
  assert.deepEqual(state.spotify.dailyPlaylist, {
    id: 'latestDaily',
    ownerId: owner,
  })
  assert.deepEqual(
    dailySnapshots.map(
      (snapshot) => snapshot.neteaseRecommendations[1].spotifyId,
    ),
    ['day05', 'day06'],
  )
  assert.deepEqual(
    progress
      .filter(({ event }) => event === 'playlist')
      .map(({ data }) => data.playlistId),
    ['latestDaily', 'latestDaily'],
  )
  dailyTracks = []
  await assert.rejects(
    syncDailyRecommendation({
      syncId: '07',
      nowISO: '2026-12-07T06:10:00+08:00',
      dailyFlushDate: '2026-12-07',
    }),
    /no complete valid replacement/,
  )
  assert.deepEqual(items, [{ uri: 'spotify:track:day06' }])
  assert.equal(dailySnapshots.length, 2)
})
