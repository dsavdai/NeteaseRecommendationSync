import {
  SpotifyCandidate,
  selectSpotifyMatch,
  spotifySearchQueries,
} from './spotifyMatch'
import assert from 'node:assert/strict'
import { test } from 'node:test'

function candidate(
  name: string,
  artist: string,
  album = 'Album',
): SpotifyCandidate {
  return {
    id: 'track',
    uri: 'spotify:track:track',
    name,
    artists: [{ name: artist }],
    album: { name: album },
  }
}

function song(name: string, artist: string) {
  return { id: 1, name, artists: [artist], album: 'Album', reason: '' }
}

test('rejects the observed wrong-song and wrong-artist matches', () => {
  const regressions = [
    ['Ghiblian Magic', 'ldst', 'Ghiblian Magic - 纯音乐', 'William'],
    ['The King', 'Paperman', 'The King', 'Conan Gray'],
    ['ITS OKAY NOW', '刘楚', 'I Luv This Shit', 'August Alsina'],
    ['la vie en rose', 'Olivia Herdt', 'La vie en rose', 'Louis Armstrong'],
    [
      'Miss You So (Prod. by Midi Mafia)',
      'Frank Ocean',
      'A Thousand Miles',
      'Vanessa Carlton',
    ],
    ['两 难', '加木', '两 难', 'OVO'],
    ['Bittersweet Poetry', 'Kanye West', 'Bittersweet Poetry', 'Slump'],
    ['♡B l u e ℉', 'BlueLee', 'Pump It', 'Black Eyed Peas'],
    ['Get You', 'Daniel Caesar', 'Dear You', 'Cosmos People'],
  ]
  for (const [title, artist, wrongTitle, wrongArtist] of regressions) {
    assert.equal(
      selectSpotifyMatch(song(title, artist), [
        candidate(wrongTitle, wrongArtist),
      ]),
      null,
    )
  }
})

test('normalizes Chinese scripts, case, punctuation and artist spacing', () => {
  for (const [title, artist, targetTitle, targetArtist] of [
    ['哪里都是你', '队长', '哪裡都是你', '隊長'],
    ['还是会想你', '林达浪', '還是會想你', '林達浪'],
    ['精卫', '30年前，50年后', '精衛', '30年前,50年後'],
    ['99', 'TizzyT', '99', 'Tizzy T'],
    ['LA VIE EN ROSE', 'Olivia Herdt', 'La vie en rose', 'Olivia Herdt'],
  ]) {
    const track = candidate(targetTitle, targetArtist)
    assert.equal(selectSpotifyMatch(song(title, artist), [track]), track)
  }
})

test('ignores production and remaster labels while preserving recording versions', () => {
  const track = candidate('Miss You So', 'Frank Ocean')
  assert.equal(
    selectSpotifyMatch(
      song('Miss You So (Prod. by Midi Mafia)', 'Frank Ocean'),
      [track],
    ),
    track,
  )
  assert.ok(
    selectSpotifyMatch(song('Song', 'Artist'), [
      candidate('Song - 2011 Remaster', 'Artist'),
    ]),
  )
  for (const version of [
    'Live',
    'Remix',
    'Acoustic',
    'Instrumental',
    'Sped Up',
  ]) {
    assert.equal(
      selectSpotifyMatch(song('Song', 'Artist'), [
        candidate('Song (' + version + ')', 'Artist'),
      ]),
      null,
    )
    assert.equal(
      selectSpotifyMatch(song('Song (' + version + ')', 'Artist'), [
        candidate('Song', 'Artist'),
      ]),
      null,
    )
  }
  assert.ok(
    selectSpotifyMatch(
      song("My Body Isn't Ready (Orchestral Version from Sound City)", 'sombr'),
      [
        candidate(
          "My Body Isn't Ready - Orchestral Version from Sound City",
          'sombr',
        ),
      ],
    ),
  )
})

test('requires the primary artist and ranks album and duration among valid tracks', () => {
  const source = {
    ...song('Song', 'Lead'),
    artists: ['Lead', 'Guest'],
    durationMs: 180000,
  }
  assert.equal(selectSpotifyMatch(source, [candidate('Song', 'Guest')]), null)
  const wrongAlbum = {
    ...candidate('Song', 'Lead', 'Other'),
    duration_ms: 181000,
  }
  const rightAlbum = { ...candidate('Song', 'Lead'), duration_ms: 182000 }
  assert.equal(selectSpotifyMatch(source, [wrongAlbum, rightAlbum]), rightAlbum)
  assert.equal(
    selectSpotifyMatch(source, [{ ...rightAlbum, duration_ms: 240000 }]),
    null,
  )
  assert.equal(
    selectSpotifyMatch(source, [{ ...rightAlbum, is_playable: false }]),
    null,
  )
  assert.equal(selectSpotifyMatch(song('', 'Lead'), [rightAlbum]), null)
})

