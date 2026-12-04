import {
  OAUTH_REDIRECT_SERVER_PORT,
  SPOTIFY_CLIENT_ID,
  SPOTIFY_CLIENT_SECRET,
} from 'config'
import { createHash, randomBytes } from 'crypto'
import { writeFileSync } from 'fs'
import http from 'http'
import { logger } from 'modules/logger'
import fetch from 'node-fetch'
import { store } from 'store'
import { spotifyLoggedIn } from 'store/spotifySlice'

const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize'
const SPOTIFY_AUTH_SCOPES = [
  'playlist-read-private',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-library-modify',
  'user-library-read',
]

function getSpotifyOAuthRequestUrl(
  redirectUri: string,
  state: string,
  verifier?: string,
) {
  const url = new URL(SPOTIFY_AUTH_URL)
  url.searchParams.append('response_type', 'code')
  url.searchParams.append('client_id', SPOTIFY_CLIENT_ID)
  url.searchParams.append('scope', SPOTIFY_AUTH_SCOPES.join(' '))
  url.searchParams.append('redirect_uri', redirectUri)
  url.searchParams.append('state', state)
  if (verifier) {
    url.searchParams.append('code_challenge_method', 'S256')
    url.searchParams.append(
      'code_challenge',
      createHash('sha256').update(verifier).digest('base64url'),
    )
  }
  return url.toString()
}

function spotifyAppCredentials(): string {
  return `Basic ${Buffer.from(
    `${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`,
  ).toString('base64')}`
}

async function getSpotifyAccessTokenWithOAuthAuthorizationCode(
  redirectUri: string,
  code: string,
  verifier?: string,
): Promise<any> {
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      ...(SPOTIFY_CLIENT_SECRET
        ? { Authorization: spotifyAppCredentials() }
        : {}),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      ...(verifier
        ? { client_id: SPOTIFY_CLIENT_ID, code_verifier: verifier }
        : {}),
    }),
  })
  const json = (await response.json()) as any
  if (!response.ok || !json.access_token || !json.refresh_token) {
    throw new Error(
      `spotify: authorization code exchange failed (${response.status})`,
    )
  }
  return json
}

export async function refreshSpotifyAccessToken() {
  const auth = store.getState().spotify.auth
  if (!auth) throw new Error('spotify: not logged in')

  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      ...(SPOTIFY_CLIENT_SECRET
        ? { Authorization: spotifyAppCredentials() }
        : {}),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: auth.refreshToken,
      ...(!SPOTIFY_CLIENT_SECRET ? { client_id: SPOTIFY_CLIENT_ID } : {}),
    }),
  })
  const json = (await response.json()) as any
  if (!response.ok || !json.access_token) {
    throw new Error(`spotify: token refresh failed (${response.status})`)
  }
  store.dispatch(
    spotifyLoggedIn({
      accessToken: json.access_token,
      refreshToken: json.refresh_token || auth.refreshToken,
      expiresAt: Date.now() + json.expires_in * 1000,
    }),
  )
}

export async function spotifyVerifyTokenValidity() {
  const auth = store.getState().spotify.auth
  if (!auth) {
    logger.warn('spotify: verify token validity: not logged in yet')
    return false
  }

  if (auth.expiresAt < Date.now()) {
    logger.info(
      'spotify: verify token validity: access token expired (by time). refreshing access token using refresh token...',
    )
    // refresh token
    try {
      await refreshSpotifyAccessToken()
      return true
    } catch (err) {
      logger.error(
        { err },
        'spotify: verify token validity: refresh token failed',
      )
      return false
    }
  } else {
    logger.info(
      'spotify: verify token validity: access token is valid (not expired yet)',
    )
  }

  return true
}

async function initiateSpotifyOAuth() {
  return new Promise<void>((resolve, reject) => {
    const serverUri = `http://127.0.0.1:${OAUTH_REDIRECT_SERVER_PORT}`
    const redirectPath = '/oauth/spotify/callback'
    const redirectUri = `${serverUri}${redirectPath}`
    const state = randomBytes(32).toString('hex')
    const verifier = SPOTIFY_CLIENT_SECRET
      ? undefined
      : randomBytes(48).toString('base64url')
    const authUrl = getSpotifyOAuthRequestUrl(redirectUri, state, verifier)

    // create a http server on a random port that is not in use
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '', serverUri)
      if (url.pathname === redirectPath) {
        // handle spotify callback
        const code = url.searchParams.get('code')
        if (url.searchParams.get('state') !== state) {
          res.writeHead(400).end('Invalid OAuth state')
          return
        }
        if (code) {
          getSpotifyAccessTokenWithOAuthAuthorizationCode(
            redirectUri,
            code,
            verifier,
          )
            .then((payload) => {
              store.dispatch(
                spotifyLoggedIn({
                  accessToken: payload.access_token,
                  refreshToken: payload.refresh_token,
                  expiresAt: Date.now() + payload.expires_in * 1000,
                }),
              )
              res.end('Logged in! You can close this window now.')
              server.close()
              resolve()
            })
            .catch((error) => {
              res.writeHead(502).end('Spotify authorization failed.')
              server.close()
              reject(error)
            })
        } else {
          res.writeHead(400).end('Spotify authorization was not completed.')
          server.close()
          reject(new Error('spotify: authorization was not completed'))
        }
      } else {
        res.end('Invalid request')
      }
    })

    server.once('error', reject)
    server.listen(OAUTH_REDIRECT_SERVER_PORT, '127.0.0.1', () => {
      const handoffFile = process.env.SPOTIFY_AUTH_HANDOFF_FILE
      if (handoffFile) {
        try {
          writeFileSync(handoffFile, authUrl, { mode: 0o600, flag: 'wx' })
          logger.info('spotify: waiting for authorization')
        } catch (error) {
          server.close()
          reject(error)
        }
        return
      }
      logger.info(
        `spotify: auth: Open this URL in your browser to continue with Spotify OAuth: ${authUrl}`,
      )
    })
  })
}

export async function dispatchSpotifyAuth() {
  if (await spotifyVerifyTokenValidity()) return

  return initiateSpotifyOAuth()
}
