const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const { readRuns } = require('./monitor-state.cjs')

const root = path.resolve(__dirname, '..')
const webRoot = path.join(root, 'monitor')

function readHistory(databasePath) {
  if (!fs.existsSync(databasePath)) return []
  const database = new DatabaseSync(databasePath, { readOnly: true })
  try {
    const synchronizations = database
      .prepare(
        'SELECT id, createdAt FROM synchronizations ORDER BY createdAt DESC LIMIT 10',
      )
      .all()
    return synchronizations.map((sync) => {
      const rows = database
        .prepare(
          'SELECT n.neteaseId AS sourceId, n.name AS sourceName, n.artists AS sourceArtists, ' +
            'p.spotifyId AS targetId, p.name AS targetName, p.artists AS targetArtists ' +
            'FROM synchronization_netease_songs n LEFT JOIN synchronization_spotify_songs p ' +
            'ON p.syncId = n.syncId AND p.neteaseId = n.neteaseId WHERE n.syncId = ? ORDER BY n.id',
        )
        .all(sync.id)
      const songs = rows.map((row, index) => ({
        index,
        source: {
          id: String(row.sourceId),
          name: row.sourceName,
          artists: JSON.parse(row.sourceArtists),
        },
        target: row.targetId
          ? {
              id: row.targetId,
              name: row.targetName,
              artists: JSON.parse(row.targetArtists),
            }
          : undefined,
        status: row.targetId ? 'matched' : 'skipped',
        reason: row.targetId ? undefined : 'no-saved-match',
      }))
      const at = new Date(sync.createdAt).toISOString()
      return {
        id: 'history-' + sync.id,
        syncId: sync.id,
        mode: 'daily',
        historical: true,
        status: 'completed',
        stage: 'saved',
        startedAt: at,
        updatedAt: at,
        finishedAt: at,
        total: songs.length,
        processed: songs.length,
        matched: songs.filter((song) => song.target).length,
        skipped: songs.filter((song) => !song.target).length,
        songs,
        events: [{ type: 'history', at, data: {} }],
      }
    })
  } finally {
    database.close()
  }
}

function createMonitorServer(options = {}) {
  const databasePath =
    options.databasePath || path.join(root, 'prisma/db.sqlite')
  return http.createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'",
    )
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    const pathname = new URL(request.url, 'http://localhost').pathname
    if (pathname === '/api/runs') {
      try {
        const payload = readPayload(databasePath)
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
        })
        response.end(JSON.stringify(payload))
      } catch {
        response.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
        })
        response.end(
          JSON.stringify({ error: '进度数据暂时无法读取，正在重试。' }),
        )
      }
      return
    }
    const files = {
      '/': ['index.html', 'text/html'],
      '/index.html': ['index.html', 'text/html'],
      '/monitor.css': ['monitor.css', 'text/css'],
      '/monitor.js': ['monitor.js', 'text/javascript'],
      '/fonts/dm-sans.ttf': ['fonts/dm-sans.ttf', 'font/ttf'],
    }
    const file = files[pathname]
    if (!file) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' })
    response.end(
      request.method === 'HEAD'
        ? undefined
        : fs.readFileSync(path.join(webRoot, file[0])),
    )
  })
}

if (require.main === module) {
  const host = process.env.MONITOR_HOST || '127.0.0.1'
  const port = Number(process.env.MONITOR_PORT || 3060)
  const server = createMonitorServer()
  server.on('error', (error) => {
    console.error('Monitor failed:', error.code)
    process.exitCode = 1
  })
  server.listen(port, host, () =>
    console.log('Music monitor: http://' + host + ':' + port),
  )
}

function readPayload(databasePath = path.join(root, 'prisma/db.sqlite')) {
  const live = readRuns()
  const syncIds = new Set(
    live.filter((run) => run.syncId).map((run) => run.syncId),
  )
  const history = readHistory(databasePath).filter(
    (run) => !syncIds.has(run.syncId),
  )
  return {
    instance: process.env.MONITOR_INSTANCE || os.hostname(),
    serverTime: new Date().toISOString(),
    refreshSeconds: 2,
    runs: [...live, ...history]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 30),
  }
}

module.exports = { createMonitorServer, readHistory, readPayload }
