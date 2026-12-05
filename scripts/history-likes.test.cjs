const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { test } = require('node:test')
const { PrismaClient } = require('@prisma/client')

function replaceModule(name, exports) {
  const filename = require.resolve(name)
  require.cache[filename] = { id: filename, filename, loaded: true, exports }
}

test('history migration integrates Spotify pagination, SQLite checkpoints and a read-only preview', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nrs-likes-'))
  const filename = path.join(directory, 'test.sqlite')
  const db = new DatabaseSync(filename)
  const prisma = new PrismaClient({
    datasources: { db: { url: 'file:' + filename } },
  })
  t.after(async () => {
    await prisma.$disconnect()
    db.close()
    await fs.rm(directory, { recursive: true, force: true })
  })
  db.exec(`
    CREATE TABLE synchronization_spotify_songs (
      id INTEGER PRIMARY KEY, spotifyId TEXT, neteaseId BIGINT, liked BOOLEAN,
      syncId TEXT DEFAULT 'test', name TEXT DEFAULT '', artists TEXT DEFAULT '', album TEXT DEFAULT ''
    );
    CREATE TABLE synchronization_netease_songs (
      id INTEGER PRIMARY KEY, neteaseId BIGINT, liked BOOLEAN DEFAULT FALSE
    );
    INSERT INTO synchronization_netease_songs (neteaseId) VALUES (1),(2),(3),(4),(5),(6),(7);
    INSERT INTO synchronization_spotify_songs (spotifyId, neteaseId, liked) VALUES
      ('old',1,FALSE), ('duplicateTarget',1,FALSE), ('liked',2,FALSE),
      ('checkpoint',3,TRUE), ('alias',3,FALSE), ('conflict',4,FALSE),
      ('conflict',5,FALSE), ('relinked',6,FALSE), ('last',7,FALSE);
  `)

  const entry = (id) => ({ track: { id } })
  const firstPage = [
    null,
    { track: { id: 'local', is_local: true } },
    entry('liked'),
    entry('alias'),
    entry('conflict'),
  ]
  const pages = [
    firstPage.concat(
      Array.from({ length: 45 }, (_, i) => entry('unmapped' + i)),
    ),
    ...Array.from({ length: 3 }, () => Array(50).fill(entry('unmapped0'))),
    [
      entry('old'),
      entry('duplicateTarget'),
      entry('old'),
      {
        track: { id: 'playable', linked_from: { id: 'relinked' } },
      },
      entry('last'),
    ],
  ]
  const offsets = []
  let brokenPagination = false
  let spotifyRateLimited = true
  const liked = new Set([2])
  const writes = []
  const waits = []
  const progress = []
  let ambiguousFailure = true
  let holdWrite
  const now = 1700000000000
  t.mock.timers.enable({ apis: ['Date'], now })
  replaceModule('../src/modules/logger.ts', {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  })
  replaceModule('../src/action/spotifyAuth.ts', {})
  replaceModule('../src/store.ts', {
    store: {
      getState: () => ({
        spotify: { auth: { accessToken: 'test', expiresAt: Infinity } },
      }),
    },
  })
  t.mock.method(require('node:timers/promises'), 'setTimeout', async (ms) => {
    waits.push(ms)
    t.mock.timers.tick(ms)
  })
  replaceModule('../src/modules/progress.ts', {
    recordProgress: (event) => progress.push(event),
  })
  replaceModule('../src/prisma.ts', { prisma })
  replaceModule('../src/api/netease.ts', {
    getNeteaseLikedSongIds: async (uid) => {
      assert.equal(uid, 100)
      return [...liked]
    },
    likeNeteaseMusic: async (id, like) => {
      assert.equal(like, true)
      writes.push(id)
      if (holdWrite) await holdWrite
      liked.add(id)
      if (id === 6 && ambiguousFailure)
        throw new Error('connection closed after write')
    },
  })
  replaceModule('node-fetch', {
    __esModule: true,
    default: async (href, init) => {
      const url = new URL(href)
      assert.equal(url.pathname, '/v1/me/tracks')
      assert.equal(init.method, undefined)
      assert.equal(url.searchParams.get('limit'), '50')
      if (spotifyRateLimited) {
        spotifyRateLimited = false
        return { status: 429, headers: { get: () => '2' } }
      }
      const offset = Number(url.searchParams.get('offset'))
      offsets.push(offset)
      const index = offset / 50
      url.searchParams.set('offset', String(offset + 50))
      return {
        status: 200,
        text: async () =>
          JSON.stringify({
            items: pages[index],
            next: brokenPagination ? href : pages[index + 1] ? url.href : null,
          }),
      }
    },
  })
  const { dispatchMigrateLikes } = require('../src/action/migrateLikes.ts')
  const checkpoints = () =>
    db
      .prepare(
        'SELECT neteaseId FROM synchronization_spotify_songs WHERE liked ORDER BY neteaseId',
      )
      .all()
      .map((row) => row.neteaseId)

  assert.deepEqual(await dispatchMigrateLikes('preview', 100), {
    pages: 5,
    scanned: 205,
    unavailable: 2,
    duplicateSpotify: 151,
    unmapped: 45,
    conflicting: 1,
    previouslyMigrated: 1,
    duplicateNetease: 1,
    alreadyLiked: 1,
    pending: 3,
    written: 0,
  })
  assert.deepEqual(offsets, [0, 50, 100, 150, 200])
  assert.deepEqual(writes, [])
  assert.deepEqual(progress, [])
  assert.deepEqual(checkpoints(), [3])
  assert.deepEqual(waits, [2000])

  assert.equal((await dispatchMigrateLikes('recent', 100)).scanned, 200)
  assert.deepEqual(writes, [])

  const previousEnable = process.env.NRS_ENABLE_HISTORY_LIKES
  t.after(() => {
    if (previousEnable === undefined)
      delete process.env.NRS_ENABLE_HISTORY_LIKES
    else process.env.NRS_ENABLE_HISTORY_LIKES = previousEnable
  })
  delete process.env.NRS_ENABLE_HISTORY_LIKES
  await assert.rejects(dispatchMigrateLikes('history', 100), /enablement/)
  process.env.NRS_ENABLE_HISTORY_LIKES = 'true'

  brokenPagination = true
  await assert.rejects(dispatchMigrateLikes('history', 100), /pagination/)
  assert.deepEqual(writes, [])
  brokenPagination = false

  let release
  holdWrite = new Promise((resolve) => {
    release = resolve
  })
  const interrupted = dispatchMigrateLikes('history', 100)
  await assert.rejects(dispatchMigrateLikes('history', 100), /running/)
  release()
  await assert.rejects(interrupted, /connection closed/)
  assert.deepEqual(writes, [1, 6])
  assert.deepEqual(checkpoints(), [1, 1, 3])
  assert.deepEqual(
    db
      .prepare(
        'SELECT neteaseId FROM synchronization_netease_songs WHERE liked',
      )
      .all()
      .map((row) => row.neteaseId),
    [1],
  )

  ambiguousFailure = false
  assert.equal((await dispatchMigrateLikes('history', 100)).written, 1)
  assert.deepEqual(writes, [1, 6, 7])
  assert.deepEqual(waits, [2000, 15000, 15000])
  assert.equal((await dispatchMigrateLikes('preview', 100)).pending, 0)
  assert.equal((await dispatchMigrateLikes('history', 100)).written, 0)
  assert.deepEqual(writes, [1, 6, 7])
})
