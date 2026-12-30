import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ListMusic,
  Music,
  Pause,
  Play,
  Radio,
  Search,
  Settings,
  Speaker,
} from "lucide-react";
import { api, createWebSocketUrl } from "./api";
import { FavoritesView } from "./components/FavoritesView";
import { GenBadge } from "./components/GenBadge";
import { NowPlayingSheet } from "./components/NowPlayingSheet";
import { QueueView } from "./components/QueueView";
import { RoomsView } from "./components/RoomsView";
import { SettingsView } from "./components/SettingsView";
import { SpotifyView } from "./components/SpotifyView";
import type { ActiveTab, RoomGroup, SpotifyProfile, SystemState } from "./types";

const PROFILE_STORAGE_KEY = "sonos_unified_spotify_profile_id";
const ROOM_STORAGE_KEY = "sonos_unified_active_group_uid";

const EMPTY_STATE: SystemState = {
  groups: [],
  speakers: [],
  households: {},
  discovering: true,
  last_updated: 0,
  error: null,
};

export default function App() {
  const [state, setState] = useState<SystemState>(EMPTY_STATE);
  const [connected, setConnected] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>("rooms");
  const [activeGroupUid, setActiveGroupUid] = useState<string | null>(() =>
    window.localStorage.getItem(ROOM_STORAGE_KEY)
  );
  const [showNowPlaying, setShowNowPlaying] = useState(false);
  const [showRoomPicker, setShowRoomPicker] = useState(false);

  // Multi-profile Spotify state (remembers active family member per phone)
  const [spotifyConfigured, setSpotifyConfigured] = useState(false);
  const [spotifyProfiles, setSpotifyProfiles] = useState<SpotifyProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    () => window.localStorage.getItem(PROFILE_STORAGE_KEY) || ""
  );

  // Toast feedback
  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const loadSpotifyProfiles = useCallback(async () => {
    try {
      const res = await api.getSpotifyProfiles();
      setSpotifyConfigured(res.configured);
      setSpotifyProfiles(res.profiles);
      setSelectedProfileId((prev) => {
        if (prev && res.profiles.some((p) => p.id === prev)) return prev;
        const first = res.profiles[0]?.id || "";
        if (first) window.localStorage.setItem(PROFILE_STORAGE_KEY, first);
        return first;
      });
    } catch {
      // ignore initial load error
    }
  }, []);

  useEffect(() => {
    api
      .getState()
      .then((st) => setState(st))
      .catch(() => {});
    loadSpotifyProfiles();
  }, [loadSpotifyProfiles]);

  // Live WebSocket with automatic reconnect
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      try {
        ws = new WebSocket(createWebSocketUrl());
      } catch {
        reconnectTimer = window.setTimeout(connect, 3000);
        return;
      }

      ws.onopen = () => {
        setConnected(true);
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 25000);
      };

      ws.onmessage = (evt) => {
        if (evt.data === "pong") return;
        try {
          const parsed = JSON.parse(evt.data);
          if (parsed?.type === "state" && parsed.payload) {
            setState(parsed.payload as SystemState);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (pingTimer) window.clearInterval(pingTimer);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();
    return () => {
      closed = true;
      if (pingTimer) window.clearInterval(pingTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  // Resolve active group gracefully when topology changes
  const activeGroup: RoomGroup | null = useMemo(() => {
    if (state.groups.length === 0) return null;
    if (activeGroupUid) {
      const exact = state.groups.find((g) => g.coordinator_uid === activeGroupUid);
      if (exact) return exact;
      const byMember = state.groups.find((g) => g.member_uids.includes(activeGroupUid));
      if (byMember) return byMember;
    }
    const playing = state.groups.find((g) => g.playback_state === "PLAYING");
    return playing || state.groups[0];
  }, [state.groups, activeGroupUid]);

  const handleSelectGroup = (uid: string) => {
    setActiveGroupUid(uid);
    window.localStorage.setItem(ROOM_STORAGE_KEY, uid);
  };

  const handleSelectProfile = (profileId: string) => {
    setSelectedProfileId(profileId);
    window.localStorage.setItem(PROFILE_STORAGE_KEY, profileId);
  };

  const anyPlaying = state.groups.some((g) => g.playback_state === "PLAYING");

  const handlePauseAll = async () => {
    try {
      const next = await api.pauseAll();
      setState(next);
      showToast("Paused all playing speakers");
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  return (
    <div className="mx-auto flex h-full max-w-lg flex-col bg-surface-950 text-zinc-100">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-4 left-1/2 z-[60] -translate-x-1/2 w-[90%] max-w-sm">
          <div
            className={`rounded-2xl border px-4 py-2.5 text-center text-xs font-medium shadow-xl backdrop-blur-md ${
              toast.isError
                ? "border-red-500/40 bg-red-950/90 text-red-200"
                : "border-emerald-500/30 bg-surface-850/95 text-zinc-100"
            }`}
          >
            {toast.msg}
          </div>
        </div>
      )}

      {/* Top App Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-zinc-900 bg-surface-950/90 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center gap-2 min-w-0">
          <span
            title={connected ? "Connected live" : "Reconnecting..."}
            className={`h-2 w-2 shrink-0 rounded-full ${
              connected ? "bg-emerald-400" : "bg-amber-500 animate-pulse"
            }`}
          />
          {activeGroup ? (
            <button
              onClick={() => setShowRoomPicker((v) => !v)}
              className="flex items-center gap-1.5 rounded-full bg-surface-900 border border-zinc-800 px-3 py-1.5 text-xs font-semibold text-zinc-100 max-w-[230px]"
            >
              <span className="truncate">{activeGroup.name}</span>
              <GenBadge generation={activeGroup.generation} compact />
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            </button>
          ) : (
            <span className="text-sm font-bold tracking-tight text-zinc-100">
              Sonos S1 + S2
            </span>
          )}
        </div>

        {anyPlaying && (
          <button
            onClick={handlePauseAll}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-surface-850 border border-zinc-700/80 px-3 py-1.5 text-xs font-medium text-zinc-200 active:scale-95"
          >
            <Pause className="h-3 w-3 fill-current" />
            Pause All
          </button>
        )}
      </header>

      {/* Quick Target Room Picker Popover */}
      {showRoomPicker && state.groups.length > 0 && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]"
          onClick={() => setShowRoomPicker(false)}
        >
          <div
            className="mx-auto mt-14 w-[92%] max-w-md rounded-2xl border border-zinc-800 bg-surface-900 p-2 shadow-2xl space-y-1"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              Target Room for Playback
            </p>
            {state.groups.map((g) => {
              const selected = g.coordinator_uid === activeGroup?.coordinator_uid;
              return (
                <button
                  key={g.coordinator_uid}
                  onClick={() => {
                    handleSelectGroup(g.coordinator_uid);
                    setShowRoomPicker(false);
                  }}
                  className={`w-full flex items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm ${
                    selected
                      ? "bg-emerald-500/15 text-emerald-300 font-semibold"
                      : "text-zinc-200 hover:bg-surface-850"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="truncate">{g.name}</span>
                    <GenBadge generation={g.generation} compact />
                  </div>
                  <span className="text-xs text-zinc-500 shrink-0">
                    {g.playback_state === "PLAYING" ? "Playing" : `${g.volume}%`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Scrollable Main Content */}
      <main className="flex-1 overflow-y-auto px-4 pt-3">
        {activeTab === "rooms" && (
          <RoomsView
            state={state}
            activeGroupUid={activeGroup?.coordinator_uid || null}
            onSelectGroup={handleSelectGroup}
            onStateUpdate={setState}
            onToast={showToast}
          />
        )}
        {activeTab === "spotify" && (
          <SpotifyView
            activeGroup={activeGroup}
            profiles={spotifyProfiles}
            spotifyConfigured={spotifyConfigured}
            selectedProfileId={selectedProfileId}
            onSelectProfile={handleSelectProfile}
            onGoToSettings={() => setActiveTab("settings")}
            onStateUpdate={setState}
            onToast={showToast}
          />
        )}
        {activeTab === "favorites" && (
          <FavoritesView
            activeGroup={activeGroup}
            onStateUpdate={setState}
            onToast={showToast}
          />
        )}
        {activeTab === "queue" && (
          <QueueView
            activeGroup={activeGroup}
            onStateUpdate={setState}
            onToast={showToast}
          />
        )}
        {activeTab === "settings" && (
          <SettingsView
            state={state}
            onStateUpdate={setState}
            onProfilesChanged={loadSpotifyProfiles}
            onToast={showToast}
          />
        )}
      </main>

      {/* Persistent Mini-Player */}
      {activeGroup && (
        <div
          onClick={() => setShowNowPlaying(true)}
          className="mx-3 mb-2 flex items-center gap-3 rounded-2xl border border-zinc-800 bg-surface-850/95 px-3 py-2.5 shadow-lg backdrop-blur-md cursor-pointer active:scale-[0.99] transition"
        >
          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-xl bg-surface-800 flex items-center justify-center">
            {activeGroup.track.album_art ? (
              <img
                src={activeGroup.track.album_art}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <Music className="h-4 w-4 text-zinc-500" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-zinc-100">
              {activeGroup.track.title || activeGroup.name}
            </p>
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              <span className="truncate">
                {activeGroup.track.artist || activeGroup.name}
              </span>
              <GenBadge generation={activeGroup.generation} compact />
            </div>
          </div>
          <button
            onClick={async (e) => {
              e.stopPropagation();
              try {
                const next =
                  activeGroup.playback_state === "PLAYING"
                    ? await api.pause(activeGroup.coordinator_uid)
                    : await api.play(activeGroup.coordinator_uid);
                setState(next);
              } catch (err) {
                showToast((err as Error).message, true);
              }
            }}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-surface-950 active:scale-90"
          >
            {activeGroup.playback_state === "PLAYING" ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <Play className="h-4 w-4 fill-current ml-0.5" />
            )}
          </button>
        </div>
      )}

      {/* Bottom 5-Tab Navigation Bar */}
      <nav className="safe-bottom border-t border-zinc-900 bg-surface-950/95 backdrop-blur-md">
        <div className="grid grid-cols-5 px-1 py-1.5">
          {(
            [
              ["rooms", "Rooms", Speaker],
              ["spotify", "Spotify", Search],
              ["favorites", "Favorites", Radio],
              ["queue", "Queue", ListMusic],
              ["settings", "Settings", Settings],
            ] as const
          ).map(([tab, label, Icon]) => {
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`flex flex-col items-center gap-1 rounded-xl py-1.5 text-[10px] font-medium transition ${
                  active ? "text-zinc-50" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                <Icon
                  className={`h-5 w-5 ${
                    active && tab === "spotify"
                      ? "text-spotify"
                      : active
                      ? "text-zinc-100"
                      : ""
                  }`}
                />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Full-Screen Now Playing Drawer */}
      {showNowPlaying && activeGroup && (
        <NowPlayingSheet
          group={activeGroup}
          allGroups={state.groups}
          onClose={() => setShowNowPlaying(false)}
          onStateUpdate={setState}
          onToast={showToast}
        />
      )}
    </div>
  );
}
