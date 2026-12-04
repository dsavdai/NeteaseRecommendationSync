import type { NeteaseSong } from 'api/netease'
import { Converter } from 'opencc-js'
import { pinyin } from 'pinyin-pro'

const toSimplified = Converter({ from: 'tw', to: 'cn' })
const toTraditional = Converter({ from: 'cn', to: 'tw' })
const hasHan = /[\u3400-\u9fff]/
const versions: [string, RegExp][] = [
  ['live', /\blive\b|现场|演唱会/i],
  ['remix', /\b(?:remix|mix)\b|混音/i],
  ['acoustic', /\bacoustic\b|不插电|弹唱/i],
  ['instrumental', /\binstrumental\b|伴奏|纯音乐/i],
  ['orchestral', /\borchestral\b|管弦|交响/i],
  ['piano', /\bpiano\b|钢琴版/i],
  ['sped-up', /\bsped[\s-]*up\b|加速|倍速/i],
  ['slowed', /\bslowed\b|慢速|降速/i],
  ['demo', /\bdemo\b|小样/i],
  ['rerecorded', /\bre[\s-]?record|重录|重生版/i],
  ['mandarin', /\bmandarin version\b|国语版|中文版/i],
  ['cantonese', /\bcantonese version\b|粤语版/i],
  ['english', /\benglish version\b|英文版/i],
  ['female-vocal', /女声版|女版/i],
  ['male-vocal', /男声版|男版/i],
  ['cover', /\bcover\b|翻唱/i],
  ['pitched', /\bpitch|升调|降调|变调/i],
]

export interface SpotifyCandidate {
  id: string
  uri: string
  name: string
  artists: { id?: string; name: string }[]
  album: { name: string }
  duration_ms?: number
  is_playable?: boolean
}

export function normalizeMusicText(text: string): string {
  return toSimplified(text.normalize('NFKC'))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
}

