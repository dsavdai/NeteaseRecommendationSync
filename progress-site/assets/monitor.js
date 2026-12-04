const $ = (id) => document.getElementById(id)
const modes = {
  daily: '每日推荐',
  radar: '音乐雷达',
  likes: '收藏同步',
  verify: '账号验证',
}
const stages = {
  starting: '正在启动同步',
  'netease-auth': '正在验证网易云账号',
  'spotify-auth': '正在验证 Spotify 账号',
  recommendations: '正在读取每日推荐',
  'radar-loading': '正在读取音乐雷达',
  'radar-not-found': '未找到私人雷达歌单',
  matching: '正在匹配歌曲',
  'writing-playlist': '正在写入 Spotify 歌单',
  saved: '同步数据已保存',
  verified: '账号验证通过',
  'already-synced': '当天已完成同步',
  configuration: '账号配置需要检查',
  likes: '正在同步喜欢的音乐',
}
let runs = []
let selectedId = null
let followsLatest = true
let filter = 'all'
let fetching = false
let lastSuccess = 0
let lastPayload = ''
let selectedTask = location.hash === '#radar' ? 'radar' : 'all'

function visibleRuns() {
  return selectedTask === 'all'
    ? runs
    : runs.filter((run) => run.mode === selectedTask)
}

function renderRunOptions() {
  const visible = visibleRuns()
  if (followsLatest || !visible.some((run) => run.id === selectedId))
    selectedId = visible[0]?.id
  $('run-select').replaceChildren(
    ...visible.map((run) => {
      const option = document.createElement('option')
      option.value = run.id
      option.textContent =
        time(run.startedAt, true) + ' · ' + (modes[run.mode] || run.mode)
      option.selected = run.id === selectedId
      return option
    }),
  )
  if (!visible.length) {
    $('run-select').append(
      textElement(
        'option',
        '',
        selectedTask === 'radar' ? '音乐雷达 · 等待首条进度' : '暂无记录',
      ),
    )
  }
}

function time(value, date = false) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Hong_Kong',
    hour12: false,
    ...(date ? { month: '2-digit', day: '2-digit' } : {}),
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(value))
}

function duration(run) {
  const seconds = Math.max(
    0,
    Math.floor(
      (Date.parse(run.finishedAt || new Date().toISOString()) -
        Date.parse(run.startedAt)) /
        1000,
    ),
  )
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒'
}

function textElement(tag, className, text) {
  const element = document.createElement(tag)
  element.className = className
  element.textContent = text
  return element
}

function songText(song) {
  const content = document.createElement('div')
  content.className = 'song-text'
  content.append(textElement('div', 'song-name', song.name))
  content.append(textElement('div', 'artist-name', song.artists.join(' / ')))
  content.title = song.name + ' · ' + song.artists.join(' / ')
  return content
}

function renderSongs(run) {
  const query = $('song-search').value.trim().toLocaleLowerCase()
  const songs = (run?.songs || []).filter((song) => {
    const content = [
      song.source.name,
      ...song.source.artists,
      song.target?.name || '',
      ...(song.target?.artists || []),
    ]
      .join(' ')
      .toLocaleLowerCase()
    return (
      (filter === 'all' || song.status === filter) &&
      (!query || content.includes(query))
    )
  })
  const fragment = document.createDocumentFragment()
  for (const song of songs) {
    const row = document.createElement('tr')
    const source = document.createElement('td')
    const sourceContent = textElement('div', 'song-cell', '')
    sourceContent.append(
      textElement('div', 'album-tile', '♪'),
      songText(song.source),
    )
    source.append(sourceContent)
    const target = document.createElement('td')
    target.append(
      song.target
        ? songText(song.target)
        : textElement(
            'div',
            'unmatched',
            song.status === 'searching'
              ? '正在检索候选歌曲…'
              : '未找到可信对应版本',
          ),
    )
    const status = document.createElement('td')
    status.append(
      textElement(
        'span',
        'match-status ' + song.status,
        { matched: '已匹配', skipped: '已跳过', searching: '匹配中' }[
          song.status
        ],
      ),
    )
    row.append(source, target, status)
    fragment.append(row)
  }
  $('song-rows').replaceChildren(fragment)
  $('table-count').textContent = songs.length + ' 首'
  $('songs-empty').hidden = songs.length > 0
  $('songs-empty').querySelector('p').textContent =
    query || filter !== 'all'
      ? '没有符合筛选条件的歌曲。'
      : run?.mode === 'likes'
      ? '收藏同步完成后，可在运行动态中查看结果。'
      : '同步开始后，歌曲结果会显示在这里。'
  $('songs-caption').textContent = run?.total
    ? '已处理 ' +
      run.processed +
      ' / ' +
      run.total +
      ' 首，匹配结果通过歌名与歌手核对'
    : '查看每首歌的对应结果'
}

