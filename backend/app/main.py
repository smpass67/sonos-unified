from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

import httpx
from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles

from .config import ConfigStore
from .models import (
    GroupChangeRequest,
    MuteRequest,
    PlayFavoriteRequest,
    PlayLineInRequest,
    PlayModeRequest,
    PlaySameRequest,
    PlaySpotifyRequest,
    QueueJumpRequest,
    SeekRequest,
    SettingsUpdateRequest,
    SpotifyExchangeRequest,
    SystemState,
    VolumeRequest,
)
from .sonos_manager import SonosManager
from .spotify_service import SpotifyService

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("sonos_unified.main")

ALLOWED_ART_HOST_SUFFIXES = (
    ".scdn.co",
    "i.scdn.co",
    "mosaic.scdn.co",
    ".spotifycdn.com",
    ".sonos.com",
    ".cloudfront.net",
)


class WebSocketHub:
    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, ws: WebSocket, initial_state: SystemState) -> None:
        await ws.accept()
        self._connections.add(ws)
        await ws.send_json({"type": "state", "payload": initial_state.model_dump()})

    def disconnect(self, ws: WebSocket) -> None:
        self._connections.discard(ws)

    def broadcast_threadsafe(self, state: SystemState) -> None:
        if not self._loop or not self._connections:
            return
        payload = {"type": "state", "payload": state.model_dump()}
        asyncio.run_coroutine_threadsafe(self._broadcast(payload), self._loop)

    async def _broadcast(self, message: dict[str, Any]) -> None:
        dead: list[WebSocket] = []
        for ws in list(self._connections):
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._connections.discard(ws)


