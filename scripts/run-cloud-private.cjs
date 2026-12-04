const path = require('node:path')
const { spawn } = require('node:child_process')

const mode = process.argv[2] || 'verify'
if (!['verify', 'daily', 'radar', 'likes', 'publish'].includes(mode)) {
  console.error('Use verify, daily, radar, likes or publish.')
  process.exit(1)
}

if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
console.log(
  'Ready for private Site credential JSON on stdin (input is hidden).',
)
let input = ''
function receive(chunk) {
  input += chunk
  if (input.length > 16384) return fail()
  if (!/[\r\n]/.test(input)) return
  process.stdin.off('data', receive)
  process.stdin.pause()
  if (process.stdin.isTTY) process.stdin.setRawMode(false)
  let token
  try {
    token = JSON.parse(input.trim()).token
  } catch {
    return fail()
  }
  if (typeof token !== 'string' || token.length < 20 || /[\r\n]/.test(token))
    return fail()
  const root = path.resolve(__dirname, '..')
  const args =
    mode === 'publish'
      ? ['scripts/publish-monitor.cjs', '--once']
      : ['scripts/run-cloud.cjs', mode]
  const child = spawn(process.execPath, args, {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, NRS_MONITOR_SITE_TOKEN: token },
  })
  child.on('error', () =>
    console.error('Unable to start the private progress runner.'),
  )
  child.on('close', (code) => {
    process.exitCode = code ?? 1
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal))
  }
}
function fail() {
  if (process.stdin.isTTY) process.stdin.setRawMode(false)
  process.stdin.pause()
  process.stdin.off('data', receive)
  console.error('Invalid service credential input.')
  process.exitCode = 1
}
process.stdin.on('data', receive)
process.stdin.on('end', () => {
  if (!/[\r\n]/.test(input)) fail()
})
