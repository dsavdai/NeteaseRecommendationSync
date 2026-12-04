const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { test, after } = require('node:test')
const { DatabaseSync } = require('node:sqlite')

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'nrs-monitor-test-'))
process.env.NRS_MONITOR_DIR = path.join(temporary, 'events')
const { startRun, record, readRuns } = require('./monitor-state.cjs')
const { createMonitorServer, readHistory } = require('./monitor-server.cjs')
const { runProgressTask } = require('../src/modules/progress.ts')
after(() => {
  assert(
    path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep),
  )
  fs.rmSync(temporary, { recursive: true, force: true })
})

const song = {
  id: 3384272710,
  name: '<script>alert(1)</script>',
  artists: ['Artist'],
}
const track = { id: 'safeTrack', name: 'Song', artists: [{ name: 'Artist' }] }

test('records only selected fields and counts each song once', () => {
  const id = startRun('daily')
  record('recommendations', { total: 2, stage: 'matching' }, id)
  record('song-start', { song, index: 0, accessToken: 'PRIVATE_TOKEN' }, id)
  record(
    'song-result',
    { song, track: { ...track, cookie: 'PRIVATE_COOKIE' }, index: 0 },
    id,
  )
  record('song-result', { song, track, index: 0 }, id)
  record(
    'song-result',
    { song: { ...song, id: 2 }, reason: 'no-confident-match', index: 1 },
    id,
  )
  record('finish', { status: 'completed' }, id)
  const run = readRuns().find((run) => run.id === id)
  assert.equal(run.status, 'completed')
  assert.equal(run.total, 2)
  assert.equal(run.processed, 2)
  assert.equal(run.matched, 1)
  assert.equal(run.skipped, 1)
  assert.equal(run.songs[0].source.id, '3384272710')
  const serialized = fs.readFileSync(
    path.join(process.env.NRS_MONITOR_DIR, id + '.jsonl'),
    'utf8',
  )
  assert(!serialized.includes('PRIVATE_TOKEN'))
  assert(!serialized.includes('PRIVATE_COOKIE'))
})

test('preserves the latest state across incomplete writes and process failures', () => {
  const id = startRun('verify')
  record('stage', { stage: 'netease-auth' }, id)
  record('finish', { status: 'failed' }, id)
  fs.appendFileSync(
    path.join(process.env.NRS_MONITOR_DIR, id + '.jsonl'),
    '{"type":',
  )
  const run = readRuns().find((run) => run.id === id)
  assert.equal(run.stage, 'netease-auth')
  assert.equal(run.status, 'failed')
  assert(run.finishedAt)
  assert.equal(run.songs.length, 0)
})

test('keeps daily recommendations and radar counts and outcomes independent', () => {
  const id = startRun('daily')
  record('task-start', { mode: 'daily' }, id)
  record('recommendations', { total: 2, stage: 'matching' }, id)
  record('song-result', { song, track, index: 0 }, id)
  record('song-result', { song: { ...song, id: 2 }, index: 1 }, id)
  record('task-finish', { mode: 'daily', status: 'completed' }, id)
  record('task-start', { mode: 'radar' }, id)
  record('recommendations', { total: 3, stage: 'matching' }, id)
  record('song-result', { song, index: 0 }, id)
  record('task-finish', { mode: 'radar', status: 'failed' }, id)
  record('finish', { status: 'failed' }, id)
  const tasks = readRuns().filter((run) => run.id.startsWith(id))
  assert.equal(tasks.length, 2)
  const daily = tasks.find((run) => run.mode === 'daily')
  const radar = tasks.find((run) => run.mode === 'radar')
  assert.equal(daily.total, 2)
  assert.equal(daily.matched, 1)
  assert.equal(daily.skipped, 1)
  assert.equal(daily.status, 'completed')
  assert.equal(radar.total, 3)
  assert.equal(radar.matched, 0)
  assert.equal(radar.skipped, 1)
  assert.equal(radar.status, 'failed')
})

test('records missing radar as skipped and propagates genuine task errors', async () => {
  const id = startRun('radar')
  process.env.NRS_MONITOR_RUN_ID = id
  try {
    await runProgressTask('radar', async () => {
      record('stage', { stage: 'radar-not-found' }, id)
      return false
    })
    const skipped = readRuns().find((run) => run.id.startsWith(id))
    assert.equal(skipped.status, 'skipped')
    assert.equal(skipped.stage, 'radar-not-found')
    await assert.rejects(
      runProgressTask('radar', async () => {
        throw new Error('task failed')
      }),
      /task failed/,
    )
    const failed = readRuns()
      .filter((run) => run.id.startsWith(id))
      .find((run) => run.status === 'failed')
    assert(failed)
  } finally {
    delete process.env.NRS_MONITOR_RUN_ID
  }
})

test('recovers corrected history with large NetEase IDs', () => {
  const dbPath = path.join(temporary, 'history.sqlite')
  const database = new DatabaseSync(dbPath)
  database.exec(
    'CREATE TABLE synchronizations (id TEXT, createdAt INTEGER);' +
      'CREATE TABLE synchronization_netease_songs (id INTEGER, syncId TEXT, neteaseId BIGINT, name TEXT, artists TEXT);' +
      'CREATE TABLE synchronization_spotify_songs (syncId TEXT, neteaseId BIGINT, spotifyId TEXT, name TEXT, artists TEXT);',
  )
  database
    .prepare('INSERT INTO synchronizations VALUES (?, ?)')
    .run('saved', Date.now())
  database
    .prepare('INSERT INTO synchronization_netease_songs VALUES (?, ?, ?, ?, ?)')
    .run(1, 'saved', 3384272710, 'Source', '["Artist"]')
  database
    .prepare('INSERT INTO synchronization_netease_songs VALUES (?, ?, ?, ?, ?)')
    .run(2, 'saved', 3384272711, 'Skipped', '["Artist"]')
  database
    .prepare('INSERT INTO synchronization_spotify_songs VALUES (?, ?, ?, ?, ?)')
    .run('saved', 3384272710, 'safeTrack', 'Target', '["Artist"]')
  database.close()
  const [run] = readHistory(dbPath)
  assert.equal(run.historical, true)
  assert.equal(run.matched, 1)
  assert.equal(run.skipped, 1)
  assert.equal(run.songs[0].source.id, '3384272710')
})

test('serves changing progress while restricting HTTP access to dashboard data', async (context) => {
  const server = createMonitorServer({
    databasePath: path.join(temporary, 'missing.sqlite'),
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const id = startRun('daily')
  record('recommendations', { total: 1 }, id)
  const before = await (await fetch(origin + '/api/runs')).json()
  assert.equal(before.runs.find((run) => run.id === id).processed, 0)
  record('song-result', { song, track }, id)
  const response = await fetch(origin + '/api/runs')
  const after = await response.json()
  assert.equal(after.runs.find((run) => run.id === id).matched, 1)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert(
    (await fetch(origin)).headers
      .get('content-security-policy')
      .includes("script-src 'self'"),
  )
  assert.equal((await fetch(origin + '/fonts/dm-sans.ttf')).status, 200)
  for (const route of ['/.env', '/state/store.json', '/prisma/db.sqlite']) {
    assert.equal((await fetch(origin + route)).status, 404)
  }
  assert.equal(
    (await fetch(origin + '/api/runs', { method: 'POST' })).status,
    405,
  )
})
