from __future__ import annotations

import base64
import logging
import secrets
import time
from typing import Any, Optional
from urllib.parse import parse_qs, urlencode, urlparse

import httpx

from .config import ConfigStore, SpotifyProfileRecord
from .models import SpotifyItem, SpotifyProfilePublic

logger = logging.getLogger("sonos_unified.spotify")

SPOTIFY_AUTH_URL = "https://accounts.spotify.com/authorize"
SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token"
SPOTIFY_API_BASE = "https://api.spotify.com/v1"

SPOTIFY_SCOPES = " ".join(
    [
        "user-read-private",
        "playlist-read-private",
        "playlist-read-collaborative",
        "user-library-read",
        "user-read-recently-played",
    ]
)


def _best_image(images: Optional[list[dict[str, Any]]]) -> Optional[str]:
    if not images:
        return None
    # Prefer medium-sized image (~300px) when available, else first
    for img in images:
        w = img.get("width") or 0
        if 150 <= w <= 400 and img.get("url"):
            return img["url"]
    return images[0].get("url")


def extract_code_from_input(callback_url_or_code: str) -> str:
    raw = callback_url_or_code.strip()
    if not raw:
        raise ValueError("Please paste the callback URL or authorization code.")
    if "code=" in raw:
        parsed = urlparse(raw)
        qs = parse_qs(parsed.query)
        if "code" in qs and qs["code"]:
            return qs["code"][0].strip()
        # Fallback if user pasted only query string like "code=abc&state=xyz"
        qs_fallback = parse_qs(raw.lstrip("?"))
        if "code" in qs_fallback and qs_fallback["code"]:
            return qs_fallback["code"][0].strip()
    return raw


