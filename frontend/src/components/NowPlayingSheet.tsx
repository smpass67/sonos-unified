import React, { useEffect, useState } from "react";
import {
  ChevronDown,
  CopyPlus,
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api, formatTime } from "../api";
import type { RoomGroup, SystemState } from "../types";
import { GenBadge } from "./GenBadge";

interface NowPlayingSheetProps {
  group: RoomGroup;
  allGroups: RoomGroup[];
  onClose: () => void;
  onStateUpdate: (st: SystemState) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export const NowPlayingSheet: React.FC<NowPlayingSheetProps> = ({
  group,
  allGroups,
  onClose,
  onStateUpdate,
  onToast,
}) => {
  const [seekPos, setSeekPos] = useState(group.track.position_sec);
  const [isDraggingSeek, setIsDraggingSeek] = useState(false);
  const [vol, setVol] = useState(group.volume);

  useEffect(() => {
    if (!isDraggingSeek) {
      setSeekPos(group.track.position_sec);
    }
  }, [group.track.position_sec, isDraggingSeek]);

  useEffect(() => {
    setVol(group.volume);
  }, [group.volume]);

  // Smooth local 1-second progress tick while playing
  useEffect(() => {
    if (group.playback_state !== "PLAYING" || group.track.duration_sec <= 0 || isDraggingSeek) {
      return;
    }
    const id = window.setInterval(() => {
      setSeekPos((p) => (p < group.track.duration_sec ? p + 1 : p));
    }, 1000);
    return () => window.clearInterval(id);
  }, [group.playback_state, group.track.duration_sec, isDraggingSeek]);

  const isPlaying = group.playback_state === "PLAYING";
  const otherGenGroups = allGroups.filter((g) => g.household_id !== group.household_id);

  const runAction = async (fn: () => Promise<SystemState>) => {
    try {
      const next = await fn();
      onStateUpdate(next);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const cycleRepeat = () => {
    const nextRepeat: "NONE" | "ALL" | "ONE" =
      group.repeat === "NONE" ? "ALL" : group.repeat === "ALL" ? "ONE" : "NONE";
    runAction(() => api.setPlayMode(group.coordinator_uid, { repeat: nextRepeat }));
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface-950/95 backdrop-blur-xl px-5 pt-4 pb-8 overflow-y-auto">
      {/* Header */}
      <div className="flex items-center justify-between">
        <button
          onClick={onClose}
          className="rounded-full bg-surface-850 p-2 text-zinc-300 border border-zinc-800"
        >
          <ChevronDown className="h-5 w-5" />
        </button>
        <div className="text-center">
          <div className="flex items-center justify-center gap-1.5">
            <span className="text-sm font-semibold text-zinc-100">{group.name}</span>
            <GenBadge generation={group.generation} compact />
          </div>
          <p className="text-[11px] text-zinc-500">
            {group.members.length > 1 ? `${group.members.length} grouped speakers` : "Single room"}
          </p>
        </div>
        <div className="w-9" />
      </div>

      {/* Artwork */}
      <div className="my-6 flex justify-center">
        <div className="aspect-square w-full max-w-[300px] overflow-hidden rounded-3xl border border-zinc-800 bg-surface-900 shadow-2xl flex items-center justify-center">
          {group.track.album_art ? (
            <img
              src={group.track.album_art}
              alt={group.track.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <Music className="h-20 w-20 text-zinc-700" />
          )}
        </div>
      </div>

      {/* Track Info */}
      <div className="text-center space-y-1 px-2">
        <h2 className="truncate text-xl font-bold text-zinc-50">
          {group.track.title || "Nothing Playing"}
        </h2>
        <p className="truncate text-sm text-zinc-400">
          {group.track.artist || (group.track.is_stream ? "Live Audio Stream" : "Choose music from Spotify or Favorites")}
        </p>
        {group.track.album && (
          <p className="truncate text-xs text-zinc-500">{group.track.album}</p>
        )}
      </div>

      {/* Scrubber */}
      <div className="mt-6 space-y-1.5">
        {group.track.duration_sec > 0 ? (
          <>
            <input
              type="range"
              min={0}
              max={group.track.duration_sec}
              value={Math.min(seekPos, group.track.duration_sec)}
              onMouseDown={() => setIsDraggingSeek(true)}
              onTouchStart={() => setIsDraggingSeek(true)}
              onChange={(e) => setSeekPos(Number(e.target.value))}
              onMouseUp={() => {
                setIsDraggingSeek(false);
                runAction(() => api.seek(group.coordinator_uid, seekPos));
              }}
              onTouchEnd={() => {
                setIsDraggingSeek(false);
                runAction(() => api.seek(group.coordinator_uid, seekPos));
              }}
              className="sonos-slider w-full"
            />
            <div className="flex justify-between text-[11px] tabular-nums text-zinc-500">
              <span>{formatTime(seekPos)}</span>
              <span>{formatTime(group.track.duration_sec)}</span>
            </div>
          </>
        ) : (
          <div className="text-center text-xs text-emerald-400/90 font-medium py-1">
            {group.track.uri ? "LIVE STREAM" : "IDLE"}
          </div>
        )}
      </div>

      {/* Transport Buttons */}
      <div className="mt-5 flex items-center justify-between px-2">
        <button
          onClick={() =>
            runAction(() => api.setPlayMode(group.coordinator_uid, { shuffle: !group.shuffle }))
          }
          className={`p-2 rounded-full ${group.shuffle ? "text-emerald-400" : "text-zinc-500"}`}
        >
          <Shuffle className="h-5 w-5" />
        </button>

        <button
          onClick={() => runAction(() => api.previous(group.coordinator_uid))}
          className="p-3 text-zinc-200 active:scale-90 transition"
        >
          <SkipBack className="h-7 w-7 fill-current" />
        </button>

        <button
          onClick={() =>
            runAction(() =>
              isPlaying ? api.pause(group.coordinator_uid) : api.play(group.coordinator_uid)
            )
          }
          className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-100 text-surface-950 shadow-lg active:scale-95 transition"
        >
          {isPlaying ? (
            <Pause className="h-7 w-7 fill-current" />
          ) : (
            <Play className="h-7 w-7 fill-current ml-0.5" />
          )}
        </button>

        <button
          onClick={() => runAction(() => api.next(group.coordinator_uid))}
          className="p-3 text-zinc-200 active:scale-90 transition"
        >
          <SkipForward className="h-7 w-7 fill-current" />
        </button>

        <button
          onClick={cycleRepeat}
          className={`p-2 rounded-full ${
            group.repeat !== "NONE" ? "text-emerald-400" : "text-zinc-500"
          }`}
        >
          {group.repeat === "ONE" ? (
            <Repeat1 className="h-5 w-5" />
          ) : (
            <Repeat className="h-5 w-5" />
          )}
        </button>
      </div>

      {/* Group Volume */}
      <div className="mt-7 flex items-center gap-3 rounded-2xl bg-surface-900 border border-zinc-800/80 px-4 py-3">
        <button
          onClick={() =>
            runAction(() => api.setSpeakerMute(group.coordinator_uid, !group.muted))
          }
          className="text-zinc-400"
        >
          {group.muted || vol === 0 ? (
            <VolumeX className="h-5 w-5 text-zinc-500" />
          ) : (
            <Volume2 className="h-5 w-5" />
          )}
        </button>
        <input
          type="range"
          min={0}
          max={100}
          value={vol}
          onChange={(e) => setVol(Number(e.target.value))}
          onMouseUp={() => runAction(() => api.setGroupVolume(group.coordinator_uid, vol))}
          onTouchEnd={() => runAction(() => api.setGroupVolume(group.coordinator_uid, vol))}
          className="sonos-slider flex-1"
        />
        <span className="w-8 text-right text-xs font-medium tabular-nums text-zinc-300">
          {vol}%
        </span>
      </div>

      {/* Quick Cross-Gen Mirroring */}
      {otherGenGroups.length > 0 && group.track.uri && (
        <div className="mt-4 rounded-2xl bg-surface-900 border border-zinc-800/80 p-3.5 space-y-2">
          <p className="text-xs font-medium text-zinc-400">
            Play this same track on your other Sonos generation:
          </p>
          <div className="flex flex-wrap gap-2">
            {otherGenGroups.map((other) => (
              <button
                key={other.coordinator_uid}
                onClick={async () => {
                  try {
                    const next = await api.playSame(
                      group.coordinator_uid,
                      other.coordinator_uid
                    );
                    onStateUpdate(next);
                    onToast(`Playing on ${other.name}`);
                  } catch (err) {
                    onToast((err as Error).message, true);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-surface-800 border border-zinc-700 px-3 py-1.5 text-xs text-zinc-200 active:scale-95"
              >
                <CopyPlus className="h-3.5 w-3.5 text-emerald-400" />
                <span>{other.name}</span>
                <GenBadge generation={other.generation} compact />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
