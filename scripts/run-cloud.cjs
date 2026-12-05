const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { record, startRun } = require('./monitor-state.cjs')
const { createPublisher } = require('./publish-monitor.cjs')

const mode = process.argv[2] || 'verify'
if (
  ![
    'verify',
    'daily',
    'radar',
    'likes',
    'likes-preview',
    'likes-history',
  ].includes(mode)
) {
  console.error(
    'Use verify, daily, radar, likes, likes-preview or likes-history.',
  )
  process.exit(1)
}

const root = path.resolve(__dirname, '..')
const preview = mode === 'likes-preview'
const runId = preview
  ? undefined
  : startRun(mode === 'likes-history' ? 'likes' : mode)
require('dotenv').config({ path: path.join(root, '.env') })
let state
try {
  state = JSON.parse(
    fs.readFileSync(path.join(root, 'state/store.json'), 'utf8'),
  )
} catch {
  if (!preview)
    record('finish', { status: 'failed', stage: 'configuration' }, runId)
  console.error('Account state could not be loaded.')
  process.exit(1)
}
if (!state.netease?.cookie || !state.spotify?.auth?.refreshToken) {
  if (!preview)
    record('finish', { status: 'failed', stage: 'configuration' }, runId)
  console.error(
    'Account authorization is missing. Complete account setup first.',
  )
  process.exit(1)
}

const publisher = preview ? undefined : createPublisher()
const child = spawn(
  process.execPath,
  ['--import', 'tsx', 'src/actionsRun.ts', mode],
  {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      NRS_QUIET: '1',
      NRS_MONITOR_RUN_ID: runId,
      NRS_NETEASE_COOKIE: state.netease.cookie,
      NRS_SPOTIFY_REFRESH_TOKEN: state.spotify.auth.refreshToken,
    },
  },
)
const heartbeat = preview
  ? undefined
  : setInterval(() => record('heartbeat', {}, runId), 15000)
child.on('error', () =>
  console.error('Unable to start the cloud sync process.'),
)
child.on('close', async (code, signal) => {
  clearInterval(heartbeat)
  if (!preview) {
    record(
      'finish',
      { status: code === 0 ? 'completed' : signal ? 'cancelled' : 'failed' },
      runId,
    )
    await publisher.stop()
  }
  process.exitCode = code ?? 1
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}
