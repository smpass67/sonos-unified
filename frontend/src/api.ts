import type {
  AppSettings,
  FavoriteItem,
  LineInSource,
  QueueItem,
  SpotifyItem,
  SpotifyProfile,
  SpotifySearchResult,
  SystemState,
} from "./types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (!resp.ok) {
    let message = `Request failed (${resp.status})`;
    try {
      const data = await resp.json();
      if (data?.detail) {
        message = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      }
    } catch {
      const text = await resp.text();
      if (text) message = text.slice(0, 200);
    }
    throw new Error(message);
  }
  return resp.json() as Promise<T>;
}

export const api = {
  // System & Discovery
  getState: () => request<SystemState>("/api/state"),
  discover: () => request<SystemState>("/api/discover", { method: "POST" }),
  refresh: () => request<SystemState>("/api/refresh", { method: "POST" }),
  pauseAll: () => request<SystemState>("/api/pause-all", { method: "POST" }),

  // Playback
  play: (uid: string) => request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/play`, { method: "POST" }),
  pause: (uid: string) => request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/pause`, { method: "POST" }),
  next: (uid: string) => request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/next`, { method: "POST" }),
  previous: (uid: string) => request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/previous`, { method: "POST" }),
  seek: (uid: string, position_sec: number) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/seek`, {
      method: "POST",
      body: JSON.stringify({ position_sec }),
    }),
  setPlayMode: (uid: string, payload: { shuffle?: boolean; repeat?: "NONE" | "ALL" | "ONE" }) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/play-mode`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Volume & Mute
  setGroupVolume: (uid: string, volume: number) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/volume`, {
      method: "POST",
      body: JSON.stringify({ volume }),
    }),
  setSpeakerVolume: (uid: string, volume: number) =>
    request<SystemState>(`/api/speakers/${encodeURIComponent(uid)}/volume`, {
      method: "POST",
      body: JSON.stringify({ volume }),
    }),
  setSpeakerMute: (uid: string, muted: boolean) =>
    request<SystemState>(`/api/speakers/${encodeURIComponent(uid)}/mute`, {
      method: "POST",
      body: JSON.stringify({ muted }),
    }),

  // Grouping & Cross-Generation
  setGroupMembership: (member_uid: string, coordinator_uid: string | null) =>
    request<SystemState>("/api/grouping", {
      method: "POST",
      body: JSON.stringify({ member_uid, coordinator_uid }),
    }),
  playSame: (source_coordinator_uid: string, target_coordinator_uid: string) =>
    request<SystemState>("/api/play-same", {
      method: "POST",
      body: JSON.stringify({ source_coordinator_uid, target_coordinator_uid }),
    }),

  // Queue
  getQueue: (uid: string) =>
    request<{ items: QueueItem[] }>(`/api/groups/${encodeURIComponent(uid)}/queue`),
  jumpQueue: (uid: string, index: number) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/queue/jump`, {
      method: "POST",
      body: JSON.stringify({ index }),
    }),
  removeQueueItem: (uid: string, index: number) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/queue/${index}`, {
      method: "DELETE",
    }),
  clearQueue: (uid: string) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/queue`, {
      method: "DELETE",
    }),

  // Favorites & Line-In
  getFavorites: () => request<{ items: FavoriteItem[] }>("/api/favorites"),
  playFavorite: (
    uid: string,
    item: Pick<FavoriteItem, "uri" | "metadata" | "title" | "item_type">
  ) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/play-favorite`, {
      method: "POST",
      body: JSON.stringify(item),
    }),
  getLineIn: () => request<{ sources: LineInSource[] }>("/api/line-in"),
  playLineIn: (uid: string, source_speaker_uid: string, input_type: "line_in" | "tv") =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/play-line-in`, {
      method: "POST",
      body: JSON.stringify({ source_speaker_uid, input_type }),
    }),

  // Spotify
  getSpotifyProfiles: () =>
    request<{ configured: boolean; profiles: SpotifyProfile[] }>("/api/spotify/profiles"),
  getSpotifyAuthUrl: (label?: string) =>
    request<{ auth_url: string; state: string; redirect_uri: string }>(
      `/api/spotify/auth-url${label ? `?label=${encodeURIComponent(label)}` : ""}`
    ),
  exchangeSpotifyCode: (payload: {
    callback_url_or_code: string;
    label?: string;
    state?: string;
  }) =>
    request<{ profile: SpotifyProfile }>("/api/spotify/exchange", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteSpotifyProfile: (profileId: string) =>
    request<{ deleted: boolean }>(`/api/spotify/profiles/${encodeURIComponent(profileId)}`, {
      method: "DELETE",
    }),
  spotifySearch: (q: string, profileId?: string) => {
    const params = new URLSearchParams({ q });
    if (profileId) params.set("profile_id", profileId);
    return request<SpotifySearchResult>(`/api/spotify/search?${params.toString()}`);
  },
  spotifyPlaylists: (profileId?: string) =>
    request<{ items: SpotifyItem[] }>(
      `/api/spotify/me/playlists${profileId ? `?profile_id=${encodeURIComponent(profileId)}` : ""}`
    ),
  spotifyLikedSongs: (profileId?: string) =>
    request<{ items: SpotifyItem[] }>(
      `/api/spotify/me/tracks${profileId ? `?profile_id=${encodeURIComponent(profileId)}` : ""}`
    ),
  spotifyAlbums: (profileId?: string) =>
    request<{ items: SpotifyItem[] }>(
      `/api/spotify/me/albums${profileId ? `?profile_id=${encodeURIComponent(profileId)}` : ""}`
    ),
  spotifyRecent: (profileId?: string) =>
    request<{ items: SpotifyItem[] }>(
      `/api/spotify/me/recently-played${profileId ? `?profile_id=${encodeURIComponent(profileId)}` : ""}`
    ),
  spotifyPlaylistTracks: (playlistId: string, profileId?: string) =>
    request<{ items: SpotifyItem[] }>(
      `/api/spotify/playlists/${encodeURIComponent(playlistId)}/tracks${
        profileId ? `?profile_id=${encodeURIComponent(profileId)}` : ""
      }`
    ),
  spotifyAlbumTracks: (albumId: string, profileId?: string) =>
    request<{ items: SpotifyItem[] }>(
      `/api/spotify/albums/${encodeURIComponent(albumId)}/tracks${
        profileId ? `?profile_id=${encodeURIComponent(profileId)}` : ""
      }`
    ),
  spotifyArtistTopTracks: (artistId: string, profileId?: string) =>
    request<{ items: SpotifyItem[] }>(
      `/api/spotify/artists/${encodeURIComponent(artistId)}/top-tracks${
        profileId ? `?profile_id=${encodeURIComponent(profileId)}` : ""
      }`
    ),
  playSpotify: (
    uid: string,
    payload: {
      uri: string;
      mode: "play_now" | "play_next" | "queue";
      profile_id?: string;
      is_liked_songs?: boolean;
      is_private_playlist?: boolean;
      playlist_id?: string;
      title?: string;
    }
  ) =>
    request<SystemState>(`/api/groups/${encodeURIComponent(uid)}/play-spotify`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Settings
  getSettings: () => request<AppSettings>("/api/settings"),
  updateSettings: (payload: {
    seed_ips?: string[];
    spotify_client_id?: string;
    spotify_client_secret?: string;
    spotify_redirect_uri?: string;
  }) =>
    request<AppSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
};

export function createWebSocketUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, "0")}`;
}
