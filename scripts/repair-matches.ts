import { searchSpotify, spotifyApiRequest } from '../src/api/spotify'
import {
  SpotifyCandidate,
  selectSpotifyMatch,
} from '../src/modules/spotifyMatch'
import { prisma } from '../src/prisma'
import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'

const [playlistId, syncId, mode] = process.argv.slice(2)
assert(/^[a-zA-Z0-9]+$/.test(playlistId || ''), 'Provide playlist ID')
assert(/^[0-9_-]+$/.test(syncId || ''), 'Provide sync ID')
const directory = 'state/repairs/' + syncId
const planFile = directory + '/plan.json'

async function playlistUris(): Promise<string[]> {
  const uris: string[] = []
  let offset = 0
  let more = true
  while (more) {
    const page = await spotifyApiRequest(
      '/v1/playlists/' + playlistId + '/items?limit=50&offset=' + offset,
    )
    for (const entry of page.items) {
      const track = entry.item || entry.track
      assert(
        track?.uri,
        'Playlist contains an unavailable item, review before repairing',
      )
      uris.push(track.uri)
    }
    offset += page.items.length
    more = !!page.next
  }
  return uris
}

async function main() {
  if (mode !== '--apply') {
    const storedRows = await prisma.synchronizationNeteaseSong.findMany({
      where: { syncId },
      orderBy: { id: 'asc' },
    })
    assert(storedRows.length, 'Synchronization does not exist')
    const rows = storedRows.map((row) => ({
      ...row,
      neteaseId: Number(row.neteaseId),
    }))
    const storedMappings = await prisma.synchronizationSpotifySong.findMany({
      where: { syncId },
    })
    const oldMappings = storedMappings.map((row) => ({
      ...row,
      neteaseId: Number(row.neteaseId),
    }))
    const sources = rows.map((row) => ({
      ...row,
      id: row.neteaseId,
      spotifyId: row.spotifyId || undefined,
      artists: JSON.parse(row.artists),
      reason: row.reason || '',
    }))
    const matches: { neteaseId: number; track: SpotifyCandidate | null }[] = []
    for (const source of sources) {
      const track = await searchSpotify(source)
      matches.push({ neteaseId: source.id, track })
    }
    const before = await playlistUris()
    const replacements = new Map(
      oldMappings.map((old) => [
        'spotify:track:' + old.spotifyId,
        matches.find((match) => match.neteaseId === old.neteaseId)?.track
          ?.uri || null,
      ]),
    )
    const after = before.flatMap((uri) => {
      if (!replacements.has(uri)) return [uri]
      const replacement = replacements.get(uri)
      return replacement ? [replacement] : []
    })
    assert(
      after.length <= 100,
      'Repair requires more than one atomic playlist replacement',
    )
    await mkdir(directory, { recursive: true })
    // Exclusive creation preserves the original rollback data on repeated runs.
    await writeFile(
      planFile,
      JSON.stringify(
        {
          playlistId,
          syncId,
          rows,
          oldMappings,
          matches,
          before,
          after,
          status: 'prepared',
        },
        null,
        2,
      ),
      { flag: 'wx' },
    )
    console.log(
      JSON.stringify({
        prepared: matches.length,
        matched: matches.filter((match) => match.track).length,
        skipped: matches
          .filter((match) => !match.track)
          .map(
            (match) =>
              rows.find((row) => row.neteaseId === match.neteaseId)?.name,
          ),
        changed: matches.filter(
          (match) =>
            oldMappings.find((old) => old.neteaseId === match.neteaseId)
              ?.spotifyId !== match.track?.id,
        ).length,
      }),
    )
    return
  }

  const plan = JSON.parse(await readFile(planFile, 'utf8'))
  assert.equal(plan.playlistId, playlistId)
  assert.equal(plan.syncId, syncId)
  for (const match of plan.matches) {
    if (!match.track) continue
    const row = plan.rows.find((row: any) => row.neteaseId === match.neteaseId)
    assert(
      selectSpotifyMatch(
        { ...row, id: row.neteaseId, artists: JSON.parse(row.artists) },
        [match.track],
      ),
      'Repair contains an unverified match',
    )
  }
  const current = await playlistUris()
  assert(
    JSON.stringify(current) === JSON.stringify(plan.before) ||
      JSON.stringify(current) === JSON.stringify(plan.after),
    'Playlist changed since preparation, review the saved plan before applying',
  )
  if (plan.status === 'prepared') {
    await copyFile('prisma/db.sqlite', directory + '/db.sqlite.bak')
    await copyFile('state/store.json', directory + '/store.json.bak')
    plan.status = 'backed-up'
    await writeFile(planFile, JSON.stringify(plan, null, 2))
  }
  if (JSON.stringify(current) !== JSON.stringify(plan.after)) {
    await spotifyApiRequest('/v1/playlists/' + playlistId + '/items', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uris: plan.after }),
    })
  }
  assert.deepEqual(await playlistUris(), plan.after)
  await prisma.$transaction(async (tx) => {
    await tx.synchronizationSpotifySong.deleteMany({ where: { syncId } })
    for (const match of plan.matches) {
      const row = plan.rows.find(
        (row: any) => row.neteaseId === match.neteaseId,
      )
      const track = match.track
      await tx.synchronizationNeteaseSong.update({
        where: { id: row.id },
        data: { spotifyId: track?.id || null },
      })
      if (track) {
        const previous = plan.oldMappings.find(
          (old: any) =>
            old.neteaseId === match.neteaseId && old.spotifyId === track.id,
        )
        await tx.synchronizationSpotifySong.create({
          data: {
            syncId,
            spotifyId: track.id,
            neteaseId: match.neteaseId,
            name: track.name,
            artists: JSON.stringify(
              track.artists.map((artist: any) => artist.name),
            ),
            album: track.album.name,
            liked: previous?.liked || false,
          },
        })
      }
    }
  })
  const snapshot = plan.matches
    .filter((match: any) => match.track)
    .map((match: any) => {
      const source = plan.rows.find(
        (row: any) => row.neteaseId === match.neteaseId,
      )
      return {
        ...match.track,
        originalId: source.neteaseId,
        originalName: source.name,
        originalArtists: JSON.parse(source.artists).join(', '),
        originalAlbum: source.album,
        originalReason: source.reason,
      }
    })
  await writeFile(
    'state/snapshots/' + syncId + '/spotify-tracks.json',
    JSON.stringify(snapshot, null, 2),
  )
  plan.status = 'complete'
  await writeFile(planFile, JSON.stringify(plan, null, 2))
  console.log(
    JSON.stringify({
      repaired: true,
      playlistItems: plan.after.length,
      mappings: snapshot.length,
    }),
  )
}

main()
  .catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