test('matches verified artist aliases and soundtrack annotations from the missed songs', () => {
  for (const [title, artist, alias, targetTitle, targetArtist] of [
    [
      '红色高跟鞋',
      '蔡健雅',
      'Tanya Chua',
      '紅色高跟鞋 (Red High Heels)',
      'Tanya Chua',
    ],
    ['爱我还是他', '陶喆', 'David Tao', '愛我還是他', 'David Tao'],
    [
      '这世界那么多人',
      '莫文蔚',
      'Karen Mok',
      '這世界那麼多人 - 電影《我要我們在一起》主題曲',
      'Karen Mok',
    ],
    ['匆匆那年', '王菲', 'Faye Wong', '匆匆那年', 'Faye Wong'],
    [
      '半句再见',
      '孙燕姿',
      'Stefanie Sun',
      '半句再見 - From "At Café 6" / Main Theme Song',
      'Stefanie Sun',
    ],
    ['Letting Go', '蔡健雅', 'Tanya Chua', 'Letting Go', 'Tanya Chua'],
    ['好久不见', '陈奕迅', 'Eason Chan', '好久不見', 'Eason Chan'],
    ['Where Did U Go', 'G.E.M.邓紫棋', 'G.E.M.', 'Where Did U Go', 'G.E.M.'],
  ]) {
    const target = candidate(targetTitle, targetArtist)
    assert.equal(
      selectSpotifyMatch({ ...song(title, artist), artistAliases: [alias] }, [
        target,
      ]),
      target,
    )
    assert.equal(selectSpotifyMatch(song(title, artist), [target]), null)
  }
})

test('normalizes studio labels while preserving live, remix and rerecorded versions', () => {
  const source = song('Wake (Studio)', 'Hillsong Young & Free')
  const studio = candidate('Wake - Studio Version', 'Hillsong Young and Free')
  assert.equal(selectSpotifyMatch(source, [studio]), studio)
  for (const variant of [
    'Live',
    'Remix',
    'G.E.M.重生版',
    'Acoustic',
    'Instrumental',
    '女声版',
    'Special Version',
  ]) {
    assert.equal(
      selectSpotifyMatch(source, [
        candidate('Wake (' + variant + ')', 'Hillsong Young & Free'),
      ]),
      null,
    )
  }
  const alias = { ...song('Song (Live)', 'Artist'), titleAliases: ['Song'] }
  assert.equal(selectSpotifyMatch(alias, [candidate('Song', 'Artist')]), null)
  for (const variant of ['女声版', 'Special Version', 'Live', 'Cover']) {
    assert.equal(
      selectSpotifyMatch(song('中文歌', '歌手'), [
        candidate('中文歌 (' + variant + ')', '歌手'),
      ]),
      null,
    )
  }
})

test('requires tight timing and release evidence for romanized artist names', () => {
  const source = {
    ...song('平凡的一天', '毛不易'),
    album: '平凡的一天',
    durationMs: 276773,
  }
  const target = {
    ...candidate('平凡的一天', 'Mao Buyi', '平凡的一天'),
    duration_ms: 276773,
  }
  assert.equal(selectSpotifyMatch(source, [target]), target)
  assert.equal(
    selectSpotifyMatch({ ...source, durationMs: undefined }, [target]),
    null,
  )
  assert.equal(
    selectSpotifyMatch(source, [{ ...target, duration_ms: 280000 }]),
    null,
  )
  const otherRelease = { ...source, album: 'Original Album' }
  assert.equal(
    selectSpotifyMatch(otherRelease, [
      { ...target, album: { name: 'Cover Album' } },
    ]),
    null,
  )
  assert.equal(
    selectSpotifyMatch(source, [
      { ...target, artists: [{ name: 'Mao Buyi Tribute Band' }] },
    ]),
    null,
  )
})

test('matches bilingual alternative titles using recording length and rejects a different edition', () => {
  const source = { ...song('罗生门（Follow）', '梨冻紧'), durationMs: 243754 }
  const correct = { ...candidate('Follow', '梨冻紧'), duration_ms: 243754 }
  const rerecording = {
    ...candidate('罗生门2024（Follow）', '梨冻紧'),
    duration_ms: 220781,
  }
  assert.equal(selectSpotifyMatch(source, [rerecording, correct]), correct)
  assert.equal(selectSpotifyMatch(source, [rerecording]), null)
  assert.equal(
    selectSpotifyMatch({ ...source, durationMs: undefined }, [correct]),
    null,
  )
})

test('uses credited artist nicknames and preserves the correct cover artist', () => {
  const source = {
    ...song('红豆', '徐泽（要不要买菜）'),
    album: '红豆',
    durationMs: 204179,
  }
  const correct = {
    ...candidate('红豆', '要不要买菜', '红豆'),
    duration_ms: 204179,
  }
  assert.equal(
    selectSpotifyMatch(source, [candidate('紅豆', 'Faye Wong'), correct]),
    correct,
  )
})

test('searches verified names and both Chinese scripts without metadata-only queries', () => {
  const source = {
    ...song('爱我还是他', '陶喆'),
    artistAliases: ['David Tao'],
    titleAliases: ['Who Do You Love?', '电影《示例》主题曲'],
  }
  const queries = spotifySearchQueries(source)
  assert(queries.some((query) => query.includes('artist:"David Tao"')))
  assert(queries.some((query) => query.includes('愛我還是他')))
  assert(queries.some((query) => query.includes('Who Do You Love?')))
  assert(!queries.some((query) => query.includes('示例')))
  assert(queries.length <= 12)
})
