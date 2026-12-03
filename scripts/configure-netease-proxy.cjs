const fs = require('node:fs')
const path = require.resolve('NeteaseCloudMusicApi/util/request.js')
const initial = fs.readFileSync(path, 'utf8')
let result = initial
for (const family of ['http', 'https']) {
  const from = `${family}Agent: new ${family}.Agent({ keepAlive: true })`
  const to = `${family}Agent: new ${family}.Agent({ keepAlive: true, proxyEnv: process.env })`
  if (!result.includes(to) && !result.includes(from)) throw Error('Unexpected NetEase transport code')
  result = result.replace(from, to)
}
if (result !== initial) fs.writeFileSync(path, result)
