import React, { useRef, useState } from "react";
import {
  Check,
  CopyPlus,
  Music,
  Pause,
  Play,
  RefreshCw,
  Speaker,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { api } from "../api";
import type { RoomGroup, SpeakerInfo, SystemState } from "../types";
import { GenBadge } from "./GenBadge";

interface RoomsViewProps {
  state: SystemState;
  activeGroupUid: string | null;
  onSelectGroup: (uid: string) => void;
  onStateUpdate: (st: SystemState) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export const RoomsView: React.FC<RoomsViewProps> = ({
  state,
  activeGroupUid,
  onSelectGroup,
  onStateUpdate,
  onToast,
}) => {
  const [groupModalUid, setGroupModalUid] = useState<string | null>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [localVols, setLocalVols] = useState<Record<string, number>>({});
  const volTimers = useRef<Record<string, number>>({});

  const modalGroup: RoomGroup | undefined = state.groups.find(
    (g) => g.coordinator_uid === groupModalUid
  );

  const handleGroupVolumeChange = (uid: string, value: number) => {
    setLocalVols((prev) => ({ ...prev, [uid]: value }));
    if (volTimers.current[uid]) {
      window.clearTimeout(volTimers.current[uid]);
    }
    volTimers.current[uid] = window.setTimeout(async () => {
      try {
        const next = await api.setGroupVolume(uid, value);
        onStateUpdate(next);
      } catch (e) {
        onToast((e as Error).message, true);
      } finally {
        setLocalVols((prev) => {
          const copy = { ...prev };
          delete copy[uid];
          return copy;
        });
      }
    }, 120);
  };

  const handleSpeakerVolumeChange = (uid: string, value: number) => {
    setLocalVols((prev) => ({ ...prev, [uid]: value }));
    if (volTimers.current[uid]) {
      window.clearTimeout(volTimers.current[uid]);
    }
    volTimers.current[uid] = window.setTimeout(async () => {
      try {
        const next = await api.setSpeakerVolume(uid, value);
        onStateUpdate(next);
      } catch (e) {
        onToast((e as Error).message, true);
      } finally {
        setLocalVols((prev) => {
          const copy = { ...prev };
          delete copy[uid];
          return copy;
        });
      }
    }, 120);
  };

  const togglePlayPause = async (group: RoomGroup, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const next =
        group.playback_state === "PLAYING"
          ? await api.pause(group.coordinator_uid)
          : await api.play(group.coordinator_uid);
      onStateUpdate(next);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const handleToggleMember = async (speaker: SpeakerInfo, targetGroup: RoomGroup) => {
    setBusyUid(speaker.uid);
    try {
      const isInGroup = targetGroup.member_uids.includes(speaker.uid);
      const next = await api.setGroupMembership(
        speaker.uid,
        isInGroup ? null : targetGroup.coordinator_uid
      );
      onStateUpdate(next);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusyUid(null);
    }
  };

  const handlePlaySameHere = async (sourceUid: string, targetUid: string, targetName: string) => {
    setBusyUid(targetUid);
    try {
      const next = await api.playSame(sourceUid, targetUid);
      onStateUpdate(next);
      onToast(`Started same music on ${targetName}`);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusyUid(null);
    }
  };

  const handleRescan = async () => {
    try {
      onToast("Scanning home network for S1 & S2 speakers...");
      const next = await api.discover();
      onStateUpdate(next);
      onToast(`Found ${next.speakers.length} Sonos speaker(s)`);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const s1Count = state.speakers.filter((s) => s.generation === "S1").length;
  const s2Count = state.speakers.filter((s) => s.generation === "S2").length;

  return (
    <div className="space-y-3 pb-6">
      {/* Summary Strip */}
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <span>{state.speakers.length} speakers</span>
          {s1Count > 0 && (
            <span className="inline-flex items-center gap-1">
              <GenBadge generation="S1" compact />
              <span>{s1Count}</span>
            </span>
          )}
          {s2Count > 0 && (
            <span className="inline-flex items-center gap-1">
              <GenBadge generation="S2" compact />
              <span>{s2Count}</span>
            </span>
          )}
        </div>
        <button
          onClick={handleRescan}
          disabled={state.discovering}
          className="inline-flex items-center gap-1.5 rounded-full bg-surface-850 px-3 py-1.5 text-xs font-medium text-zinc-300 border border-zinc-800 active:scale-95 transition disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${state.discovering ? "animate-spin" : ""}`} />
          {state.discovering ? "Scanning..." : "Rescan"}
        </button>
      </div>

      {/* Empty State */}
      {state.groups.length === 0 && (
        <div className="rounded-2xl border border-zinc-800 bg-surface-900 p-6 text-center space-y-3">
          <Speaker className="h-10 w-10 text-zinc-500 mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-zinc-200">
              {state.discovering
                ? "Discovering Sonos S1 & S2 speakers..."
                : "No Sonos speakers discovered yet"}
            </p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Ensure the container runs with <code className="text-zinc-300">network_mode: host</code> on
              the same LAN as your Sonos speakers, or add one S1 and one S2 speaker IP in Settings.
            </p>
          </div>
        </div>
      )}

      {/* Unified Room Cards */}
      {state.groups.map((group) => {
        const isSelected = group.coordinator_uid === activeGroupUid;
        const isPlaying = group.playback_state === "PLAYING";
        const displayVol = localVols[group.coordinator_uid] ?? group.volume;

        return (
          <div
            key={group.coordinator_uid}
            onClick={() => onSelectGroup(group.coordinator_uid)}
            className={`rounded-2xl border p-3.5 transition cursor-pointer ${
              isSelected
                ? "border-emerald-500/60 bg-surface-850 shadow-lg shadow-emerald-950/20"
                : "border-zinc-800/80 bg-surface-900 hover:border-zinc-700"
            }`}
          >
            {/* Top row: Art + Room Name + Badge + Actions */}
            <div className="flex items-center gap-3">
              <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-surface-800 flex items-center justify-center border border-zinc-800">
                {group.track.album_art ? (
                  <img
                    src={group.track.album_art}
                    alt=""
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                ) : (
                  <Music className="h-5 w-5 text-zinc-500" />
                )}
                {isPlaying && (
                  <span className="absolute bottom-1 right-1 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-surface-900" />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <h3 className="truncate text-sm font-semibold text-zinc-100">{group.name}</h3>
                  <GenBadge generation={group.generation} compact />
                </div>
                <p className="truncate text-xs text-zinc-400 mt-0.5">
                  {group.track.title
                    ? `${group.track.title}${group.track.artist ? ` · ${group.track.artist}` : ""}`
                    : "Not playing"}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setGroupModalUid(group.coordinator_uid);
                  }}
                  title="Group speakers"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-800 text-zinc-300 border border-zinc-700/70 active:scale-95"
                >
                  <Users className="h-4 w-4" />
                </button>
                <button
                  onClick={(e) => togglePlayPause(group, e)}
                  aria-label={isPlaying ? "Pause" : "Play"}
                  className={`flex h-9 w-9 items-center justify-center rounded-full active:scale-95 transition ${
                    isPlaying
                      ? "bg-zinc-100 text-surface-950"
                      : "bg-surface-800 text-zinc-100 border border-zinc-700"
                  }`}
                >
                  {isPlaying ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 fill-current ml-0.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Volume slider */}
            <div
              className="mt-3 flex items-center gap-2.5"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                onClick={async () => {
                  try {
                    const next = await api.setSpeakerMute(group.coordinator_uid, !group.muted);
                    onStateUpdate(next);
                  } catch (err) {
                    onToast((err as Error).message, true);
                  }
                }}
                className="text-zinc-400 hover:text-zinc-200 p-1"
              >
                {group.muted || displayVol === 0 ? (
                  <VolumeX className="h-4 w-4 text-zinc-500" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={displayVol}
                onChange={(e) => handleGroupVolumeChange(group.coordinator_uid, Number(e.target.value))}
                className="sonos-slider flex-1"
              />
              <span className="w-7 text-right text-xs tabular-nums text-zinc-400">
                {displayVol}
              </span>
            </div>

            {/* Individual speaker sliders when grouped */}
            {group.members.length > 1 && isSelected && (
              <div
                className="mt-3 space-y-2 border-t border-zinc-800/80 pt-2.5"
                onClick={(e) => e.stopPropagation()}
              >
                {group.members.map((m) => {
                  const spVol = localVols[m.uid] ?? m.volume;
                  return (
                    <div key={m.uid} className="flex items-center gap-2 text-xs">
                      <span className="w-24 truncate text-zinc-400">{m.name}</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={spVol}
                        onChange={(e) => handleSpeakerVolumeChange(m.uid, Number(e.target.value))}
                        className="sonos-slider flex-1"
                      />
                      <span className="w-6 text-right tabular-nums text-zinc-500">{spVol}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      {/* Grouping & Cross-Generation Modal */}
      {modalGroup && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm"
          onClick={() => setGroupModalUid(null)}
        >
          <div
            className="w-full max-w-lg rounded-t-3xl border-t border-zinc-800 bg-surface-900 p-5 pb-8 max-h-[82vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-zinc-100">
                    Group · {modalGroup.name}
                  </h2>
                  <GenBadge generation={modalGroup.generation} />
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Native synced grouping works within {modalGroup.generation} speakers
                </p>
              </div>
              <button
                onClick={() => setGroupModalUid(null)}
                className="rounded-full bg-surface-800 p-2 text-zinc-400"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Same-household native grouping */}
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 px-1">
                Same System ({modalGroup.generation}) — Native Sync
              </p>
              {state.speakers
                .filter((s) => s.household_id === modalGroup.household_id)
                .map((sp) => {
                  const isIn = modalGroup.member_uids.includes(sp.uid);
                  const isCoord = sp.uid === modalGroup.coordinator_uid;
                  return (
                    <button
                      key={sp.uid}
                      disabled={busyUid === sp.uid || (isCoord && modalGroup.member_uids.length === 1)}
                      onClick={() => handleToggleMember(sp, modalGroup)}
                      className={`w-full flex items-center justify-between rounded-xl border px-3.5 py-3 text-left transition ${
                        isIn
                          ? "border-emerald-500/50 bg-emerald-500/10"
                          : "border-zinc-800 bg-surface-850"
                      }`}
                    >
                      <div>
                        <p className="text-sm font-medium text-zinc-100">
                          {sp.name} {isCoord ? "(Host)" : ""}
                        </p>
                        <p className="text-xs text-zinc-400">{sp.model_name || sp.ip}</p>
                      </div>
                      <div
                        className={`flex h-6 w-6 items-center justify-center rounded-full border ${
                          isIn
                            ? "border-emerald-400 bg-emerald-500 text-surface-950"
                            : "border-zinc-600"
                        }`}
                      >
                        {isIn && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                      </div>
                    </button>
                  );
                })}
            </div>

            {/* Other-generation speakers: Play Same Here */}
            {state.groups.some((g) => g.household_id !== modalGroup.household_id) && (
              <div className="mt-5 space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 px-1">
                  Other Sonos Generation — Play Same Track/Stream
                </p>
                <p className="text-xs text-zinc-400 px-1 pb-1">
                  Sonos S1 and S2 cannot natively sync-group, but you can instantly start the same
                  music on your other speakers:
                </p>
                {state.groups
                  .filter((g) => g.household_id !== modalGroup.household_id)
                  .map((other) => (
                    <div
                      key={other.coordinator_uid}
                      className="flex items-center justify-between rounded-xl border border-zinc-800 bg-surface-850 px-3.5 py-2.5"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-zinc-200">
                            {other.name}
                          </span>
                          <GenBadge generation={other.generation} compact />
                        </div>
                        <p className="text-xs text-zinc-500 truncate">
                          {other.track.title || "Idle"}
                        </p>
                      </div>
                      <button
                        disabled={busyUid === other.coordinator_uid || !modalGroup.track.uri}
                        onClick={() =>
                          handlePlaySameHere(
                            modalGroup.coordinator_uid,
                            other.coordinator_uid,
                            other.name
                          )
                        }
                        className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-surface-950 active:scale-95 disabled:opacity-40"
                      >
                        <CopyPlus className="h-3.5 w-3.5" />
                        Play Same
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
