const https = require('node:https')
const { createHash } = require('node:crypto')
const { readPayload } = require('./monitor-server.cjs')

const siteOrigin =
  'https://music-sync-progress-dsavd.workspace-21-9468.chatgpt.site'

function sendSnapshot(snapshot, token) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(snapshot)
    const request = https.request(
      siteOrigin + '/api/progress',
      {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        agent: new https.Agent({ keepAlive: false, proxyEnv: process.env }),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'OAI-Sites-Authorization': 'Bearer ' + token,
        },
      },
      (response) => {
        response.resume()
        response.on('end', () => {
          if (response.statusCode >= 200 && response.statusCode < 300) resolve()
          else
            reject(
              new Error('Progress upload returned HTTP ' + response.statusCode),
            )
        })
      },
    )
    request.setTimeout(10000, () =>
      request.destroy(new Error('Progress upload timed out')),
    )
    request.on('error', reject)
    request.end(body)
  })
}

function createPublisher({ required = false, watch = true } = {}) {
  const token = process.env.NRS_MONITOR_SITE_TOKEN
  if (!token) {
    if (required) throw new Error('Missing NRS_MONITOR_SITE_TOKEN')
    return { flush: async () => {}, stop: async () => {} }
  }
  let previous = ''
  let pending = null
  let warned = false
  async function publish() {
    const payload = readPayload()
    payload.instance = process.env.MONITOR_INSTANCE || 'Dot 云电脑'
    const signature = createHash('sha256')
      .update(
        JSON.stringify({
          instance: payload.instance,
          runs: payload.runs,
        }),
      )
      .digest('hex')
    if (signature === previous) return
    await sendSnapshot(payload, token)
    previous = signature
    warned = false
  }
  function tick() {
    if (pending) return pending
    pending = publish().finally(() => {
      pending = null
    })
    return pending
  }
  function reportFailure() {
    if (!warned)
      console.error(
        'Private progress upload unavailable; music sync continues.',
      )
    warned = true
  }
  const timer = watch
    ? setInterval(() => tick().catch(reportFailure), 2000)
    : null
  if (watch) tick().catch(reportFailure)
  return {
    async flush() {
      if (pending) {
        try {
          await pending
        } catch {}
      }
      await tick()
    },
    async stop() {
      if (timer) clearInterval(timer)
      try {
        if (pending) {
          try {
            await pending
          } catch {}
        }
        await tick()
      } catch {
        reportFailure()
      }
    },
  }
}

if (require.main === module) {
  try {
    const once = process.argv.includes('--once')
    const publisher = createPublisher({ required: true, watch: !once })
    if (once)
      publisher.flush().catch((error) => {
        console.error(error.message)
        process.exitCode = 1
      })
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, async () => {
        await publisher.stop()
        process.exitCode = 0
      })
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { createPublisher }
