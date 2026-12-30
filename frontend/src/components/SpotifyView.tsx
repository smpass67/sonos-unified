import React, { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  Heart,
  ListMusic,
  Music,
  Play,
  Plus,
  Search,
  Settings,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  RoomGroup,
  SpotifyItem,
  SpotifyProfile,
  SpotifySearchResult,
  SystemState,
} from "../types";

interface SpotifyViewProps {
  activeGroup: RoomGroup | null;
  profiles: SpotifyProfile[];
  spotifyConfigured: boolean;
  selectedProfileId: string;
  onSelectProfile: (profileId: string) => void;
  onGoToSettings: () => void;
  onStateUpdate: (st: SystemState) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

type LibrarySection = "playlists" | "liked" | "albums" | "recent";

interface DrillState {
  title: string;
  subtitle?: string;
  kind: "playlist" | "album" | "artist";
  id: string;
  uri: string;
  isPublic?: boolean | null;
  items: SpotifyItem[];
}

export const SpotifyView: React.FC<SpotifyViewProps> = ({
  activeGroup,
  profiles,
  spotifyConfigured,
  selectedProfileId,
  onSelectProfile,
  onGoToSettings,
  onStateUpdate,
  onToast,
}) => {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SpotifySearchResult | null>(null);
  const [section, setSection] = useState<LibrarySection>("playlists");
  const [items, setItems] = useState<SpotifyItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [drill, setDrill] = useState<DrillState | null>(null);

  const activeProfile =
    profiles.find((p) => p.id === selectedProfileId) || profiles[0] || null;

  useEffect(() => {
    if (!activeProfile) return;
    if (query.trim()) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setDrill(null);
      try {
        let res: { items: SpotifyItem[] };
        if (section === "playlists") {
          res = await api.spotifyPlaylists(activeProfile.id);
        } else if (section === "liked") {
          res = await api.spotifyLikedSongs(activeProfile.id);
        } else if (section === "albums") {
          res = await api.spotifyAlbums(activeProfile.id);
        } else {
          res = await api.spotifyRecent(activeProfile.id);
        }
        if (!cancelled) setItems(res.items);
      } catch (err) {
        if (!cancelled) onToast((err as Error).message, true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [activeProfile?.id, section, query]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q || !activeProfile) return;
    setLoading(true);
    setDrill(null);
    try {
      const res = await api.spotifySearch(q, activeProfile.id);
      setSearchResults(res);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setLoading(false);
    }
  };

  const clearSearch = () => {
    setQuery("");
    setSearchResults(null);
  };

  const requireRoom = (): RoomGroup | null => {
    if (!activeGroup) {
      onToast("Select a Sonos room first", true);
      return null;
    }
    return activeGroup;
  };

  const handlePlayItem = async (
    item: SpotifyItem,
    mode: "play_now" | "queue" = "play_now"
  ) => {
    const room = requireRoom();
    if (!room || !activeProfile) return;
    try {
      const isPrivatePlaylist = item.item_type === "playlist" && item.is_public === false;
      const next = await api.playSpotify(room.coordinator_uid, {
        uri: item.uri,
        mode,
        profile_id: activeProfile.id,
        is_private_playlist: isPrivatePlaylist,
        playlist_id: item.item_type === "playlist" ? item.id : undefined,
        title: item.name,
      });
      onStateUpdate(next);
      onToast(
        mode === "play_now"
          ? `Playing "${item.name}" on ${room.name}`
          : `Queued "${item.name}" on ${room.name}`
      );
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const handlePlayAllLiked = async () => {
    const room = requireRoom();
    if (!room || !activeProfile) return;
    try {
      const next = await api.playSpotify(room.coordinator_uid, {
        uri: "spotify:collection:tracks",
        mode: "play_now",
        profile_id: activeProfile.id,
        is_liked_songs: true,
        title: "Liked Songs",
      });
      onStateUpdate(next);
      onToast(`Playing ${activeProfile.label}'s Liked Songs on ${room.name}`);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const handleOpenContainer = async (item: SpotifyItem) => {
    if (!activeProfile) return;
    setLoading(true);
    try {
      let res: { items: SpotifyItem[] };
      if (item.item_type === "playlist") {
        res = await api.spotifyPlaylistTracks(item.id, activeProfile.id);
      } else if (item.item_type === "album") {
        res = await api.spotifyAlbumTracks(item.id, activeProfile.id);
      } else {
        res = await api.spotifyArtistTopTracks(item.id, activeProfile.id);
      }
      setDrill({
        title: item.name,
        subtitle: item.subtitle,
        kind: item.item_type === "artist" ? "artist" : item.item_type === "album" ? "album" : "playlist",
        id: item.id,
        uri: item.uri,
        isPublic: item.is_public,
        items: res.items,
      });
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setLoading(false);
    }
  };

  if (!spotifyConfigured || profiles.length === 0) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-surface-900 p-6 text-center space-y-4 mt-2">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-spotify/15 text-spotify">
          <Music className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-zinc-100">Connect Spotify Accounts</h3>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Connect one or more family Spotify profiles in Settings to search tracks, browse each
            person&apos;s playlists and Liked Songs, and play them on both S1 and S2 Sonos speakers.
          </p>
        </div>
        <button
          onClick={onGoToSettings}
          className="inline-flex items-center gap-2 rounded-full bg-spotify px-5 py-2.5 text-sm font-semibold text-surface-950 active:scale-95"
        >
          <Settings className="h-4 w-4" />
          Open Spotify Setup
        </button>
      </div>
    );
  }

  const renderItemRow = (item: SpotifyItem) => {
    const isContainer = item.item_type !== "track";
    return (
      <div
        key={`${item.item_type}-${item.id}`}
        onClick={() => (isContainer ? handleOpenContainer(item) : handlePlayItem(item, "play_now"))}
        className="flex items-center gap-3 rounded-xl bg-surface-900/90 border border-zinc-800/70 p-2.5 active:bg-surface-800 cursor-pointer"
      >
        <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-surface-800 flex items-center justify-center">
          {item.image_url ? (
            <img src={item.image_url} alt="" className="h-full w-full object-cover" loading="lazy" />
          ) : (
            <Disc3 className="h-5 w-5 text-zinc-500" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-zinc-100">{item.name}</p>
          <p className="truncate text-xs text-zinc-400">
            {item.subtitle}
            {item.item_type === "playlist" && item.is_public === false ? " · Private" : ""}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          {item.item_type !== "artist" && (
            <>
              <button
                onClick={() => handlePlayItem(item, "play_now")}
                title="Play now"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-spotify/15 text-spotify active:scale-95"
              >
                <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
              </button>
              <button
                onClick={() => handlePlayItem(item, "queue")}
                title="Add to queue"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-800 text-zinc-300 active:scale-95"
              >
                <Plus className="h-4 w-4" />
              </button>
            </>
          )}
          {isContainer && (
            <button
              onClick={() => handleOpenContainer(item)}
              className="flex h-8 w-6 items-center justify-center text-zinc-500"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3 pb-6">
      {/* Family Profile Switcher Bar */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
        {profiles.map((p) => {
          const active = p.id === activeProfile?.id;
          return (
            <button
              key={p.id}
              onClick={() => {
                onSelectProfile(p.id);
                setSearchResults(null);
                setDrill(null);
              }}
              className={`shrink-0 inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? "border-spotify/70 bg-spotify/15 text-emerald-300"
                  : "border-zinc-800 bg-surface-900 text-zinc-400"
              }`}
            >
              {p.avatar_url ? (
                <img src={p.avatar_url} alt="" className="h-4 w-4 rounded-full object-cover" />
              ) : (
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-zinc-700 text-[10px] text-zinc-200">
                  {p.label.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span>{p.label}</span>
            </button>
          );
        })}
      </div>

      {/* Search Form */}
      <form onSubmit={handleSearch} className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search Spotify songs, albums, playlists..."
          className="w-full rounded-xl border border-zinc-800 bg-surface-900 py-2.5 pl-10 pr-9 text-sm text-zinc-100 placeholder-zinc-500 focus:border-spotify focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={clearSearch}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </form>

      {/* Drill-down view (Playlist / Album / Artist tracks) */}
      {drill ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 rounded-2xl bg-surface-900 border border-zinc-800 p-3">
            <button
              onClick={() => setDrill(null)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-800 text-zinc-300"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-sm font-semibold text-zinc-100">{drill.title}</h3>
              {drill.subtitle && (
                <p className="truncate text-xs text-zinc-400">{drill.subtitle}</p>
              )}
            </div>
            {drill.kind !== "artist" && (
              <button
                onClick={() =>
                  handlePlayItem(
                    {
                      id: drill.id,
                      uri: drill.uri,
                      name: drill.title,
                      subtitle: drill.subtitle || "",
                      image_url: null,
                      item_type: drill.kind,
                      is_public: drill.isPublic,
                    },
                    "play_now"
                  )
                }
                className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-spotify px-3.5 py-1.5 text-xs font-semibold text-surface-950"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Play All
              </button>
            )}
          </div>
          <div className="space-y-2">{drill.items.map(renderItemRow)}</div>
        </div>
      ) : searchResults ? (
        /* Search Results */
        <div className="space-y-4">
          {searchResults.tracks.length > 0 && (
            <div className="space-y-2">
              <h4 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Tracks
              </h4>
              {searchResults.tracks.map(renderItemRow)}
            </div>
          )}
          {searchResults.albums.length > 0 && (
            <div className="space-y-2">
              <h4 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Albums
              </h4>
              {searchResults.albums.map(renderItemRow)}
            </div>
          )}
          {searchResults.playlists.length > 0 && (
            <div className="space-y-2">
              <h4 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Playlists
              </h4>
              {searchResults.playlists.map(renderItemRow)}
            </div>
          )}
          {searchResults.artists.length > 0 && (
            <div className="space-y-2">
              <h4 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Artists
              </h4>
              {searchResults.artists.map(renderItemRow)}
            </div>
          )}
        </div>
      ) : (
        /* Library Tabs */
        <>
          <div className="grid grid-cols-4 gap-1.5 rounded-xl bg-surface-900 p-1 border border-zinc-800/80">
            {(
              [
                ["playlists", "Playlists"],
                ["liked", "Liked"],
                ["albums", "Albums"],
                ["recent", "Recent"],
              ] as [LibrarySection, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setSection(key)}
                className={`rounded-lg py-1.5 text-xs font-medium transition ${
                  section === key
                    ? "bg-surface-800 text-zinc-100 shadow"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {section === "liked" && items.length > 0 && (
            <button
              onClick={handlePlayAllLiked}
              className="w-full flex items-center justify-between rounded-xl bg-gradient-to-r from-emerald-600/30 to-indigo-600/25 border border-emerald-500/30 px-4 py-3 active:scale-[0.99] transition"
            >
              <div className="flex items-center gap-3">
                <Heart className="h-5 w-5 text-spotify fill-current" />
                <div className="text-left">
                  <p className="text-sm font-semibold text-zinc-100">
                    Play {activeProfile?.label}&apos;s Liked Songs
                  </p>
                  <p className="text-xs text-zinc-400">
                    Streams directly to {activeGroup?.name || "selected room"} (S1 & S2)
                  </p>
                </div>
              </div>
              <Play className="h-5 w-5 text-spotify fill-current" />
            </button>
          )}

          {loading ? (
            <div className="py-10 text-center text-xs text-zinc-500">Loading Spotify library...</div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              <ListMusic className="h-8 w-8 mx-auto mb-2 text-zinc-700" />
              Nothing found in this section.
            </div>
          ) : (
            <div className="space-y-2">{items.map(renderItemRow)}</div>
          )}
        </>
      )}
    </div>
  );
};
