export type Generation = "S1" | "S2" | "Unknown";

export interface TrackInfo {
  title: string;
  artist: string;
  album: string;
  album_art: string | null;
  duration_sec: number;
  position_sec: number;
  uri: string;
  playlist_position: number | null;
  is_stream: boolean;
}

export interface SpeakerInfo {
  uid: string;
  ip: string;
  name: string;
  model_name: string;
  software_version: string;
  generation: Generation;
  household_id: string;
  coordinator_uid: string;
  is_coordinator: boolean;
  volume: number;
  muted: boolean;
  has_line_in: boolean;
  has_tv_input: boolean;
  online: boolean;
}

export interface RoomGroup {
  coordinator_uid: string;
  name: string;
  member_uids: string[];
  members: SpeakerInfo[];
  generation: Generation;
  household_id: string;
  playback_state: string;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: "NONE" | "ALL" | "ONE" | string;
  track: TrackInfo;
}

export interface SystemState {
  groups: RoomGroup[];
  speakers: SpeakerInfo[];
  households: Record<string, Generation>;
  discovering: boolean;
  last_updated: number;
  error: string | null;
}

export interface QueueItem {
  index: number;
  title: string;
  artist: string;
  album: string;
  album_art: string | null;
  uri: string;
}

export interface FavoriteItem {
  id: string;
  title: string;
  description: string;
  album_art: string | null;
  uri: string;
  metadata: string;
  generation: Generation;
  household_id: string;
  item_type: "favorite" | "sonos_playlist";
}

export interface LineInSource {
  speaker_uid: string;
  speaker_name: string;
  model_name: string;
  generation: Generation;
  household_id: string;
  input_type: "line_in" | "tv";
  uri: string;
}

export interface SpotifyProfile {
  id: string;
  label: string;
  spotify_user_id: string;
  display_name: string;
  avatar_url: string | null;
}

export interface SpotifyItem {
  id: string;
  uri: string;
  name: string;
  subtitle: string;
  image_url: string | null;
  item_type: "track" | "album" | "playlist" | "artist";
  duration_ms?: number | null;
  track_count?: number | null;
  is_public?: boolean | null;
  owner_name?: string | null;
}

export interface SpotifySearchResult {
  tracks: SpotifyItem[];
  albums: SpotifyItem[];
  playlists: SpotifyItem[];
  artists: SpotifyItem[];
}

export interface AppSettings {
  seed_ips: string[];
  spotify_client_id: string;
  spotify_has_secret: boolean;
  spotify_redirect_uri: string;
  spotify_profiles: SpotifyProfile[];
}

export type ActiveTab = "rooms" | "spotify" | "favorites" | "queue" | "settings";