function describeEvent(event, run) {
  const data = event.data
  switch (event.type) {
    case 'start':
      return '开始' + (modes[run.mode] || '同步')
    case 'stage':
      return stages[data.stage] || '同步阶段已更新'
    case 'recommendations':
      return (
        '已读取 ' +
        data.total +
        (run.mode === 'radar' ? ' 首雷达歌曲' : ' 首推荐歌曲')
      )
    case 'song-result':
      return (
        data.song.name + (data.track ? ' · 匹配成功' : ' · 无可信版本，已跳过')
      )
    case 'playlist':
      return 'Spotify 歌单已创建'
    case 'saved':
      return data.count + ' 首歌曲的同步记录已保存'
    case 'likes-loaded':
      return '已读取 ' + data.count + ' 首喜欢的音乐'
    case 'likes-result':
      return '已回同步 ' + data.count + ' 首收藏'
    case 'failure':
      return '同步在' + data.reason + '阶段遇到错误'
    case 'finish':
      return {
        completed: '本次任务已完成',
        failed: '本次任务失败',
        cancelled: '本次任务已停止',
        skipped: '本次任务未执行同步',
      }[data.status]
    case 'history':
      return '已加载数据库中的真实历史记录'
    default:
      return '运行状态已更新'
  }
}

function renderEvents(run) {
  const scroll = $('event-list').scrollTop
  const fragment = document.createDocumentFragment()
  for (const event of [...(run?.events || [])].reverse()) {
    const item = document.createElement('li')
    if (
      event.type === 'failure' ||
      event.data.status === 'failed' ||
      (event.type === 'song-result' && !event.data.track)
    )
      item.className = 'warning'
    item.append(textElement('div', 'event-title', describeEvent(event, run)))
    item.append(textElement('time', '', time(event.at)))
    fragment.append(item)
  }
  $('event-list').replaceChildren(fragment)
  $('event-list').scrollTop = scroll
  $('events-empty').hidden = (run?.events.length || 0) > 0
}

