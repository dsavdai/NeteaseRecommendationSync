const assert = require('node:assert/strict')
const { test, mock } = require('node:test')
const path = require('node:path')
const api = require('NeteaseCloudMusicApi')

const storePath = require.resolve('../src/store.ts')
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: {
    store: {
      getState: () => ({ netease: { cookie: 'MUSIC_U=unit-test' } }),
      dispatch: (action) => action,
    },
  },
}
const artists = new Map()
let artistCalls = 0
let songs = []
mock.method(api, 'artists', async ({ id }) => {
  artistCalls++
  return { status: 200, body: { code: 200, artist: artists.get(id) } }
})
mock.method(api, 'song_detail', async () => ({
  status: 200,
  body: { code: 200, songs },
}))
mock.method(api, 'playlist_track_all', async () => ({
  status: 200,
  body: { code: 200, songs },
}))
const { enrichNeteaseSong, getNeteasePlayListAllTrack } = require(path.resolve(
  __dirname,
  '../src/api/netease.ts',
))
const base = {
  id: 100,
  name: 'Song',
  artists: ['蔡健雅'],
  artistId: 7214,
  durationMs: 200000,
  album: 'Album',
  reason: '',
}

test('verifies artist ID and name before caching official aliases', async () => {
  artists.set(7214, { id: 7214, name: '蔡健雅', alias: ['Tanya Chua'] })
  const before = artistCalls
  assert((await enrichNeteaseSong(base)).artistAliases.includes('Tanya Chua'))
  await enrichNeteaseSong({ ...base, id: 101 })
  assert.equal(artistCalls - before, 1)
  artists.set(5196, { id: 999, name: '陶喆', alias: ['Incorrect Artist'] })
  assert.deepEqual(
    (await enrichNeteaseSong({ ...base, artistId: 5196, artists: ['陶喆'] }))
      .artistAliases,
    [],
  )
  artists.set(9621, {
    id: 9621,
    name: 'Unrelated Artist',
    alias: ['Incorrect Artist'],
  })
  assert.deepEqual(
    (await enrichNeteaseSong({ ...base, artistId: 9621, artists: ['王菲'] }))
      .artistAliases,
    [],
  )
})

test('enriches old receipts and retains radar duration and original title aliases', async () => {
  songs = [
    {
      id: 100,
      name: 'Song',
      ar: [{ id: 7214, name: '蔡健雅' }],
      al: { name: 'Album' },
      dt: 200000,
      alia: ['Alternate title'],
    },
  ]
  const legacy = await enrichNeteaseSong({
    id: 100,
    name: 'Song',
    artists: ['蔡健雅'],
    album: '',
    reason: '',
  })
  assert.equal(legacy.durationMs, 200000)
  assert.equal(legacy.artistId, 7214)
  assert(legacy.artistAliases.includes('Tanya Chua'))
  const stringId = await enrichNeteaseSong({
    id: '100',
    name: 'Song',
    artists: ['蔡健雅'],
    album: '',
    reason: '',
  })
  assert.equal(stringId.artistId, 7214)
  const radar = await getNeteasePlayListAllTrack(1)
  assert.equal(radar.tracks[0].durationMs, 200000)
  assert.deepEqual(radar.tracks[0].titleAliases, ['Alternate title'])
})
