import { PayloadAction, createSlice } from '@reduxjs/toolkit'

interface SpotifyState {
  auth: SpotifyAuthStateLoggedIn | SpotifyAuthStateEmpty
  radarPlaylist?: { id: string; ownerId: string }
}

interface SpotifyAuthStateLoggedIn {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

type SpotifyAuthStateEmpty = null

const initialState: SpotifyState = {
  auth: null,
}

export const spotifySlice = createSlice({
  name: 'spotify',
  initialState,
  reducers: {
    spotifyLoggedIn: (
      state,
      action: PayloadAction<SpotifyAuthStateLoggedIn>,
    ) => {
      state.auth = action.payload
    },
    spotifyLoggedOut: (state) => {
      state.auth = null
      delete state.radarPlaylist
    },
    spotifyRadarPlaylistChanged: (
      state,
      action: PayloadAction<{ id: string; ownerId: string }>,
    ) => {
      state.radarPlaylist = action.payload
    },
  },
})

export const {
  spotifyLoggedIn,
  spotifyLoggedOut,
  spotifyRadarPlaylistChanged,
} = spotifySlice.actions

export const spotifyReducer = spotifySlice.reducer