class SpotifyService:
    """Multi-profile Spotify Web API client with loopback & direct OAuth support."""

    def __init__(self, config_store: ConfigStore) -> None:
        self._config_store = config_store
        self._pending_states: dict[str, str] = {}  # state -> optional label

    def is_configured(self) -> bool:
        cfg = self._config_store.get()
        return bool(cfg.spotify_client_id and cfg.spotify_client_secret)

    def list_profiles(self) -> list[SpotifyProfilePublic]:
        cfg = self._config_store.get()
        return [
            SpotifyProfilePublic(
                id=p.id,
                label=p.label,
                spotify_user_id=p.spotify_user_id,
                display_name=p.display_name,
                avatar_url=p.avatar_url,
            )
            for p in cfg.spotify_profiles
        ]

    def build_auth_url(self, label: Optional[str] = None) -> dict[str, str]:
        cfg = self._config_store.get()
        if not cfg.spotify_client_id or not cfg.spotify_client_secret:
            raise ValueError(
                "Spotify Client ID and Client Secret must be saved in Settings first."
            )
        state = secrets.token_urlsafe(16)
        self._pending_states[state] = (label or "").strip()
        # Keep pending states map bounded
        if len(self._pending_states) > 25:
            oldest_key = next(iter(self._pending_states))
            self._pending_states.pop(oldest_key, None)

        params = {
            "response_type": "code",
            "client_id": cfg.spotify_client_id,
            "scope": SPOTIFY_SCOPES,
            "redirect_uri": cfg.spotify_redirect_uri,
            "state": state,
            "show_dialog": "true",  # Allows switching between family Spotify logins cleanly
        }
        return {
            "auth_url": f"{SPOTIFY_AUTH_URL}?{urlencode(params)}",
            "state": state,
            "redirect_uri": cfg.spotify_redirect_uri,
        }

    def _basic_auth_header(self, client_id: str, client_secret: str) -> str:
        raw = f"{client_id}:{client_secret}".encode("utf-8")
        return "Basic " + base64.b64encode(raw).decode("ascii")

    async def exchange_code(
        self,
        callback_url_or_code: str,
        label: Optional[str] = None,
        state: Optional[str] = None,
    ) -> SpotifyProfilePublic:
        cfg = self._config_store.get()
        if not cfg.spotify_client_id or not cfg.spotify_client_secret:
            raise ValueError("Spotify Client ID and Client Secret are not configured.")

        code = extract_code_from_input(callback_url_or_code)
        saved_label = self._pending_states.pop(state, "") if state else ""
        chosen_label = (label or "").strip() or saved_label

        async with httpx.AsyncClient(timeout=15.0) as client:
            token_resp = await client.post(
                SPOTIFY_TOKEN_URL,
                headers={
                    "Authorization": self._basic_auth_header(
                        cfg.spotify_client_id, cfg.spotify_client_secret
                    ),
                    "Content-Type": "application/x-www-form-urlencoded",
                },
                data={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": cfg.spotify_redirect_uri,
                },
            )
            if token_resp.status_code != 200:
                detail = token_resp.text[:300]
                raise ValueError(f"Spotify token exchange failed ({token_resp.status_code}): {detail}")

            token_data = token_resp.json()
            access_token = token_data["access_token"]
            refresh_token = token_data.get("refresh_token", "")
            expires_in = int(token_data.get("expires_in", 3600))
            expires_at = time.time() + expires_in - 60

            me_resp = await client.get(
                f"{SPOTIFY_API_BASE}/me",
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if me_resp.status_code != 200:
                raise ValueError(
                    f"Connected token, but failed to fetch Spotify profile ({me_resp.status_code}). "
                    "Make sure this user's email is added under User Management in your Spotify Developer Dashboard."
                )
            me = me_resp.json()

        spotify_user_id = me.get("id", "unknown")
        display_name = me.get("display_name") or spotify_user_id
        avatar_url = _best_image(me.get("images"))

        record = SpotifyProfileRecord(
            label=chosen_label or display_name,
            spotify_user_id=spotify_user_id,
            display_name=display_name,
            avatar_url=avatar_url,
            access_token=access_token,
            refresh_token=refresh_token,
            expires_at=expires_at,
        )
        saved = self._config_store.upsert_spotify_profile(record)
        return SpotifyProfilePublic(
            id=saved.id,
            label=saved.label,
            spotify_user_id=saved.spotify_user_id,
            display_name=saved.display_name,
            avatar_url=saved.avatar_url,
        )

    def remove_profile(self, profile_id: str) -> bool:
        return self._config_store.remove_spotify_profile(profile_id)

    async def _get_access_token(self, profile_id: Optional[str]) -> str:
        cfg = self._config_store.get()
        if not cfg.spotify_profiles:
            raise ValueError("No Spotify account connected yet. Connect one in Settings.")

        profile = next(
            (p for p in cfg.spotify_profiles if p.id == profile_id),
            cfg.spotify_profiles[0],
        )

        if profile.access_token and time.time() < profile.expires_at:
            return profile.access_token

        if not profile.refresh_token:
            raise ValueError(
                f"Spotify session expired for {profile.label}. Please reconnect in Settings."
            )

        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                SPOTIFY_TOKEN_URL,
                headers={
                    "Authorization": self._basic_auth_header(
                        cfg.spotify_client_id, cfg.spotify_client_secret
                    ),
                    "Content-Type": "application/x-www-form-urlencoded",
                },
                data={
                    "grant_type": "refresh_token",
                    "refresh_token": profile.refresh_token,
                },
            )
            if resp.status_code != 200:
                raise ValueError(
                    f"Failed refreshing Spotify token for {profile.label} ({resp.status_code}). Reconnect in Settings."
                )
            data = resp.json()
            new_access = data["access_token"]
            new_refresh = data.get("refresh_token")
            expires_at = time.time() + int(data.get("expires_in", 3600)) - 60
            self._config_store.update_spotify_tokens(
                profile.id, new_access, expires_at, new_refresh
            )
            return new_access

    async def _api_get(
        self, profile_id: Optional[str], path: str, params: Optional[dict[str, Any]] = None
    ) -> dict[str, Any]:
        token = await self._get_access_token(profile_id)
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(
                f"{SPOTIFY_API_BASE}{path}",
                headers={"Authorization": f"Bearer {token}"},
                params=params,
            )
            if resp.status_code == 401:
                # Force refresh once on 401
                cfg = self._config_store.get()
                prof = next(
                    (p for p in cfg.spotify_profiles if p.id == profile_id),
                    cfg.spotify_profiles[0],
                )
                self._config_store.update_spotify_tokens(prof.id, "", 0.0)
                token = await self._get_access_token(prof.id)
                resp = await client.get(
                    f"{SPOTIFY_API_BASE}{path}",
                    headers={"Authorization": f"Bearer {token}"},
                    params=params,
                )
            if resp.status_code != 200:
                raise ValueError(f"Spotify API error ({resp.status_code}): {resp.text[:250]}")
            return resp.json()

    @staticmethod
    def _map_track(tr: dict[str, Any]) -> SpotifyItem:
        artists = ", ".join(a.get("name", "") for a in tr.get("artists", []) if a.get("name"))
        album = tr.get("album") or {}
        return SpotifyItem(
            id=tr["id"],
            uri=tr["uri"],
            name=tr.get("name", "Unknown Track"),
            subtitle=artists or album.get("name", ""),
            image_url=_best_image(album.get("images")),
            item_type="track",
            duration_ms=tr.get("duration_ms"),
        )

    @staticmethod
    def _map_album(al: dict[str, Any]) -> SpotifyItem:
        artists = ", ".join(a.get("name", "") for a in al.get("artists", []) if a.get("name"))
        return SpotifyItem(
            id=al["id"],
            uri=al["uri"],
            name=al.get("name", "Unknown Album"),
            subtitle=artists,
            image_url=_best_image(al.get("images")),
            item_type="album",
            track_count=al.get("total_tracks"),
        )

    @staticmethod
    def _map_playlist(pl: dict[str, Any]) -> SpotifyItem:
        owner = (pl.get("owner") or {}).get("display_name") or ""
        total = (pl.get("tracks") or {}).get("total")
        return SpotifyItem(
            id=pl["id"],
            uri=pl["uri"],
            name=pl.get("name", "Playlist"),
            subtitle=f"{owner} • {total} tracks" if total is not None and owner else owner,
            image_url=_best_image(pl.get("images")),
            item_type="playlist",
            track_count=total,
            is_public=pl.get("public"),
            owner_name=owner,
        )

    @staticmethod
    def _map_artist(ar: dict[str, Any]) -> SpotifyItem:
        genres = ", ".join((ar.get("genres") or [])[:2])
        return SpotifyItem(
            id=ar["id"],
            uri=ar["uri"],
            name=ar.get("name", "Artist"),
            subtitle=genres or "Artist",
            image_url=_best_image(ar.get("images")),
            item_type="artist",
        )

    async def search(
        self, profile_id: Optional[str], query: str, limit: int = 12
    ) -> dict[str, list[SpotifyItem]]:
        data = await self._api_get(
            profile_id,
            "/search",
            params={"q": query, "type": "track,album,playlist,artist", "limit": limit},
        )
        tracks = [
            self._map_track(t)
            for t in (data.get("tracks") or {}).get("items", [])
            if t and t.get("id")
        ]
        albums = [
            self._map_album(a)
            for a in (data.get("albums") or {}).get("items", [])
            if a and a.get("id")
        ]
        playlists = [
            self._map_playlist(p)
            for p in (data.get("playlists") or {}).get("items", [])
            if p and p.get("id")
        ]
        artists = [
            self._map_artist(ar)
            for ar in (data.get("artists") or {}).get("items", [])
            if ar and ar.get("id")
        ]
        return {
            "tracks": tracks,
            "albums": albums,
            "playlists": playlists,
            "artists": artists,
        }

    async def get_user_playlists(
        self, profile_id: Optional[str], limit: int = 50
    ) -> list[SpotifyItem]:
        data = await self._api_get(profile_id, "/me/playlists", params={"limit": limit})
        return [
            self._map_playlist(p)
            for p in data.get("items", [])
            if p and p.get("id")
        ]

    async def get_liked_songs(
        self, profile_id: Optional[str], limit: int = 50
    ) -> list[SpotifyItem]:
        data = await self._api_get(profile_id, "/me/tracks", params={"limit": limit})
        items: list[SpotifyItem] = []
        for entry in data.get("items", []):
            tr = entry.get("track") if entry else None
            if tr and tr.get("id") and tr.get("uri", "").startswith("spotify:track:"):
                items.append(self._map_track(tr))
        return items

    async def get_saved_albums(
        self, profile_id: Optional[str], limit: int = 30
    ) -> list[SpotifyItem]:
        data = await self._api_get(profile_id, "/me/albums", params={"limit": limit})
        items: list[SpotifyItem] = []
        for entry in data.get("items", []):
            al = entry.get("album") if entry else None
            if al and al.get("id"):
                items.append(self._map_album(al))
        return items

    async def get_recently_played(
        self, profile_id: Optional[str], limit: int = 30
    ) -> list[SpotifyItem]:
        data = await self._api_get(
            profile_id, "/me/player/recently-played", params={"limit": limit}
        )
        seen: set[str] = set()
        items: list[SpotifyItem] = []
        for entry in data.get("items", []):
            tr = entry.get("track") if entry else None
            if tr and tr.get("id") and tr["id"] not in seen:
                seen.add(tr["id"])
                items.append(self._map_track(tr))
        return items

    async def get_playlist_tracks(
        self, profile_id: Optional[str], playlist_id: str, limit: int = 75
    ) -> list[SpotifyItem]:
        data = await self._api_get(
            profile_id,
            f"/playlists/{playlist_id}/tracks",
            params={"limit": min(limit, 100)},
        )
        items: list[SpotifyItem] = []
        for entry in data.get("items", []):
            tr = entry.get("track") if entry else None
            if tr and tr.get("id") and tr.get("uri", "").startswith("spotify:track:"):
                items.append(self._map_track(tr))
        return items

    async def get_album_tracks(
        self, profile_id: Optional[str], album_id: str
    ) -> list[SpotifyItem]:
        data = await self._api_get(profile_id, f"/albums/{album_id}")
        album_images = data.get("images")
        items: list[SpotifyItem] = []
        for tr in (data.get("tracks") or {}).get("items", []):
            if tr and tr.get("id"):
                tr_copy = dict(tr)
                tr_copy["album"] = {"name": data.get("name", ""), "images": album_images}
                items.append(self._map_track(tr_copy))
        return items

    async def get_artist_top_tracks(
        self, profile_id: Optional[str], artist_id: str
    ) -> list[SpotifyItem]:
        data = await self._api_get(profile_id, f"/artists/{artist_id}/top-tracks")
        return [
            self._map_track(tr)
            for tr in data.get("tracks", [])
            if tr and tr.get("id")
        ]
