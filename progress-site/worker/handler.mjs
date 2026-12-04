const objectKey = 'music-progress/latest.json'
const maxBytes = 1024 * 1024

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function text(value, max = 240) {
  return typeof value === 'string' ? value.replace(/[\r\n]/g, ' ').slice(0, max) : ''
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return undefined
  return new Date(value).toISOString()
}

function song(value) {
  if (!value || typeof value !== 'object') return undefined
  return {
    id: text(String(value.id || '')),
    name: text(value.name),
    artists: Array.isArray(value.artists) ? value.artists.slice(0, 10).map((artist) => text(artist)) : [],
  }
}

export function sanitizeSnapshot(input) {
  if (!input || !Array.isArray(input.runs) || input.runs.length > 30) throw new Error('Invalid runs')
  const capturedAt = timestamp(input.serverTime)
  if (!capturedAt || Math.abs(Date.now() - Date.parse(capturedAt)) > 5 * 60 * 1000) {
    throw new Error('Invalid capture time')
  }
  const runs = input.runs.map((run) => {
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(run.id || '') ||
        !['daily', 'radar', 'likes', 'verify'].includes(run.mode) ||
        !['running', 'completed', 'failed', 'cancelled', 'skipped'].includes(run.status) ||
        !timestamp(run.startedAt) || !timestamp(run.updatedAt) ||
        !Array.isArray(run.songs) || run.songs.length > 1000) throw new Error('Invalid run')
    return {
      id: run.id, mode: run.mode, status: run.status, stage: text(run.stage),
      startedAt: timestamp(run.startedAt), updatedAt: timestamp(run.updatedAt),
      finishedAt: timestamp(run.finishedAt), historical: run.historical === true,
      playlistId: /^[a-zA-Z0-9]{1,80}$/.test(run.playlistId || '') ? run.playlistId : undefined,
      total: count(run.total), matched: count(run.matched), skipped: count(run.skipped),
      processed: count(run.processed), migrated: count(run.migrated),
      songs: run.songs.map((item) => {
        if (!item.source || !['matched', 'skipped', 'searching'].includes(item.status)) throw new Error('Invalid song')
        return { source: song(item.source), target: song(item.target), status: item.status, index: count(item.index), reason: text(item.reason) }
      }),
      events: (Array.isArray(run.events) ? run.events : []).slice(-80).map((event) => ({
        type: text(event.type, 40), at: timestamp(event.at),
        data: {
          mode: text(event.data?.mode, 30), stage: text(event.data?.stage, 50),
          status: text(event.data?.status, 30), reason: text(event.data?.reason),
          total: count(event.data?.total), count: count(event.data?.count),
          song: song(event.data?.song), track: song(event.data?.track),
        },
      })),
    }
  })
  return { instance: text(input.instance) || 'Dot 云电脑', sourceUpdatedAt: capturedAt, runs }
}

async function readBounded(request) {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new Error('Too large')
  const reader = request.body?.getReader()
  if (!reader) throw new Error('Body required')
  let length = 0
  const chunks = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.length
    if (length > maxBytes) { await reader.cancel(); throw new Error('Too large') }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  return JSON.parse(new TextDecoder().decode(bytes))
}

export async function handleRequest(request, env, assets = {}) {
  const pathname = new URL(request.url).pathname
  // The Sites owner-private policy authenticates every request before dispatch.
  // Service callers use the platform's scoped OAI-Sites-Authorization credential.
  if (pathname === '/api/progress' && request.method === 'POST') {
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'Expected JSON' }, 415)
    let snapshot
    try { snapshot = sanitizeSnapshot(await readBounded(request)) } catch {
      return json({ error: 'Invalid progress snapshot' }, 400)
    }
    if (!env.BUCKET) return json({ error: 'Progress storage is unavailable' }, 503)
    const existing = await env.BUCKET.get(objectKey)
    if (existing) {
      const previous = await existing.json()
      if (Date.parse(previous.sourceUpdatedAt) > Date.parse(snapshot.sourceUpdatedAt)) {
        return json({ stored: false, reason: 'older-snapshot' })
      }
    }
    const stored = await env.BUCKET.put(objectKey, JSON.stringify(snapshot), {
      httpMetadata: { contentType: 'application/json' },
      onlyIf: existing ? { etagMatches: existing.etag } : { etagDoesNotMatch: '*' },
    })
    return stored ? json({ stored: true, sourceUpdatedAt: snapshot.sourceUpdatedAt })
      : json({ error: 'A newer update arrived; retry the latest snapshot' }, 409)
  }
  if (pathname === '/api/runs' && request.method === 'GET') {
    if (!env.BUCKET) return json({ error: 'Progress storage is unavailable' }, 503)
    const object = await env.BUCKET.get(objectKey)
    const snapshot = object ? await object.json() : { instance: '等待 Dot 上报进度', runs: [], sourceUpdatedAt: null }
    return json({ ...snapshot, serverTime: new Date().toISOString(), refreshSeconds: 2 })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405)
  const asset = assets[pathname === '/index.html' ? '/' : pathname]
  if (!asset) return new Response('Not found', { status: 404 })
  return new Response(request.method === 'HEAD' ? null : Uint8Array.from(atob(asset.body), (character) => character.charCodeAt(0)), {
    headers: {
      'Content-Type': asset.type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'",
    },
  })
}
