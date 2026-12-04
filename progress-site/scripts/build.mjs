import fs from 'node:fs'
import path from 'node:path'

const assets = {}
for (const [route, file, type] of [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/monitor.css', 'monitor.css', 'text/css; charset=utf-8'],
  ['/monitor.js', 'monitor.js', 'text/javascript; charset=utf-8'],
  ['/fonts/dm-sans.ttf', 'fonts/dm-sans.ttf', 'font/ttf'],
]) {
  assets[route] = { body: fs.readFileSync(path.join('assets', file)).toString('base64'), type }
}
fs.mkdirSync('dist/server', { recursive: true })
const source = fs.readFileSync('worker/handler.mjs', 'utf8')
fs.writeFileSync('dist/server/index.js',
  'const assets = ' + JSON.stringify(assets) + '\n' + source +
  '\nexport default { fetch: (request, env) => handleRequest(request, env, assets) }\n')
fs.mkdirSync('dist/.openai', { recursive: true })
fs.copyFileSync('.openai/hosting.json', 'dist/.openai/hosting.json')
console.log('Built private monitor Worker and embedded assets.')
