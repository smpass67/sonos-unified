import React, { useEffect, useState } from "react";
import { ListMusic, Music, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../api";
import type { QueueItem, RoomGroup, SystemState } from "../types";
import { GenBadge } from "./GenBadge";

interface QueueViewProps {
  activeGroup: RoomGroup | null;
  onStateUpdate: (st: SystemState) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export const QueueView: React.FC<QueueViewProps> = ({
  activeGroup,
  onStateUpdate,
  onToast,
}) => {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [loading, setLoading] = useState(false);

  const loadQueue = async () => {
    if (!activeGroup) return;
    setLoading(true);
    try {
      const res = await api.getQueue(activeGroup.coordinator_uid);
      setItems(res.items);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadQueue();
  }, [activeGroup?.coordinator_uid, activeGroup?.track.uri]);

  if (!activeGroup) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-surface-900 p-6 text-center text-xs text-zinc-400">
        Select a Sonos room to view its playback queue.
      </div>
    );
  }

  const currentIdx =
    activeGroup.track.playlist_position !== null
      ? activeGroup.track.playlist_position - 1
      : -1;

  return (
    <div className="space-y-3 pb-6">
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="truncate text-sm font-semibold text-zinc-100">
            {activeGroup.name} Queue
          </h3>
          <GenBadge generation={activeGroup.generation} compact />
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={loadQueue}
            disabled={loading}
            className="rounded-full bg-surface-900 border border-zinc-800 p-2 text-zinc-400"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          {items.length > 0 && (
            <button
              onClick={async () => {
                try {
                  const next = await api.clearQueue(activeGroup.coordinator_uid);
                  onStateUpdate(next);
                  setItems([]);
                  onToast("Queue cleared");
                } catch (err) {
                  onToast((err as Error).message, true);
                }
              }}
              className="rounded-full bg-red-500/10 border border-red-500/30 px-3 py-1.5 text-xs font-medium text-red-300"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {loading && items.length === 0 ? (
        <div className="py-10 text-center text-xs text-zinc-500">Loading queue...</div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800/80 bg-surface-900 p-8 text-center space-y-2">
          <ListMusic className="h-8 w-8 text-zinc-600 mx-auto" />
          <p className="text-sm font-medium text-zinc-300">Queue is empty</p>
          <p className="text-xs text-zinc-500">
            Play tracks from Spotify or Sonos Favorites to populate this room&apos;s queue.
          </p>
        </div>
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => {
            const isCurrent = item.index === currentIdx;
            return (
              <div
                key={`${item.index}-${item.uri}`}
                onClick={async () => {
                  try {
                    const next = await api.jumpQueue(activeGroup.coordinator_uid, item.index);
                    onStateUpdate(next);
                  } catch (err) {
                    onToast((err as Error).message, true);
                  }
                }}
                className={`flex items-center gap-3 rounded-xl border p-2.5 cursor-pointer transition ${
                  isCurrent
                    ? "border-emerald-500/50 bg-emerald-500/10"
                    : "border-zinc-800/70 bg-surface-900 active:bg-surface-800"
                }`}
              >
                <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-surface-800 flex items-center justify-center">
                  {item.album_art ? (
                    <img src={item.album_art} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <Music className="h-4 w-4 text-zinc-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p
                    className={`truncate text-sm font-medium ${
                      isCurrent ? "text-emerald-300" : "text-zinc-100"
                    }`}
                  >
                    {item.title}
                  </p>
                  <p className="truncate text-xs text-zinc-400">
                    {item.artist || item.album || `Track ${item.index + 1}`}
                  </p>
                </div>
                <button
                  onClick={async (e) => {
                    e.stopPropagation();
                    try {
                      const next = await api.removeQueueItem(
                        activeGroup.coordinator_uid,
                        item.index
                      );
                      onStateUpdate(next);
                      await loadQueue();
                    } catch (err) {
                      onToast((err as Error).message, true);
                    }
                  }}
                  className="p-2 text-zinc-500 hover:text-red-400"
                  title="Remove from queue"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
