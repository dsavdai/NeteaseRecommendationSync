const fs = require('node:fs')
const http = require('node:http')
const { createHash, randomBytes } = require('node:crypto')
const { spawn, spawnSync } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')
const { login_qr_key, login_qr_create, user_account } = require('NeteaseCloudMusicApi')
const neteaseRequest = require('NeteaseCloudMusicApi/util/request')
process.umask(0o077)
const repo = process.argv[2] === '--github' ? process.argv[3] : null
if (process.argv[2] === '--github' && !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo || '')) throw Error('Use --github OWNER/REPO')
if (repo && spawnSync('gh',['auth','status','--hostname','github.com'],{stdio:'ignore'}).status !== 0) throw Error('Run gh auth login first')
const port = 3051
const origin = 'http://127.0.0.1:' + port
const root = '/setup/' + randomBytes(24).toString('hex')
let qr, phase = 'form', spotifyUrl, client
const save = (file, value) => {
  const temp = file + '.' + randomBytes(8).toString('hex') + '.tmp'
  fs.writeFileSync(temp, value, { mode: 0o600, flag: 'wx' })
  fs.renameSync(temp, file)
}
function launch() {
  phase = 'spotify-wait'
  const handoffFile = process.cwd() + '/../spotify-auth-' + randomBytes(12).toString('hex')
  const log = fs.openSync('../sync.log', 'a', 0o600)
  const position = fs.fstatSync(log).size
  const run = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { detached: true, windowsHide: true, stdio: ['ignore', log, log], env: {...process.env, SPOTIFY_AUTH_HANDOFF_FILE: handoffFile} })
  fs.closeSync(log)
  const watcher = setInterval(() => {
    try {
      if (!spotifyUrl && fs.existsSync(handoffFile)) {
        const url = new URL(fs.readFileSync(handoffFile, 'utf8'))
        fs.unlinkSync(handoffFile)
        if (url.origin === 'https://accounts.spotify.com' && url.pathname === '/authorize') {
          spotifyUrl = url
          phase = 'spotify'
        }
      }
      const fd = fs.openSync('../sync.log', 'r')
      const buf = Buffer.alloc(32768)
      const length = fs.readSync(fd, buf, 0, buf.length, Math.max(position, fs.fstatSync(fd).size - buf.length))
      fs.closeSync(fd)
      if (buf.toString('utf8', 0, length).includes('scheduler: scheduled sync')) {
        phase = 'running'
        clearInterval(watcher)
      }
    } catch {}
  }, 500).unref()
  run.on('error', () => { phase = 'failed' })
  run.on('close', () => {
    clearInterval(watcher)
    try { fs.unlinkSync(handoffFile) } catch {}
    if (phase !== 'running') phase = 'failed'
  })
  run.unref()
  return run
}
function githubAuthorize(cookie) {
  phase = 'spotify-wait'
  const redirect = 'http://127.0.0.1:3050/oauth/spotify/callback'
  const state = randomBytes(32).toString('hex')
  const verifier = randomBytes(48).toString('base64url')
  const url = new URL('https://accounts.spotify.com/authorize')
  url.search = new URLSearchParams({
    response_type: 'code', client_id: client, redirect_uri: redirect, state,
    scope: 'playlist-read-private playlist-modify-public playlist-modify-private user-library-read',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  const handler = http.createServer(async (req,res) => {
    const request = new URL(req.url, redirect)
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    if (req.headers.host !== '127.0.0.1:3050' || request.pathname !== '/oauth/spotify/callback' || request.searchParams.get('state') !== state) {
      return res.writeHead(400).end('Invalid OAuth callback')
    }
    try {
      const code = request.searchParams.get('code')
      if (!code) throw Error('Consent not granted')
      const response = await fetch('https://accounts.spotify.com/api/token',{
        method:'POST',
        headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({grant_type:'authorization_code', client_id:client, code, redirect_uri:redirect, code_verifier:verifier}),
        signal:AbortSignal.timeout(15000),
      })
      const token = (await response.json()).refresh_token
      if (!response.ok || typeof token !== 'string' || !token) throw Error('Token exchange did not succeed')
      const listed = spawnSync('gh',['secret','list','--repo',repo,'--json','name'],{encoding:'utf8',timeout:20000})
      if (listed.status !== 0) throw Error('No GitHub permission to list secrets')
      const present = new Set(JSON.parse(listed.stdout).map(s => s.name))
      const secrets = {
        NRS_SPOTIFY_CLIENT_ID:client,
        NRS_SPOTIFY_REFRESH_TOKEN:token,
        NRS_NETEASE_COOKIE:cookie,
        ...(!present.has('NRS_STATE_KEY') ? {NRS_STATE_KEY:randomBytes(32).toString('hex')} : {}),
      }
      for (const [name,value] of Object.entries(secrets)) {
        const set = spawnSync('gh',['secret','set',name,'--repo',repo],{input:value,stdio:['pipe','ignore','ignore'],timeout:25000})
        if (set.status !== 0) throw Error('Could not write ' + name)
        console.log('Saved GitHub secret:',name)
      }
      phase = 'saved'
      res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'}).end('授权已保存到 GitHub Actions Secrets。请在 Actions 中手动运行 verify。')
      server.close()
      console.log('Account setup completed. Run Music sync in verify mode on GitHub.')
      setTimeout(()=>process.exit(0),1000).unref()
    } catch (err) {
      phase = 'failed'
      res.writeHead(502).end('Authorization setup failed. See the terminal for the affected step.')
      console.error('GitHub setup did not complete:',err?.message || 'unknown error')
      handler.close()
    }
  })
  handler.once('error',()=>{phase='failed';console.error('Cannot open Spotify callback port 3050')})
  handler.listen(3050,'127.0.0.1',()=>{ spotifyUrl=url; phase='spotify' })
}
async function authorize() {
  phase = 'qr-wait'
  const keyResult = await login_qr_key({})
  const key = keyResult.body?.data?.unikey
  if (typeof key !== 'string' || !key) throw Error('QR unavailable')
  const image = (await login_qr_create({ key, qrimg: true })).body?.data?.qrimg
  if (typeof image !== 'string' || !/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(image)) throw Error('Invalid QR image')
  qr = image
  phase = 'qr'
  const until = Date.now() + 130000
  while (Date.now() < until) {
    await wait(3000)
    const check = await neteaseRequest(
      'POST',
      'https://interface3.music.163.com/api/login/qrcode/client/login',
      { key, type: 1 },
      { crypto: 'eapi', url: '/api/login/qrcode/client/login', cookie: { os: 'pc', appver: '3.0.18.203152' } },
    )
    if (Number(check?.body?.code) === 800) break
    if (Number(check?.body?.code) !== 803) continue
    const cookies = (check.cookie ?? []).map(s => s.split(';', 1)[0])
    const cookie = cookies.find(s => s.startsWith('MUSIC_U=')) || check.body?.cookie?.match(/(?:^|;\s*)(MUSIC_U=[^;]+)/)?.[1]
    if (!cookie) throw Error('No NetEase session')
    const account = await user_account({ cookie })
    if (!account.body?.account?.id) throw Error('NetEase login not verified')
    if (repo) { qr = undefined; githubAuthorize(cookie); return }
    fs.mkdirSync('state', {recursive: true, mode: 0o700})
    let state = {}
    try { state = JSON.parse(fs.readFileSync('state/store.json', 'utf8')) } catch(e) { if (e.code !== 'ENOENT') throw e }
    save('state/store.json', JSON.stringify({...state, netease: {cookie}}))
    const envFile = fs.readFileSync('.env','utf8').replace(/^SPOTIFY_CLIENT_ID=.*$/m, 'SPOTIFY_CLIENT_ID=' + client)
    save('.env', envFile)
    qr = undefined
    launch()
    return
  }
  qr = undefined
  phase = 'expired'
}
function page() {
  const refresh = ['qr-wait','qr','spotify-wait','spotify'].includes(phase) ? '<meta http-equiv="refresh" content="4">' : ''
  const parts = {
    form: `<p>在 Spotify Developer Dashboard 的应用设置里复制 <strong>Client ID</strong>。这里只需要 ID，不需要 Client Secret 或密码。</p><form action="${root}" method="post"><label>Spotify Client ID <input required name="client" autocomplete="off" maxlength="32" pattern="[A-Fa-f0-9]{32}"></label><button>生成网易云登录二维码</button></form>`,
    'qr-wait': '<p>正在生成网易云登录二维码…</p>',
    qr: `<p>用手机上的网易云音乐 App 扫码并确认登录。本页会自动更新。</p><img width="240" height="240" src="${qr}" alt="网易云音乐登录二维码">`,
    'spotify-wait': '<p>网易云已登录，正在准备 Spotify 授权…</p>',
    spotify: spotifyUrl ? `<p>网易云已登录。<a rel="noreferrer" href="${spotifyUrl.href.replace(/&/g,'&amp;')}">前往 Spotify 官方网站授权</a></p>` : '',
    saved: '<p>已保存到 GitHub Actions Secrets。</p>',
    running: '<p>已通过账号验证并注册同步任务。</p>',
    failed: '<p>这次没有完成，请回到聊天告诉我，无需发送任何凭据。</p>',
    expired: `<p>二维码已过期。</p><form method="post" action="${root}"><button name="retry" value="yes">重新生成</button></form>`,
  }
  return `<!doctype html><html lang="zh"><meta charset="utf-8">${refresh}<meta name="viewport" content="width=device-width,initial-scale=1"><title>音乐同步：连接账号</title><main><h1>音乐同步：连接账号</h1>${parts[phase]}</main></html>`
}
const server = http.createServer(async (req,res) => {
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'none'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
  if (req.headers.host !== '127.0.0.1:' + port || req.url !== root) return res.writeHead(404).end()
  if (req.method === 'POST') {
    if (req.headers.origin !== origin) return res.writeHead(403).end()
    if (phase !== 'form' && phase !== 'expired') return res.writeHead(303,{Location:root}).end()
    let body = ''
    for await (const chunk of req) { body += chunk; if (body.length > 256) return res.writeHead(413).end() }
    const data = new URLSearchParams(body)
    const id = phase === 'expired' && data.get('retry') === 'yes' ? client : data.get('client')
    if (!/^[a-f0-9]{32}$/i.test(id || '')) return res.writeHead(400).end('Invalid Spotify Client ID')
    client = id
    authorize().catch(() => { qr = undefined; phase = 'failed'; console.log('Setup: account authorization did not finish.') })
    return res.writeHead(303,{Location:root}).end()
  }
  if (req.method !== 'GET') return res.writeHead(405).end()
  res.setHeader('Content-Type','text/html; charset=utf-8')
  res.end(page())
})
server.listen(port,'127.0.0.1',()=>console.log('Setup: '+origin+root))
setTimeout(()=>{server.close(); server.closeAllConnections(); process.exit(0)}, 20*60*1000).unref()
