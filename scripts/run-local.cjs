const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const logDirectory = path.join(root, 'state', 'daemon')
fs.mkdirSync(logDirectory, { recursive: true })
const output = fs.openSync(path.join(logDirectory, 'sync.log'), 'a')
const errors = fs.openSync(path.join(logDirectory, 'error.log'), 'a')

function start() {
  fs.writeSync(output, '\n[' + new Date().toISOString() + '] Starting music sync\n')
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', output, errors],
  })
  child.on('error', (error) => {
    fs.writeSync(errors, '[' + new Date().toISOString() + '] ' + error.message + '\n')
  })
  child.on('close', (code, signal) => {
    fs.writeSync(output, '[' + new Date().toISOString() + '] Music sync exited with ' +
      (signal || code) + ', retrying in 60 seconds\n')
    setTimeout(start, 60000)
  })
}

start()
