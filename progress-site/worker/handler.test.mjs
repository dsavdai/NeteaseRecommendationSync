import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleRequest, sanitizeSnapshot } from './handler.mjs'

function payload(capturedAt = new Date().toISOString()) {
  return {
    instance: 'Dot 云电脑', serverTime: capturedAt,
    accessToken: 'PRIVATE_TOKEN',
    runs: [{
      id: 'run-1', mode: 'daily', status: 'running', stage: 'matching',
      startedAt: capturedAt, updatedAt: capturedAt,
      total: 1, matched: 1, processed: 1, skipped: 0,
      songs: [{
        source: { id: '1', name: 'Song', artists: ['Artist'], cookie: 'PRIVATE_COOKIE' },
        target: { id: 'spotify-id', name: 'Song', artists: ['Artist'] },
        status: 'matched',
      }],
      events: [{ type: 'stage', at: capturedAt, data: { stage: 'matching', refreshToken: 'PRIVATE_REFRESH' } }],
    }],
  }
}

function bucket() {
  let value = null
  let version = 0
  return {
    async get() {
      return value === null ? null : { etag: String(version), json: async () => JSON.parse(value) }
    },
    async put(key, body, options) {
      if (options.onlyIf.etagMatches && options.onlyIf.etagMatches !== String(version)) return null
      if (options.onlyIf.etagDoesNotMatch && value !== null) return null
      value = body
      version++
      return { etag: String(version) }
    },
  }
}

function upload(data) {
  return new Request('https://example.chatgpt.site/api/progress', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  })
}

test('persists a sanitized snapshot and reads it across requests', async () => {
  const env = { BUCKET: bucket() }
  const first = await handleRequest(new Request('https://example.chatgpt.site/api/runs'), env)
  assert.equal((await first.json()).runs.length, 0)
  assert.equal((await handleRequest(upload(payload()), env)).status, 200)
  const response = await handleRequest(new Request('https://example.chatgpt.site/api/runs'), env)
  const body = await response.text()
  assert.equal(JSON.parse(body).runs[0].matched, 1)
  assert(!body.includes('PRIVATE_TOKEN'))
  assert(!body.includes('PRIVATE_COOKIE'))
  assert(!body.includes('PRIVATE_REFRESH'))
})

test('ignores stale uploads and refuses malformed or oversized snapshots', async () => {
  const env = { BUCKET: bucket() }
  const now = Date.now()
  await handleRequest(upload(payload(new Date(now).toISOString())), env)
  const stale = await handleRequest(upload(payload(new Date(now - 1000).toISOString())), env)
  assert.equal((await stale.json()).stored, false)
  assert.equal((await handleRequest(upload({}), env)).status, 400)
  assert.equal((await handleRequest(upload({ ...payload(), extra: 'x'.repeat(1100000) }), env)).status, 400)
  assert.throws(() => sanitizeSnapshot(payload('bad-date')))
})

test('restricts asset paths and returns a storage failure instead of empty fake data', async () => {
  const env = { BUCKET: bucket() }
  const asset = { '/': { body: btoa('<h1>Monitor</h1>'), type: 'text/html' } }
  const response = await handleRequest(new Request('https://example.chatgpt.site/'), env, asset)
  assert.equal(await response.text(), '<h1>Monitor</h1>')
  assert(response.headers.get('Content-Security-Policy').includes("script-src 'self'"))
  assert.equal((await handleRequest(new Request('https://example.chatgpt.site/.env'), env, asset)).status, 404)
  assert.equal((await handleRequest(new Request('https://example.chatgpt.site/api/runs'), {})).status, 503)
})

test('accepts radar progress and skipped tasks alongside legacy daily records', () => {
  const input = payload()
  input.runs.push({ ...input.runs[0], id: 'radar-run', mode: 'radar', status: 'skipped', stage: 'radar-not-found' })
  const result = sanitizeSnapshot(input)
  assert.equal(result.runs[0].mode, 'daily')
  assert.equal(result.runs[1].mode, 'radar')
  assert.equal(result.runs[1].status, 'skipped')
})
