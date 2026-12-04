const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const directory =
  process.env.NRS_MONITOR_DIR || path.resolve(__dirname, '../state/monitor')

function cleanText(value) {
  return String(value || '')
    .replace(/[\r\n]/g, ' ')
    .slice(0, 240)
}

function cleanSong(song) {
  if (!song) return undefined
  return {
    id: cleanText(song.id),
    name: cleanText(song.name),
    artists: (song.artists || [])
      .map((artist) => cleanText(artist.name || artist))
      .slice(0, 10),
  }
}

function record(type, data = {}, runId = process.env.NRS_MONITOR_RUN_ID) {
  if (!/^[a-zA-Z0-9-]+$/.test(runId || '')) return
  // Only explicitly selected progress fields are persisted or exposed by the web server.
  const detail = {
    mode: data.mode,
    stage: data.stage,
    total: data.total,
    index: data.index,
    count: data.count,
    song: cleanSong(data.song),
    track: cleanSong(data.track),
    reason: data.reason,
    playlistId: data.playlistId,
    syncId: data.syncId,
    status: data.status,
  }
  try {
    fs.mkdirSync(directory, { recursive: true })
    fs.appendFileSync(
      path.join(directory, runId + '.jsonl'),
      JSON.stringify({ type, at: new Date().toISOString(), data: detail }) +
        '\n',
    )
  } catch {
    // A monitoring failure must not interrupt music synchronization.
    process.stderr.write('Progress recording unavailable.\n')
  }
}

function startRun(mode) {
  const id = Date.now() + '-' + randomUUID()
  record('start', { mode }, id)
  return id
}

function summarizeRun(id, events) {
  if (!events.length || events[0].type !== 'start') return null
  const run = {
    id,
    mode: events[0].data.mode,
    status: 'running',
    stage: 'starting',
    startedAt: events[0].at,
    updatedAt: events[0].at,
    total: 0,
    matched: 0,
    skipped: 0,
    processed: 0,
    songs: [],
    events: [],
  }
  const songs = new Map()
  for (const event of events) {
    const data = event.data || {}
    run.updatedAt = event.at
    if (data.stage) run.stage = data.stage
    if (event.type === 'recommendations') {
      run.total = data.total
      songs.clear()
    }
    if (event.type === 'song-start' || event.type === 'song-result') {
      const previous = songs.get(data.song.id)
      songs.set(data.song.id, {
        ...previous,
        source: data.song,
        target: data.track,
        status:
          event.type === 'song-start'
            ? 'searching'
            : data.track
            ? 'matched'
            : 'skipped',
        reason: data.reason,
        index: data.index ?? previous?.index,
      })
    }
    if (data.playlistId && /^[a-zA-Z0-9]+$/.test(data.playlistId))
      run.playlistId = data.playlistId
    if (data.syncId) run.syncId = data.syncId
    if (event.type === 'likes-result') run.migrated = data.count
    if (event.type === 'finish') {
      run.status = data.status
      run.finishedAt = event.at
    }
    if (!['heartbeat', 'song-start'].includes(event.type))
      run.events.push(event)
  }
  run.songs = [...songs.values()]
  run.matched = run.songs.filter((song) => song.status === 'matched').length
  run.skipped = run.songs.filter((song) => song.status === 'skipped').length
  run.processed = run.matched + run.skipped
  run.events = run.events.slice(-80)
  return run
}

function readRuns() {
  if (!fs.existsSync(directory)) return []
  return fs
    .readdirSync(directory)
    .filter((name) => /^[a-zA-Z0-9-]+\.jsonl$/.test(name))
    .sort()
    .reverse()
    .slice(0, 30)
    .flatMap((name) => {
      const events = fs
        .readFileSync(path.join(directory, name), 'utf8')
        .split('\n')
        .flatMap((line) => {
          try {
            return [JSON.parse(line)]
          } catch {
            return []
          }
        })
      return summarizeRuns(name.replace('.jsonl', ''), events)
    })
}

function summarizeRuns(id, events) {
  if (!events.some((event) => event.type === 'task-start')) {
    const run = summarizeRun(id, events)
    return run ? [run] : []
  }
  const tasks = []
  let current = null
  for (const event of events) {
    if (event.type === 'task-start') {
      current = {
        id: id + '-' + event.data.mode + '-' + tasks.length,
        events: [
          { type: 'start', at: event.at, data: { mode: event.data.mode } },
        ],
      }
      tasks.push(current)
    } else if (current && event.type === 'task-finish') {
      current.events.push({
        type: 'finish',
        at: event.at,
        data: { status: event.data.status },
      })
      current = null
    } else if (current) {
      current.events.push(event)
    }
  }
  return tasks.map((task) => summarizeRun(task.id, task.events)).filter(Boolean)
}

module.exports = { record, startRun, summarizeRun, summarizeRuns, readRuns }
