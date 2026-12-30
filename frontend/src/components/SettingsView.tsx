import React, { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  Trash2,
  Wifi,
} from "lucide-react";
import { api } from "../api";
import type { AppSettings, SystemState } from "../types";
import { GenBadge } from "./GenBadge";

interface SettingsViewProps {
  state: SystemState;
  onStateUpdate: (st: SystemState) => void;
  onProfilesChanged: () => void;
  onToast: (msg: string, isError?: boolean) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  state,
  onStateUpdate,
  onProfilesChanged,
  onToast,
}) => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState("http://127.0.0.1:8888/callback");
  const [seedIpsText, setSeedIpsText] = useState("");
  const [savingCreds, setSavingCreds] = useState(false);
  const [savingSeeds, setSavingSeeds] = useState(false);

  // Add family Spotify profile wizard
  const [newProfileLabel, setNewProfileLabel] = useState("");
  const [oauthState, setOauthState] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [pastedCallback, setPastedCallback] = useState("");
  const [exchanging, setExchanging] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);

  const loadSettings = async () => {
    try {
      const s = await api.getSettings();
      setSettings(s);
      setClientId(s.spotify_client_id || "");
      setRedirectUri(s.spotify_redirect_uri || "http://127.0.0.1:8888/callback");
      setSeedIpsText((s.seed_ips || []).join(", "));
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSaveSpotifyApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCreds(true);
    try {
      const updated = await api.updateSettings({
        spotify_client_id: clientId,
        spotify_client_secret: clientSecret || undefined,
        spotify_redirect_uri: redirectUri,
      });
      setSettings(updated);
      setClientSecret("");
      onProfilesChanged();
      onToast("Spotify app credentials saved");
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setSavingCreds(false);
    }
  };

  const handleStartOAuth = async () => {
    try {
      const res = await api.getSpotifyAuthUrl(newProfileLabel || undefined);
      setAuthUrl(res.auth_url);
      setOauthState(res.state);
      window.open(res.auth_url, "_blank", "noopener,noreferrer");
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const handleCompleteOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pastedCallback.trim()) return;
    setExchanging(true);
    try {
      const res = await api.exchangeSpotifyCode({
        callback_url_or_code: pastedCallback.trim(),
        label: newProfileLabel.trim() || undefined,
        state: oauthState || undefined,
      });
      onToast(`Connected Spotify profile: ${res.profile.label}`);
      setNewProfileLabel("");
      setPastedCallback("");
      setAuthUrl(null);
      setOauthState(null);
      await loadSettings();
      onProfilesChanged();
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setExchanging(false);
    }
  };

  const handleDeleteProfile = async (id: string, label: string) => {
    try {
      await api.deleteSpotifyProfile(id);
      onToast(`Removed ${label}`);
      await loadSettings();
      onProfilesChanged();
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const handleSaveSeeds = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSeeds(true);
    try {
      const parsed = seedIpsText
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await api.updateSettings({ seed_ips: parsed });
      setSettings(updated);
      const st = await api.discover();
      onStateUpdate(st);
      onToast(`Saved seed IPs and found ${st.speakers.length} speaker(s)`);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setSavingSeeds(false);
    }
  };

  const copyRedirectUri = () => {
    navigator.clipboard?.writeText(redirectUri).catch(() => {});
    setCopiedUri(true);
    window.setTimeout(() => setCopiedUri(false), 1500);
  };

  return (
    <div className="space-y-5 pb-8">
      {/* 1. Spotify Developer App Config */}
      <section className="rounded-2xl border border-zinc-800 bg-surface-900 p-4 space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">1. Spotify Developer App</h2>
          <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
            Create a free app at{" "}
            <span className="text-zinc-200">developer.spotify.com/dashboard</span>, add the Redirect
            URI below, and add each family member&apos;s Spotify email under{" "}
            <strong className="text-zinc-200">User Management</strong>.
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl bg-surface-950 border border-zinc-800 px-3 py-2">
          <code className="text-[11px] text-emerald-300 truncate">{redirectUri}</code>
          <button
            type="button"
            onClick={copyRedirectUri}
            className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-surface-800 px-2.5 py-1 text-[11px] text-zinc-200"
          >
            {copiedUri ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copiedUri ? "Copied" : "Copy"}
          </button>
        </div>

        <form onSubmit={handleSaveSpotifyApp} className="space-y-2.5">
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Client ID</label>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Paste Spotify Client ID"
              className="w-full rounded-xl border border-zinc-800 bg-surface-950 px-3 py-2 text-sm text-zinc-100 focus:border-spotify focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">
              Client Secret {settings?.spotify_has_secret ? "(saved — leave blank to keep)" : ""}
            </label>
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={settings?.spotify_has_secret ? "••••••••••••••••" : "Paste Spotify Client Secret"}
              className="w-full rounded-xl border border-zinc-800 bg-surface-950 px-3 py-2 text-sm text-zinc-100 focus:border-spotify focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Redirect URI</label>
            <input
              type="text"
              value={redirectUri}
              onChange={(e) => setRedirectUri(e.target.value)}
              className="w-full rounded-xl border border-zinc-800 bg-surface-950 px-3 py-2 text-xs text-zinc-300 focus:border-spotify focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={savingCreds}
            className="w-full rounded-xl bg-zinc-100 py-2.5 text-sm font-semibold text-surface-950 active:scale-[0.99] disabled:opacity-50"
          >
            {savingCreds ? "Saving..." : "Save Spotify App Credentials"}
          </button>
        </form>
      </section>

      {/* 2. Family Spotify Profiles */}
      <section className="rounded-2xl border border-zinc-800 bg-surface-900 p-4 space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">2. Family Spotify Profiles</h2>
          <p className="text-xs text-zinc-400 mt-1">
            Each family member can connect their own Spotify account. Each phone remembers which
            profile it selected.
          </p>
        </div>

        {/* Existing Profiles */}
        {settings && settings.spotify_profiles.length > 0 && (
          <div className="space-y-2">
            {settings.spotify_profiles.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between rounded-xl border border-zinc-800 bg-surface-950 px-3 py-2.5"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {p.avatar_url ? (
                    <img src={p.avatar_url} alt="" className="h-8 w-8 rounded-full object-cover" />
                  ) : (
                    <div className="flex h-8 w-8 items-center justify-center rounded-full bg-spotify/20 text-xs font-bold text-spotify">
                      {p.label.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-zinc-100">{p.label}</p>
                    <p className="truncate text-[11px] text-zinc-500">
                      {p.display_name} ({p.spotify_user_id})
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => handleDeleteProfile(p.id, p.label)}
                  className="p-2 text-zinc-500 hover:text-red-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Guided Loopback OAuth Connect Flow */}
        <div className="rounded-xl border border-zinc-800/90 bg-surface-950 p-3.5 space-y-3">
          <p className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
            <Plus className="h-3.5 w-3.5 text-spotify" />
            Add / Reconnect a Family Member
          </p>
          <input
            type="text"
            value={newProfileLabel}
            onChange={(e) => setNewProfileLabel(e.target.value)}
            placeholder="Nickname (optional, e.g. Simon)"
            className="w-full rounded-xl border border-zinc-800 bg-surface-900 px-3 py-2 text-sm text-zinc-100 focus:border-spotify focus:outline-none"
          />
          <button
            type="button"
            onClick={handleStartOAuth}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-spotify py-2.5 text-sm font-semibold text-surface-950 active:scale-[0.99]"
          >
            <ExternalLink className="h-4 w-4" />
            Step 1: Open Spotify Login
          </button>

          {authUrl && (
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              After approving in Spotify, your browser will jump to{" "}
              <code className="text-zinc-300">{redirectUri}?code=...</code> (it&apos;s normal for
              that page to say &ldquo;site can&apos;t be reached&rdquo;). Copy the full URL from
              the address bar and paste it below:
            </p>
          )}

          <form onSubmit={handleCompleteOAuth} className="space-y-2">
            <input
              type="text"
              value={pastedCallback}
              onChange={(e) => setPastedCallback(e.target.value)}
              placeholder="Step 2: Paste redirected URL (http://127.0.0.1:8888/callback?code=...)"
              className="w-full rounded-xl border border-zinc-800 bg-surface-900 px-3 py-2 text-xs text-zinc-100 focus:border-spotify focus:outline-none"
            />
            <button
              type="submit"
              disabled={exchanging || !pastedCallback.trim()}
              className="w-full rounded-xl bg-surface-800 border border-zinc-700 py-2 text-xs font-semibold text-zinc-100 disabled:opacity-40"
            >
              {exchanging ? "Connecting..." : "Step 2: Complete Profile Connection"}
            </button>
          </form>
        </div>
      </section>

      {/* 3. Sonos Network & Diagnostics */}
      <section className="rounded-2xl border border-zinc-800 bg-surface-900 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">3. Sonos Network &amp; S1/S2</h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Auto-discovery works automatically with Docker <code className="text-zinc-300">host</code>{" "}
              networking. Optional seed IPs help if a generation is slow to respond.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveSeeds} className="space-y-2">
          <label className="block text-[11px] text-zinc-400">
            Optional Seed Speaker IPs (comma-separated, e.g. one S1 IP and one S2 IP)
          </label>
          <input
            type="text"
            value={seedIpsText}
            onChange={(e) => setSeedIpsText(e.target.value)}
            placeholder="192.168.1.40, 192.168.1.55"
            className="w-full rounded-xl border border-zinc-800 bg-surface-950 px-3 py-2 text-sm text-zinc-100 focus:border-zinc-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={savingSeeds}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-surface-800 border border-zinc-700 py-2.5 text-xs font-semibold text-zinc-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${savingSeeds ? "animate-spin" : ""}`} />
            Save Seed IPs &amp; Rescan Speakers
          </button>
        </form>

        {/* Discovered Speaker Inventory */}
        <div className="pt-2 space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
            <Wifi className="h-3.5 w-3.5" />
            Discovered Speakers ({state.speakers.length})
          </p>
          {state.speakers.length === 0 ? (
            <p className="text-xs text-zinc-500">No speakers currently detected.</p>
          ) : (
            <div className="space-y-1.5">
              {state.speakers.map((sp) => (
                <div
                  key={sp.uid}
                  className="flex items-center justify-between rounded-xl border border-zinc-800/70 bg-surface-950 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-zinc-200 truncate">{sp.name}</span>
                      <GenBadge generation={sp.generation} compact />
                    </div>
                    <p className="text-[11px] text-zinc-500 truncate">
                      {sp.model_name} · {sp.ip} · fw {sp.software_version}
                    </p>
                  </div>
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      sp.online ? "bg-emerald-400" : "bg-red-500"
                    }`}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
