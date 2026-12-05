import { dispatchMigrateLikes } from 'action/migrateLikes'
import { schedulerShouldSkip } from 'action/scheduler'
import { refreshSpotifyAccessToken } from 'action/spotifyAuth'
import { dispatchSyncRecommendations } from 'action/sync/dispatcher'
import { getNeteaseUserDetail } from 'api/netease'
import { spotifyApiRequest } from 'api/spotify'
import { recordProgress } from 'modules/progress'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { prisma } from 'prisma'
import { store, useEphemeralAccountState } from 'store'
import { neteaseCookieChanged } from 'store/neteaseSlice'
import { spotifyLoggedIn } from 'store/spotifySlice'

const action = process.argv[2]
let stage = 'configuration'
function required(name: string) {
  const value = process.env[name]
  if (!value || !value.trim()) throw new Error('Missing ' + name)
  return value
}

async function run() {
  if (
    ![
      'verify',
      'daily',
      'radar',
      'likes',
      'likes-preview',
      'likes-history',
    ].includes(action)
  )
    throw new Error('Invalid mode')
  const preview = action === 'likes-preview'
  if (preview) useEphemeralAccountState()
  if (
    action === 'likes-history' &&
    process.env.NRS_ENABLE_HISTORY_LIKES !== 'true'
  )
    throw new Error('Historical likes require explicit write enablement')
  const cookie = required('NRS_NETEASE_COOKIE')
  if (!/^MUSIC_U=[^;\r\n]+$/.test(cookie))
    throw new Error('Invalid NetEase session')
  store.dispatch(neteaseCookieChanged(cookie))
  const seed = required('NRS_SPOTIFY_REFRESH_TOKEN')
  const fingerprint = createHash('sha256').update(seed).digest('hex')
  let previous = ''
  try {
    previous = fs.readFileSync('state/seed-version', 'utf8')
  } catch {}
  if (!store.getState().spotify.auth || previous !== fingerprint) {
    store.dispatch(
      spotifyLoggedIn({
        accessToken: '',
        refreshToken: seed,
        expiresAt: 0,
      }),
    )
  }
  stage = 'NetEase sign-in'
  if (!preview) recordProgress('stage', { stage: 'netease-auth' })
  const account = (await getNeteaseUserDetail()) as any
  if (!account?.account?.id) throw new Error('NetEase authorization expired')
  process.stdout.write('NetEase account verified.\n')
  stage = 'Spotify sign-in'
  if (!preview) recordProgress('stage', { stage: 'spotify-auth' })
  await refreshSpotifyAccessToken()
  await spotifyApiRequest('/v1/me')
  if (preview) {
    stage = 'historical likes preview'
    const summary = await dispatchMigrateLikes('preview', account.account.id)
    process.stdout.write(JSON.stringify(summary) + '\n')
    return
  }
  fs.writeFileSync('state/seed-version', fingerprint, { mode: 0o600 })
  if (process.env.RUNNER_TEMP)
    fs.writeFileSync(process.env.RUNNER_TEMP + '/nrs-can-seal', '')
  process.stdout.write('Spotify account verified.\n')
  if (action === 'verify') {
    recordProgress('stage', { stage: 'verified' })
    return
  }
  stage = 'music sync'
  recordProgress('stage', {
    stage:
      action === 'likes' || action === 'likes-history'
        ? 'likes'
        : action === 'radar'
        ? 'radar-loading'
        : 'recommendations',
  })
  if (action === 'likes' || action === 'likes-history') {
    const summary = await dispatchMigrateLikes(
      action === 'likes-history' ? 'history' : 'recent',
      account.account.id,
    )
    process.stdout.write(JSON.stringify(summary) + '\n')
  } else if (action === 'radar') {
    await dispatchSyncRecommendations('radar')
  } else if (await schedulerShouldSkip()) {
    recordProgress('stage', { stage: 'already-synced' })
    process.stdout.write('Daily sync has already run for this date.\n')
    return
  } else {
    await dispatchSyncRecommendations()
  }
  process.stdout.write('Sync completed: ' + action + '\n')
}

run()
  .catch((error) => {
    if (action !== 'likes-preview') recordProgress('failure', { reason: stage })
    // Public GitHub logs must not include account data or raw API responses.
    console.error(
      'Music sync failed at ' +
        stage +
        (stage === 'configuration' &&
        /^Missing NRS_[A-Z_]+$/.test(error?.message)
          ? ': ' + error.message
          : ''),
    )
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
