import React, { useEffect, useState } from "react";
import { Cable, ListMusic, Play, Radio, RefreshCw, Tv } from "lucide-react";
import { api } from "../api";
import type { FavoriteItem, LineInSource, RoomGroup, SystemState } from "../types";
import { GenBadge } from "./GenBadge";

interface FavoritesViewProps {
  activeGroup: RoomGroup | null;
  onStateUpdate: (st: SystemState) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export const FavoritesView: React.FC<FavoritesViewProps> = ({
  activeGroup,
  onStateUpdate,
  onToast,
}) => {
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [lineIns, setLineIns] = useState<LineInSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "favorites" | "playlists" | "inputs">("all");

  const loadData = async () => {
    setLoading(true);
    try {
      const [favRes, lineRes] = await Promise.all([api.getFavorites(), api.getLineIn()]);
      setFavorites(favRes.items);
      setLineIns(lineRes.sources);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handlePlayFavorite = async (item: FavoriteItem) => {
    if (!activeGroup) {
      onToast("Select a Sonos room first", true);
      return;
    }
    try {
      const next = await api.playFavorite(activeGroup.coordinator_uid, {
        uri: item.uri,
        metadata: item.metadata,
        title: item.title,
        item_type: item.item_type,
      });
      onStateUpdate(next);
      onToast(`Playing "${item.title}" on ${activeGroup.name}`);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const handlePlayLineIn = async (src: LineInSource) => {
    if (!activeGroup) {
      onToast("Select a Sonos room first", true);
      return;
    }
    if (
      activeGroup.household_id &&
      src.household_id &&
      activeGroup.household_id !== src.household_id
    ) {
      onToast(
        `${src.speaker_name}'s input is on ${src.generation}. Switch active room to an ${src.generation} speaker to play it.`,
        true
      );
      return;
    }
    try {
      const next = await api.playLineIn(
        activeGroup.coordinator_uid,
        src.speaker_uid,
        src.input_type
      );
      onStateUpdate(next);
      onToast(
        `Switched ${activeGroup.name} to ${src.speaker_name} ${
          src.input_type === "tv" ? "TV" : "Line-In"
        }`
      );
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const sonosFavs = favorites.filter((f) => f.item_type === "favorite");
  const sonosPlaylists = favorites.filter((f) => f.item_type === "sonos_playlist");

  return (
    <div className="space-y-4 pb-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1.5 overflow-x-auto">
          {(
            [
              ["all", "All"],
              ["favorites", "Favorites"],
              ["playlists", "Playlists"],
              ["inputs", "Line-In / TV"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setFilter(k)}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium border transition ${
                filter === k
                  ? "border-zinc-500 bg-surface-800 text-zinc-100"
                  : "border-zinc-800 bg-surface-900 text-zinc-400"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          onClick={loadData}
          disabled={loading}
          className="rounded-full bg-surface-900 border border-zinc-800 p-2 text-zinc-400"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Line-In & TV Inputs (Play:5, Connect, Soundbars) */}
      {(filter === "all" || filter === "inputs") && lineIns.length > 0 && (
        <div className="space-y-2">
          <h3 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Line-In &amp; TV Inputs
          </h3>
          {lineIns.map((src) => (
            <button
              key={`${src.speaker_uid}-${src.input_type}`}
              onClick={() => handlePlayLineIn(src)}
              className="w-full flex items-center justify-between rounded-xl border border-zinc-800/80 bg-surface-900 p-3 text-left active:bg-surface-800"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-800 text-zinc-300">
                  {src.input_type === "tv" ? (
                    <Tv className="h-5 w-5" />
                  ) : (
                    <Cable className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-sm font-medium text-zinc-100">
                      {src.speaker_name} · {src.input_type === "tv" ? "TV Input" : "Line-In"}
                    </p>
                    <GenBadge generation={src.generation} compact />
                  </div>
                  <p className="truncate text-xs text-zinc-500">{src.model_name}</p>
                </div>
              </div>
              <Play className="h-4 w-4 text-zinc-400 shrink-0" />
            </button>
          ))}
        </div>
      )}

      {/* Sonos Favorites */}
      {(filter === "all" || filter === "favorites") && (
        <div className="space-y-2">
          <h3 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Sonos Favorites
          </h3>
          {loading ? (
            <p className="text-xs text-zinc-500 px-1">Loading favorites from S1 &amp; S2...</p>
          ) : sonosFavs.length === 0 ? (
            <div className="rounded-xl border border-zinc-800/70 bg-surface-900 p-4 text-center text-xs text-zinc-500">
              No Sonos Favorites saved on your speakers.
            </div>
          ) : (
            sonosFavs.map((item) => (
              <button
                key={item.id}
                onClick={() => handlePlayFavorite(item)}
                className="w-full flex items-center gap-3 rounded-xl border border-zinc-800/80 bg-surface-900 p-2.5 text-left active:bg-surface-800"
              >
                <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-surface-800 flex items-center justify-center">
                  {item.album_art ? (
                    <img src={item.album_art} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <Radio className="h-5 w-5 text-zinc-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-sm font-medium text-zinc-100">{item.title}</p>
                    <GenBadge generation={item.generation} compact />
                  </div>
                  {item.description && (
                    <p className="truncate text-xs text-zinc-400">{item.description}</p>
                  )}
                </div>
                <Play className="h-4 w-4 text-zinc-400 shrink-0 mr-1" />
              </button>
            ))
          )}
        </div>
      )}

      {/* Sonos Playlists */}
      {(filter === "all" || filter === "playlists") && sonosPlaylists.length > 0 && (
        <div className="space-y-2">
          <h3 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Sonos Playlists
          </h3>
          {sonosPlaylists.map((item) => (
            <button
              key={item.id}
              onClick={() => handlePlayFavorite(item)}
              className="w-full flex items-center gap-3 rounded-xl border border-zinc-800/80 bg-surface-900 p-2.5 text-left active:bg-surface-800"
            >
              <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-surface-800 flex items-center justify-center">
                {item.album_art ? (
                  <img src={item.album_art} alt="" className="h-full w-full object-cover" />
                ) : (
                  <ListMusic className="h-5 w-5 text-zinc-500" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-sm font-medium text-zinc-100">{item.title}</p>
                  <GenBadge generation={item.generation} compact />
                </div>
                <p className="truncate text-xs text-zinc-500">Sonos Playlist</p>
              </div>
              <Play className="h-4 w-4 text-zinc-400 shrink-0 mr-1" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