export function searchableTitle(title: string): string {
  const normalized = toSimplified(title.normalize('NFKC'))
  if (
    /^(?:电影|电视剧|影视|网剧|剧集)[《「"“].*(?:主题曲|插曲|片头曲|片尾曲|原声带)/i.test(
      normalized,
    )
  )
    return ''
  return normalized
    .replace(
      /\s*[-–]\s*(?:电影|电视剧|影视|网剧|剧集)[《「"“].*(?:主题曲|插曲|片头曲|片尾曲|原声带)\s*$/i,
      '',
    )
    .replace(
      /\s*\((?:电影|电视剧|影视|网剧|剧集)[《「"“].*(?:主题曲|插曲|片头曲|片尾曲|原声带)\)\s*$/i,
      '',
    )
    .replace(
      /\s*[-–]\s*From\s+["“].*["”].*(?:Theme Song|Soundtrack|OST)\s*$/i,
      '',
    )
    .replace(
      /[（(]\s*(?:prod\.?\s+(?:by\b)?|produced by\b|feat\.?\s|ft\.?\s|featuring\s)[^）)]*[）)]/gi,
      '',
    )
    .replace(/\s+-\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, '')
    .replace(/\s*(?:[-–]\s*|\()\s*studio(?:\s+version)?\s*\)?\s*$/i, '')
    .replace(
      /\s*(?:[-–]\s*|[（(])(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?[）)]?\s*$/i,
      '',
    )
    .trim()
}

function isRecordingLabel(text: string) {
  return (
    /\bversion\b|版/i.test(text) ||
    versions.some(([, expression]) => expression.test(text))
  )
}

function titleParts(title: string) {
  const clean = searchableTitle(title)
  const main = [normalizeMusicText(clean)].filter(Boolean)
  const translations: string[] = []
  const bilingual = clean.match(/^(.*?)\s*\(([^()]*)\)\s*$/)
  if (
    bilingual &&
    hasHan.test(bilingual[1]) !== hasHan.test(bilingual[2]) &&
    !isRecordingLabel(bilingual[2])
  ) {
    main.push(normalizeMusicText(bilingual[1]))
    translations.push(normalizeMusicText(bilingual[2]))
  }
  return {
    main: main.filter(Boolean),
    translations: translations.filter(Boolean),
  }
}

function overlap(left: string[], right: string[]) {
  return left.some((key) => right.includes(key))
}

function normalizeArtist(name: string) {
  return normalizeMusicText(name.replace(/[&＆]/g, ' and '))
}

export function primaryArtistNames(song: NeteaseSong) {
  const name = song.artists[0] || ''
  const names = [name, ...(song.artistAliases || [])]
  const nickname = name
    .normalize('NFKC')
    .match(/^([^()]+)\(([\u3400-\u9fff]{3,})\)$/)
  if (nickname && hasHan.test(nickname[1])) names.push(nickname[1], nickname[2])
  return [...new Set(names.filter(Boolean))]
}

function artistRomanization(name: string) {
  return hasHan.test(name)
    ? pinyin(toSimplified(name), { toneType: 'none', mode: 'surname' })
    : ''
}

export function spotifySearchTitles(song: NeteaseSong) {
  const titles = [song.name, ...(song.titleAliases || [])]
    .map(searchableTitle)
    .filter(Boolean)
  for (const title of [...titles]) {
    const bilingual = title.match(/^(.*?)\s*\(([^()]*)\)\s*$/)
    if (
      bilingual &&
      hasHan.test(bilingual[1]) !== hasHan.test(bilingual[2]) &&
      !isRecordingLabel(bilingual[2])
    )
      titles.push(bilingual[1])
  }
  return [...new Set(titles.flatMap((title) => [title, toTraditional(title)]))]
}

export function spotifySearchQueries(song: NeteaseSong) {
  const titles = spotifySearchTitles(song)
  const quote = (value: string) => value.replace(/["\\]/g, ' ')
  const artists = [
    ...new Set(
      [
        ...primaryArtistNames(song),
        artistRomanization(song.artists[0] || ''),
      ].filter(Boolean),
    ),
  ]
  if (!titles.length || !artists.length) return []
  const preferredArtist =
    artists.find((artist) => !hasHan.test(artist)) || artists[0]
  const queries = artists
    .slice(0, 4)
    .map((artist) => `track:"${quote(titles[0])}" artist:"${quote(artist)}"`)
  queries.push(
    ...titles
      .slice(1, 4)
      .map(
        (title) => `track:"${quote(title)}" artist:"${quote(preferredArtist)}"`,
      ),
  )
  queries.push(...titles.slice(0, 4).map((title) => `track:"${quote(title)}"`))
  queries.push(...titles.slice(0, 4))
  return [...new Set(queries)].slice(0, 12)
}

export function selectSpotifyMatch<T extends SpotifyCandidate>(
  song: NeteaseSong,
  candidates: T[],
): T | null {
  const title = titleParts(song.name)
  const aliasTitles = (song.titleAliases || []).flatMap(
    (alias) => titleParts(alias).main,
  )
  const artists = song.artists.map(normalizeArtist).filter(Boolean)
  const primaryNames = primaryArtistNames(song).map(normalizeArtist)
  const romanizedArtist = normalizeArtist(
    artistRomanization(song.artists[0] || ''),
  )
  const version = versions
    .filter(([, expression]) => expression.test(searchableTitle(song.name)))
    .map(([name]) => name)
    .join('|')
  const sourceAlbums = titleParts(song.album).main
  if (!title.main.length || artists.length === 0) return null

  const matches = candidates
    .flatMap((track) => {
      const trackArtists = track.artists.map((artist) =>
        normalizeArtist(artist.name),
      )
      const targetTitle = titleParts(track.name)
      const targetVersion = versions
        .filter(([, expression]) =>
          expression.test(searchableTitle(track.name)),
        )
        .map(([name]) => name)
        .join('|')
      const titleQuality = overlap(
        [...title.main, ...aliasTitles],
        targetTitle.main,
      )
        ? 2
        : overlap(title.translations, targetTitle.main) ||
          overlap(targetTitle.translations, title.main)
        ? 1
        : 0
      const durationDifference = Math.abs(
        (song.durationMs || 0) - (track.duration_ms || 0),
      )
      const tightDuration =
        !!song.durationMs && !!track.duration_ms && durationDifference <= 1000
      const directArtist = overlap(primaryNames, trackArtists)
      const albumMatches = overlap(
        sourceAlbums,
        titleParts(track.album.name).main,
      )
      const phoneticArtist =
        !!romanizedArtist &&
        trackArtists.includes(romanizedArtist) &&
        tightDuration &&
        titleQuality === 2 &&
        (albumMatches || overlap(sourceAlbums, title.main))
      if (
        track.is_playable === false ||
        version !== targetVersion ||
        !titleQuality ||
        (!directArtist && !phoneticArtist) ||
        (titleQuality === 1 && (!directArtist || !tightDuration)) ||
        (song.durationMs &&
          track.duration_ms &&
          durationDifference > Math.max(8000, song.durationMs * 0.05))
      )
        return []
      return [
        {
          track,
          directArtist: Number(directArtist),
          titleQuality,
          artistMatches: trackArtists.filter(
            (artist) =>
              artists.includes(artist) || primaryNames.includes(artist),
          ).length,
          albumMatches: Number(albumMatches),
          durationDifference:
            song.durationMs && track.duration_ms
              ? durationDifference
              : Number.MAX_SAFE_INTEGER,
        },
      ]
    })
    .sort(
      (a, b) =>
        b.directArtist - a.directArtist ||
        b.titleQuality - a.titleQuality ||
        b.artistMatches - a.artistMatches ||
        b.albumMatches - a.albumMatches ||
        a.durationDifference - b.durationDifference,
    )

  return matches[0]?.track || null
}
