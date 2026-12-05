import type { SynchronizationSpotifySong } from '@prisma/client'

import {
  getNeteaseLikedSongIds,
  getNeteaseUserDetail,
  likeNeteaseMusic,
} from 'api/netease'
import { listSpotifyLikedPages } from 'api/spotify'
import { recordProgress } from 'modules/progress'
import { setTimeout as sleep } from 'node:timers/promises'
import { prisma } from 'prisma'

type Mode = 'recent' | 'preview' | 'history'
const WRITE_INTERVAL_MS = 15_000
let applying = false
let nextWriteAt = 0

export async function dispatchMigrateLikes(
  mode: Mode = 'recent',
  accountId?: number,
) {
  if (mode === 'history' && process.env.NRS_ENABLE_HISTORY_LIKES !== 'true')
    throw new Error('Historical likes require explicit write enablement')
  if (mode === 'preview') return migrateLikes(mode, accountId)
  if (applying) throw new Error('Another likes migration is running')
  applying = true
  try {
    return await migrateLikes(mode, accountId)
  } finally {
    applying = false
  }
}

async function migrateLikes(mode: Mode, accountId?: number) {
  const uid = accountId ?? (await getNeteaseUserDetail()).account?.id
  if (!Number.isSafeInteger(uid) || uid <= 0)
    throw new Error('NetEase account is unavailable')

  const liked = new Set(await getNeteaseLikedSongIds(uid))
  const seenSpotify = new Set<string>()
  const seenNetease = new Set<number>()
  const plan: number[] = []
  const summary = {
    pages: 0,
    scanned: 0,
    unavailable: 0,
    duplicateSpotify: 0,
    unmapped: 0,
    conflicting: 0,
    previouslyMigrated: 0,
    duplicateNetease: 0,
    alreadyLiked: 0,
    pending: 0,
    written: 0,
  }

  for await (const page of listSpotifyLikedPages()) {
    const entries =
      mode === 'recent' ? page.slice(0, 200 - summary.scanned) : page
    summary.pages++
    summary.scanned += entries.length
    const tracks: string[][] = []
    for (const entry of entries) {
      const track = entry?.track
      const originalId = track?.linked_from?.id || track?.id
      if (!originalId || track?.is_local) {
        summary.unavailable++
        continue
      }
      if (seenSpotify.has(originalId)) {
        summary.duplicateSpotify++
        continue
      }
      seenSpotify.add(originalId)
      tracks.push([...new Set([originalId, track?.id || originalId])])
    }

    const rows = await prisma.synchronizationSpotifySong.findMany({
      where: { spotifyId: { in: [...new Set(tracks.flat())] } },
      orderBy: { id: 'desc' },
    })
    const rowsBySpotify = new Map<string, SynchronizationSpotifySong[]>()
    for (const row of rows) {
      const existing = rowsBySpotify.get(row.spotifyId) || []
      existing.push(row)
      rowsBySpotify.set(row.spotifyId, existing)
    }
    const candidates = tracks.map((ids) => {
      const matches = ids.flatMap((id) => rowsBySpotify.get(id) || [])
      const neteaseId = matches[0]?.neteaseId
      return {
        neteaseId,
        conflict: matches.some((row) => row.neteaseId !== neteaseId),
      }
    })
    const targetIds = candidates.flatMap(({ neteaseId, conflict }) =>
      neteaseId === undefined || conflict ? [] : [neteaseId],
    )
    const [mirrors, checkpoints] = await Promise.all([
      prisma.synchronizationNeteaseSong.findMany({
        where: { neteaseId: { in: targetIds } },
        distinct: ['neteaseId'],
        select: { neteaseId: true },
      }),
      prisma.synchronizationSpotifySong.findMany({
        where: { neteaseId: { in: targetIds }, liked: true },
        distinct: ['neteaseId'],
        select: { neteaseId: true },
      }),
    ])
    const mappedNetease = new Set(mirrors.map((row) => row.neteaseId))
    const migratedNetease = new Set(checkpoints.map((row) => row.neteaseId))

    for (const { neteaseId, conflict } of candidates) {
      const targetId = Number(neteaseId)
      if (conflict) {
        summary.conflicting++
      } else if (
        neteaseId === undefined ||
        !mappedNetease.has(neteaseId) ||
        !Number.isSafeInteger(targetId) ||
        targetId <= 0
      ) {
        summary.unmapped++
      } else if (seenNetease.has(targetId)) {
        summary.duplicateNetease++
      } else {
        seenNetease.add(targetId)
        if (liked.has(targetId)) {
          summary.alreadyLiked++
        } else if (migratedNetease.has(neteaseId)) {
          summary.previouslyMigrated++
        } else {
          plan.push(targetId)
        }
      }
    }
    if (mode === 'recent' && summary.scanned === 200) break
  }

  summary.pending = plan.length
  if (mode === 'preview') return summary
  recordProgress('likes-loaded', { count: summary.scanned, stage: 'likes' })

  for (const targetId of plan) {
    const delay = nextWriteAt - Date.now()
    if (delay > 0) await sleep(delay)
    try {
      await likeNeteaseMusic(targetId, true)
    } finally {
      nextWriteAt = Date.now() + WRITE_INTERVAL_MS
    }
    const confirmed = await getNeteaseLikedSongIds(uid)
    if (!confirmed.includes(targetId))
      throw new Error('NetEase like could not be verified')

    // The destination liked list is also a checkpoint if the process exits
    // after the API succeeds and before this local transaction commits.
    await prisma.$transaction([
      prisma.synchronizationNeteaseSong.updateMany({
        where: { neteaseId: BigInt(targetId) },
        data: { liked: true },
      }),
      prisma.synchronizationSpotifySong.updateMany({
        where: { neteaseId: BigInt(targetId) },
        data: { liked: true },
      }),
    ])
    summary.written++
    summary.pending--
  }
  recordProgress('likes-result', { count: summary.written, stage: 'saved' })
  return summary
}