def create_app(
    config_store: Optional[ConfigStore] = None,
    sonos_manager: Optional[SonosManager] = None,
    spotify_service: Optional[SpotifyService] = None,
    static_dir: Optional[Path] = None,
    auto_start_sonos: bool = True,
) -> FastAPI:
    store = config_store or ConfigStore()
    hub = WebSocketHub()
    sonos = sonos_manager or SonosManager(store, on_state_change=hub.broadcast_threadsafe)
    spotify = spotify_service or SpotifyService(store)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        hub.bind_loop(asyncio.get_running_loop())
        if auto_start_sonos:
            await sonos.start()
        try:
            yield
        finally:
            if auto_start_sonos:
                await sonos.stop()

    app = FastAPI(title="Sonos Unified Controller (S1 + S2)", lifespan=lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # --- Health & State ---

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        st = sonos.get_state()
        return {
            "status": "ok",
            "speakers": len(st.speakers),
            "groups": len(st.groups),
            "households": st.households,
        }

    @app.get("/api/state", response_model=SystemState)
    async def get_state() -> SystemState:
        return sonos.get_state()

    @app.post("/api/discover", response_model=SystemState)
    async def trigger_discover() -> SystemState:
        return await sonos.discover(force_subnet_scan=True)

    @app.post("/api/refresh", response_model=SystemState)
    async def trigger_refresh() -> SystemState:
        return await sonos.refresh_state()

    # --- WebSocket for live Sonos state ---

    @app.websocket("/ws")
    async def websocket_endpoint(ws: WebSocket) -> None:
        await hub.connect(ws, sonos.get_state())
        try:
            while True:
                # Keepalive / client ping
                msg = await ws.receive_text()
                if msg == "ping":
                    await ws.send_text("pong")
        except WebSocketDisconnect:
            hub.disconnect(ws)
        except Exception:
            hub.disconnect(ws)

    # --- Safe Album Art Proxy ---

    @app.get("/api/art")
    async def proxy_art(url: str = Query(...)) -> Response:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise HTTPException(status_code=400, detail="Invalid artwork URL")

        host = parsed.hostname.lower()
        known_ips = sonos.get_known_speaker_ips()
        allowed = host in known_ips or any(
            host == suffix.lstrip(".") or host.endswith(suffix)
            for suffix in ALLOWED_ART_HOST_SUFFIXES
        )
        if not allowed:
            raise HTTPException(status_code=403, detail="Artwork host not allowed")

        try:
            async with httpx.AsyncClient(timeout=5.0, follow_redirects=True) as client:
                resp = await client.get(url)
                if resp.status_code != 200:
                    raise HTTPException(status_code=404, detail="Artwork not found")
                content_type = resp.headers.get("content-type", "image/jpeg")
                return Response(
                    content=resp.content,
                    media_type=content_type,
                    headers={"Cache-Control": "public, max-age=3600"},
                )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Artwork fetch failed: {exc}")

    # --- Speaker & Group Controls ---

    def _handle_sonos_err(exc: Exception) -> HTTPException:
        if isinstance(exc, KeyError):
            return HTTPException(status_code=404, detail=str(exc))
        if isinstance(exc, ValueError):
            return HTTPException(status_code=400, detail=str(exc))
        return HTTPException(status_code=500, detail=str(exc))

    @app.post("/api/groups/{uid}/play", response_model=SystemState)
    async def play_group(uid: str) -> SystemState:
        try:
            return await sonos.play(uid)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/groups/{uid}/pause", response_model=SystemState)
    async def pause_group(uid: str) -> SystemState:
        try:
            return await sonos.pause(uid)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/groups/{uid}/next", response_model=SystemState)
    async def next_group(uid: str) -> SystemState:
        try:
            return await sonos.next_track(uid)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/groups/{uid}/previous", response_model=SystemState)
    async def prev_group(uid: str) -> SystemState:
        try:
            return await sonos.previous_track(uid)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/groups/{uid}/seek", response_model=SystemState)
    async def seek_group(uid: str, body: SeekRequest) -> SystemState:
        try:
            return await sonos.seek(uid, body.position_sec)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/groups/{uid}/play-mode", response_model=SystemState)
    async def set_play_mode(uid: str, body: PlayModeRequest) -> SystemState:
        try:
            return await sonos.set_play_mode(uid, body.shuffle, body.repeat)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/groups/{uid}/volume", response_model=SystemState)
    async def set_group_vol(uid: str, body: VolumeRequest) -> SystemState:
        try:
            return await sonos.set_group_volume(uid, body.volume)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/speakers/{uid}/volume", response_model=SystemState)
    async def set_speaker_vol(uid: str, body: VolumeRequest) -> SystemState:
        try:
            return await sonos.set_speaker_volume(uid, body.volume)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/speakers/{uid}/mute", response_model=SystemState)
    async def set_speaker_mute(uid: str, body: MuteRequest) -> SystemState:
        try:
            return await sonos.set_speaker_mute(uid, body.muted)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/pause-all", response_model=SystemState)
    async def pause_all() -> SystemState:
        try:
            return await sonos.pause_all()
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/grouping", response_model=SystemState)
    async def change_group(body: GroupChangeRequest) -> SystemState:
        try:
            return await sonos.set_group_membership(body.member_uid, body.coordinator_uid)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/play-same", response_model=SystemState)
    async def play_same(body: PlaySameRequest) -> SystemState:
        try:
            return await sonos.play_same_on_target(
                body.source_coordinator_uid, body.target_coordinator_uid
            )
        except Exception as exc:
            raise _handle_sonos_err(exc)

    # --- Queue ---

    @app.get("/api/groups/{uid}/queue")
    async def get_queue(uid: str, start: int = 0, limit: int = 100):
        try:
            return {"items": await sonos.get_queue(uid, start=start, max_items=limit)}
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.post("/api/groups/{uid}/queue/jump", response_model=SystemState)
    async def jump_queue(uid: str, body: QueueJumpRequest) -> SystemState:
        try:
            return await sonos.play_from_queue(uid, body.index)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.delete("/api/groups/{uid}/queue/{index}", response_model=SystemState)
    async def remove_queue_item(uid: str, index: int) -> SystemState:
        try:
            return await sonos.remove_from_queue(uid, index)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.delete("/api/groups/{uid}/queue", response_model=SystemState)
    async def clear_queue(uid: str) -> SystemState:
        try:
            return await sonos.clear_queue(uid)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    # --- Favorites, Sonos Playlists & Line-In ---

    @app.get("/api/favorites")
    async def list_favorites():
        items = await sonos.get_favorites_and_playlists()
        return {"items": items}

    @app.post("/api/groups/{uid}/play-favorite", response_model=SystemState)
    async def play_favorite(uid: str, body: PlayFavoriteRequest) -> SystemState:
        try:
            return await sonos.play_favorite(
                uid, uri=body.uri, metadata=body.metadata, item_type=body.item_type
            )
        except Exception as exc:
            raise _handle_sonos_err(exc)

    @app.get("/api/line-in")
    async def list_line_in():
        return {"sources": sonos.get_line_in_sources()}

    @app.post("/api/groups/{uid}/play-line-in", response_model=SystemState)
    async def play_line_in(uid: str, body: PlayLineInRequest) -> SystemState:
        try:
            return await sonos.play_line_in(uid, body.source_speaker_uid, body.input_type)
        except Exception as exc:
            raise _handle_sonos_err(exc)

    # --- Spotify Multi-Profile OAuth & Browsing ---

    @app.get("/api/spotify/profiles")
    async def spotify_profiles():
        return {
            "configured": spotify.is_configured(),
            "profiles": spotify.list_profiles(),
        }

    @app.get("/api/spotify/auth-url")
    async def spotify_auth_url(label: Optional[str] = None):
        try:
            return spotify.build_auth_url(label=label)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/spotify/exchange")
    async def spotify_exchange(body: SpotifyExchangeRequest):
        try:
            profile = await spotify.exchange_code(
                body.callback_url_or_code, label=body.label, state=body.state
            )
            return {"profile": profile}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/callback", response_class=HTMLResponse)
    async def spotify_direct_callback(
        code: Optional[str] = None,
        state: Optional[str] = None,
        error: Optional[str] = None,
    ) -> HTMLResponse:
        """Optional direct OAuth callback if user serves app over HTTPS."""
        if error:
            return HTMLResponse(
                f"<html><body style='background:#0f172a;color:#f8fafc;font-family:sans-serif;padding:2rem'>"
                f"<h2>Spotify Login Cancelled</h2><p>{error}</p><a href='/' style='color:#22c55e'>Return to App</a></body></html>",
                status_code=400,
            )
        if not code:
            raise HTTPException(status_code=400, detail="Missing code")
        try:
            prof = await spotify.exchange_code(code, state=state)
            return HTMLResponse(
                f"<html><body style='background:#0f172a;color:#f8fafc;font-family:sans-serif;padding:2rem'>"
                f"<h2>Connected {prof.display_name}!</h2>"
                f"<p>Redirecting back to Sonos Unified...</p>"
                f"<script>setTimeout(()=>window.location.href='/',1200)</script></body></html>"
            )
        except Exception as exc:
            return HTMLResponse(
                f"<html><body style='background:#0f172a;color:#f8fafc;font-family:sans-serif;padding:2rem'>"
                f"<h2>Spotify Connection Error</h2><p>{exc}</p><a href='/' style='color:#22c55e'>Return to App</a></body></html>",
                status_code=400,
            )

    @app.delete("/api/spotify/profiles/{profile_id}")
    async def delete_spotify_profile(profile_id: str):
        if not spotify.remove_profile(profile_id):
            raise HTTPException(status_code=404, detail="Profile not found")
        return {"deleted": True}

    @app.get("/api/spotify/search")
    async def spotify_search(
        q: str = Query(..., min_length=1), profile_id: Optional[str] = None
    ):
        try:
            return await spotify.search(profile_id, q)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/me/playlists")
    async def spotify_my_playlists(profile_id: Optional[str] = None):
        try:
            return {"items": await spotify.get_user_playlists(profile_id)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/me/tracks")
    async def spotify_liked_songs(profile_id: Optional[str] = None):
        try:
            return {"items": await spotify.get_liked_songs(profile_id)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/me/albums")
    async def spotify_saved_albums(profile_id: Optional[str] = None):
        try:
            return {"items": await spotify.get_saved_albums(profile_id)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/me/recently-played")
    async def spotify_recently_played(profile_id: Optional[str] = None):
        try:
            return {"items": await spotify.get_recently_played(profile_id)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/playlists/{playlist_id}/tracks")
    async def spotify_playlist_tracks(playlist_id: str, profile_id: Optional[str] = None):
        try:
            return {"items": await spotify.get_playlist_tracks(profile_id, playlist_id)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/albums/{album_id}/tracks")
    async def spotify_album_tracks(album_id: str, profile_id: Optional[str] = None):
        try:
            return {"items": await spotify.get_album_tracks(profile_id, album_id)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/spotify/artists/{artist_id}/top-tracks")
    async def spotify_artist_top_tracks(artist_id: str, profile_id: Optional[str] = None):
        try:
            return {"items": await spotify.get_artist_top_tracks(profile_id, artist_id)}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/groups/{uid}/play-spotify", response_model=SystemState)
    async def play_spotify_on_group(uid: str, body: PlaySpotifyRequest) -> SystemState:
        """Play Spotify tracks/albums/playlists on S1 or S2.

        Automatically expands Liked Songs and private playlists into track URIs using the
        selected family member's Spotify token so they play reliably on any S1/S2 speaker.
        """
        try:
            if body.is_liked_songs:
                tracks = await spotify.get_liked_songs(body.profile_id, limit=50)
                return await sonos.play_spotify_track_list(
                    uid, [t.uri for t in tracks], mode=body.mode
                )

            if body.is_private_playlist and body.playlist_id:
                tracks = await spotify.get_playlist_tracks(body.profile_id, body.playlist_id)
                return await sonos.play_spotify_track_list(
                    uid, [t.uri for t in tracks], mode=body.mode
                )

            try:
                return await sonos.play_spotify_uri(uid, body.uri, mode=body.mode)
            except Exception as share_err:
                # Fallback: if a playlist fails ShareLink (e.g. private/collaborative), expand tracks
                if body.playlist_id:
                    logger.info(
                        "ShareLink playlist failed (%s); falling back to track expansion",
                        share_err,
                    )
                    tracks = await spotify.get_playlist_tracks(
                        body.profile_id, body.playlist_id
                    )
                    return await sonos.play_spotify_track_list(
                        uid, [t.uri for t in tracks], mode=body.mode
                    )
                raise
        except Exception as exc:
            raise _handle_sonos_err(exc)

    # --- Settings ---

    @app.get("/api/settings")
    async def get_settings():
        cfg = store.get()
        return {
            "seed_ips": cfg.seed_ips,
            "spotify_client_id": cfg.spotify_client_id,
            "spotify_has_secret": bool(cfg.spotify_client_secret),
            "spotify_redirect_uri": cfg.spotify_redirect_uri,
            "spotify_profiles": spotify.list_profiles(),
        }

    @app.put("/api/settings")
    async def update_settings(body: SettingsUpdateRequest):
        updates: dict[str, Any] = {}
        if body.seed_ips is not None:
            updates["seed_ips"] = [ip.strip() for ip in body.seed_ips if ip.strip()]
        if body.spotify_client_id is not None:
            updates["spotify_client_id"] = body.spotify_client_id.strip()
        if body.spotify_client_secret is not None and body.spotify_client_secret.strip():
            updates["spotify_client_secret"] = body.spotify_client_secret.strip()
        if body.spotify_redirect_uri is not None and body.spotify_redirect_uri.strip():
            updates["spotify_redirect_uri"] = body.spotify_redirect_uri.strip()

        cfg = store.update(**updates)
        if body.seed_ips is not None:
            asyncio.create_task(sonos.discover())

        return {
            "seed_ips": cfg.seed_ips,
            "spotify_client_id": cfg.spotify_client_id,
            "spotify_has_secret": bool(cfg.spotify_client_secret),
            "spotify_redirect_uri": cfg.spotify_redirect_uri,
            "spotify_profiles": spotify.list_profiles(),
        }

    # --- Static Frontend PWA Serving ---

    resolved_static = static_dir or Path(__file__).resolve().parent.parent / "static"
    if resolved_static.exists() and (resolved_static / "index.html").exists():
        assets_dir = resolved_static / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/manifest.webmanifest")
        async def manifest():
            return FileResponse(
                resolved_static / "manifest.webmanifest",
                media_type="application/manifest+json",
            )

        @app.get("/icon.svg")
        async def icon():
            return FileResponse(resolved_static / "icon.svg", media_type="image/svg+xml")

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str):
            if full_path.startswith("api/") or full_path == "ws":
                raise HTTPException(status_code=404, detail="Not found")
            candidate = resolved_static / full_path
            if candidate.is_file():
                return FileResponse(candidate)
            return FileResponse(resolved_static / "index.html")

    return app


app = create_app()