function renderRun() {
  const run = runs.find((item) => item.id === selectedId)
  const isRadar = run?.mode === 'radar' || selectedTask === 'radar'
  $('total-label').textContent = isRadar ? '雷达歌曲' : '推荐歌曲'
  $('source-column').textContent = isRadar ? '网易云雷达' : '网易云推荐'
  $('schedule-label').textContent = isRadar ? '音乐雷达计划' : '每日推荐计划'
  $('schedule-time').textContent = isRadar ? '随 Dot 任务' : '06:10'
  $('schedule-time').classList.toggle('radar-schedule', isRadar)
  $('schedule-note').textContent = isRadar
    ? '同步时间以 Dot 中的配置为准'
    : '香港时间 · 以 Dot 任务配置为准'
  $('progress-caption').textContent =
    run && ['verify', 'likes'].includes(run.mode) ? '任务进度' : '歌曲处理进度'
  if (!run) {
    $('run-title').textContent = isRadar ? '等待音乐雷达进度' : '等待首次同步'
    $('run-description').textContent = isRadar
      ? '收到 Dot 的音乐雷达上报后，这里会显示歌曲数量、匹配结果和歌单写入进度。'
      : '当前实例还没有运行记录。下一次通过云端入口执行后，进度会自动出现。'
    $('status-tag').textContent = isRadar ? '等待上报' : '暂无记录'
    $('status-tag').className = 'status-tag'
    for (const id of ['total-count', 'matched-count', 'skipped-count'])
      $(id).textContent = '—'
    $('progress-percent').textContent = '—'
    $('progress-ring').style.setProperty('--progress', '0deg')
    $('progress-ring').setAttribute('aria-valuenow', '0')
    $('playlist-link').hidden = true
    $('started-label').textContent = '开始时间 —'
    $('elapsed-label').textContent = '运行时长 —'
    $('updated-label').textContent = '等待更新'
    $('activity-pulse').classList.remove('running')
    renderSongs(null)
    renderEvents(null)
    return
  }
  const stale =
    run.status === 'running' && Date.now() - Date.parse(run.updatedAt) > 45000
  const statuses = {
    running: '同步中',
    completed: run.historical ? '历史记录' : '已完成',
    failed: '运行失败',
    cancelled: '已停止',
    skipped: '已跳过',
  }
  $('status-tag').textContent = stale
    ? '进度暂未更新'
    : statuses[run.status] || '未知状态'
  $('status-tag').className = 'status-tag ' + (stale ? 'stale' : run.status)
  const completedTitles = {
    daily: '每日推荐同步完成',
    radar: '音乐雷达同步完成',
    likes: '喜欢的音乐已同步',
    verify: '两个账号已验证通过',
  }
  const stageTitles = isRadar
    ? {
        ...stages,
        matching: '音乐雷达正在匹配',
        'writing-playlist': '正在写入雷达歌单',
      }
    : stages
  let title = stageTitles[run.stage] || '正在同步音乐'
  if (run.status === 'completed')
    title =
      run.stage === 'already-synced'
        ? '今天已经同步过了'
        : completedTitles[run.mode]
  if (run.status === 'failed')
    title = isRadar ? '音乐雷达同步遇到了问题' : '这次同步遇到了问题'
  if (run.status === 'cancelled') title = '这次任务已停止'
  if (run.status === 'skipped') title = stages[run.stage] || '本次任务已跳过'
  $('run-title').textContent = title
  const current = run.songs.find((song) => song.status === 'searching')
  $('run-description').textContent = stale
    ? '尚未收到新的运行心跳，请检查 Dot 中的任务是否仍在运行。'
    : run.stage === 'radar-not-found'
    ? '网易云推荐歌单中没有找到私人雷达，本次没有写入 Spotify 歌单。'
    : current
    ? '正在核对「' +
      current.source.name +
      '」 · ' +
      current.source.artists.join(' / ')
    : run.historical
    ? '从历史数据库恢复 · 已核对 ' +
      run.matched +
      ' 首，跳过 ' +
      run.skipped +
      ' 首。'
    : run.stage === 'already-synced'
    ? '检测到当天已有成功记录，本次没有重复创建歌单。'
    : run.mode === 'likes' && run.migrated !== undefined
    ? '本次回同步了 ' + run.migrated + ' 首喜欢的音乐。'
    : run.total
    ? '已处理 ' +
      run.processed +
      ' / ' +
      run.total +
      ' 首 · 可信匹配 ' +
      run.matched +
      ' 首'
    : '等待同步程序报告下一阶段。'
  const percent = run.total
    ? Math.round((run.processed / run.total) * 100)
    : run.status === 'completed'
    ? 100
    : 0
  $('progress-percent').textContent = percent + '%'
  $('progress-ring').style.setProperty('--progress', percent * 3.6 + 'deg')
  $('progress-ring').setAttribute('aria-valuenow', percent)
  $('total-count').textContent =
    run.historical ||
    run.events.some((event) => event.type === 'recommendations')
      ? run.total
      : '—'
  $('matched-count').textContent = run.matched
  $('skipped-count').textContent = run.skipped
  $('started-label').textContent = '开始于 ' + time(run.startedAt, true)
  $('elapsed-label').textContent =
    '运行时长 ' + (run.historical ? '未记录' : duration(run))
  $('updated-label').textContent = '进度更新 ' + time(run.updatedAt)
  $('activity-pulse').classList.toggle(
    'running',
    run.status === 'running' && !stale,
  )
  $('playlist-link').hidden = !run.playlistId
  if (run.playlistId)
    $('playlist-link').href =
      'https://open.spotify.com/playlist/' + encodeURIComponent(run.playlistId)
  renderSongs(run)
  renderEvents(run)
}

