const assert = require('node:assert/strict')
const https = require('node:https')
const { EventEmitter } = require('node:events')
const { test, after } = require('node:test')

let fixture = { instance: 'Dot test', serverTime: new Date().toISOString(), runs: [] }
require('./monitor-server.cjs').readPayload = () => fixture
const { createPublisher } = require('./publish-monitor.cjs')
const originalRequest = https.request
const previousToken = process.env.NRS_MONITOR_SITE_TOKEN
const requests = []
let status = 200
https.request = (url, options, callback) => {
  const request = new EventEmitter()
  request.setTimeout = () => request
  request.end = (body) => {
    requests.push({ url, options, body })
    queueMicrotask(() => {
      const response = new EventEmitter()
      response.statusCode = status
      response.resume = () => {}
      callback(response)
      response.emit('end')
    })
  }
  return request
}
after(() => {
  https.request = originalRequest
  if (previousToken === undefined) delete process.env.NRS_MONITOR_SITE_TOKEN
  else process.env.NRS_MONITOR_SITE_TOKEN = previousToken
})

test('remains optional and refuses a required upload without a credential', async () => {
  delete process.env.NRS_MONITOR_SITE_TOKEN
  await createPublisher().stop()
  assert.throws(() => createPublisher({ required: true }), /Missing/)
  assert.equal(requests.length, 0)
})

test('posts changes to the fixed private Site and suppresses unchanged snapshots', async () => {
  process.env.NRS_MONITOR_SITE_TOKEN = 'TEST_ONLY_CREDENTIAL'
  const publisher = createPublisher({ watch: false })
  await publisher.flush()
  fixture = { ...fixture, serverTime: new Date().toISOString() }
  await publisher.flush()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://music-sync-progress-dsavd.workspace-21-9468.chatgpt.site/api/progress')
  assert.equal(requests[0].options.headers['OAI-Sites-Authorization'], 'Bearer TEST_ONLY_CREDENTIAL')
  assert(!requests[0].body.includes('TEST_ONLY_CREDENTIAL'))
  fixture = { ...fixture, runs: [{ id: 'updated-run', status: 'running' }] }
  await publisher.flush()
  assert.equal(requests.length, 2)
  await publisher.stop()
})

test('reports authentication redirects without sending credentials to a redirect target', async () => {
  status = 302
  fixture = { ...fixture, instance: 'Redirect test' }
  const publisher = createPublisher({ watch: false })
  const count = requests.length
  await assert.rejects(publisher.flush(), /HTTP 302/)
  assert.equal(requests.length, count + 1)
})