async function refresh() {
  if (fetching) return
  fetching = true
  $('refresh-button').setAttribute('aria-busy', 'true')
  try {
    const response = await fetch('./api/runs', {
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
    })
    if (!response.ok) throw new Error('读取失败')
    const payload = await response.json()
    const signature = JSON.stringify(payload.runs)
    if (signature !== lastPayload) {
      runs = payload.runs
      renderRunOptions()
      lastPayload = signature
    }
    $('instance-label').textContent = payload.sourceUpdatedAt
      ? payload.instance + ' · 上报于 ' + time(payload.sourceUpdatedAt, true)
      : payload.instance
    lastSuccess = Date.now()
    $('connection').className = 'connection online'
    $('connection-text').textContent = '数据连接正常'
    $('poll-time').textContent = time(payload.serverTime)
    $('error-banner').hidden = true
    renderRun()
  } catch {
    $('connection').className = 'connection offline'
    $('connection-text').textContent = '连接中断 · 自动重试'
    $('error-banner').textContent =
      location.protocol === 'file:'
        ? '请通过监控服务打开此页面。项目目录运行 npm run monitor 后，访问 http://127.0.0.1:3060。'
        : '暂时无法连接进度服务。' +
          (lastSuccess
            ? '当前保留上次读取的数据，最后连接时间 ' + time(lastSuccess) + '。'
            : '正在自动重试。')
    $('error-banner').hidden = false
  } finally {
    fetching = false
    $('refresh-button').removeAttribute('aria-busy')
  }
}

$('date-label').textContent = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Hong_Kong',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'long',
}).format(new Date())
$('refresh-button').addEventListener('click', refresh)
$('run-select').addEventListener('change', () => {
  selectedId = $('run-select').value
  followsLatest = selectedId === visibleRuns()[0]?.id
  renderRun()
})
for (const button of document.querySelectorAll('[data-task]')) {
  button.addEventListener('click', () => {
    selectedTask = button.dataset.task
    followsLatest = true
    for (const item of document.querySelectorAll('[data-task]')) {
      item.classList.toggle('selected', item.dataset.task === selectedTask)
      item.setAttribute(
        'aria-pressed',
        String(item.dataset.task === selectedTask),
      )
    }
    renderRunOptions()
    renderRun()
  })
  button.classList.toggle('selected', button.dataset.task === selectedTask)
  button.setAttribute(
    'aria-pressed',
    String(button.dataset.task === selectedTask),
  )
}
$('song-search').addEventListener('input', () =>
  renderSongs(runs.find((run) => run.id === selectedId)),
)
for (const tab of document.querySelectorAll('[data-filter]')) {
  tab.addEventListener('click', () => {
    filter = tab.dataset.filter
    for (const item of document.querySelectorAll('[data-filter]')) {
      item.classList.toggle('selected', item === tab)
      item.setAttribute('aria-pressed', String(item === tab))
    }
    renderSongs(runs.find((run) => run.id === selectedId))
  })
}
refresh()
setInterval(refresh, 2000)
