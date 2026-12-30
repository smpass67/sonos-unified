from __future__ import annotations

import json
import os
import threading
import uuid
from pathlib import Path
from typing import Any, Optional

from pydantic import BaseModel, Field


DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))
CONFIG_FILE = DATA_DIR / "config.json"
DEFAULT_PORT = int(os.environ.get("PORT", "8095"))
DEFAULT_SPOTIFY_REDIRECT_URI = os.environ.get(
    "SPOTIFY_REDIRECT_URI", "http://127.0.0.1:8888/callback"
)


class SpotifyProfileRecord(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    label: str
    spotify_user_id: str
    display_name: str
    avatar_url: Optional[str] = None
    access_token: str
    refresh_token: str
    expires_at: float = 0.0


class AppConfig(BaseModel):
    seed_ips: list[str] = Field(default_factory=list)
    spotify_client_id: str = ""
    spotify_client_secret: str = ""
    spotify_redirect_uri: str = DEFAULT_SPOTIFY_REDIRECT_URI
    spotify_profiles: list[SpotifyProfileRecord] = Field(default_factory=list)


class ConfigStore:
    """Thread-safe JSON config persistence stored in DATA_DIR/config.json."""

    def __init__(self, path: Optional[Path] = None) -> None:
        self._path = path or CONFIG_FILE
        self._lock = threading.RLock()
        self._config = self._load()

    def _load(self) -> AppConfig:
        env_seed_ips = [
            ip.strip()
            for ip in os.environ.get("SONOS_SEED_IPS", "").split(",")
            if ip.strip()
        ]
        env_client_id = os.environ.get("SPOTIFY_CLIENT_ID", "").strip()
        env_client_secret = os.environ.get("SPOTIFY_CLIENT_SECRET", "").strip()

        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
                cfg = AppConfig.model_validate(raw)
            except Exception:
                cfg = AppConfig()
        else:
            cfg = AppConfig()

        # Apply environment defaults only when config values are empty
        if not cfg.seed_ips and env_seed_ips:
            cfg.seed_ips = env_seed_ips
        if not cfg.spotify_client_id and env_client_id:
            cfg.spotify_client_id = env_client_id
        if not cfg.spotify_client_secret and env_client_secret:
            cfg.spotify_client_secret = env_client_secret
        if not cfg.spotify_redirect_uri:
            cfg.spotify_redirect_uri = DEFAULT_SPOTIFY_REDIRECT_URI
        return cfg

    def _save_locked(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(
            self._config.model_dump_json(indent=2),
            encoding="utf-8",
        )
        tmp.replace(self._path)

    def get(self) -> AppConfig:
        with self._lock:
            return self._config.model_copy(deep=True)

    def update(self, **kwargs: Any) -> AppConfig:
        with self._lock:
            data = self._config.model_dump()
            for key, value in kwargs.items():
                if value is not None:
                    data[key] = value
            self._config = AppConfig.model_validate(data)
            self._save_locked()
            return self._config.model_copy(deep=True)

    def upsert_spotify_profile(self, profile: SpotifyProfileRecord) -> SpotifyProfileRecord:
        with self._lock:
            existing_idx = next(
                (
                    i
                    for i, p in enumerate(self._config.spotify_profiles)
                    if p.spotify_user_id == profile.spotify_user_id or p.id == profile.id
                ),
                None,
            )
            if existing_idx is not None:
                # Preserve stable internal ID when re-authenticating same Spotify user
                profile.id = self._config.spotify_profiles[existing_idx].id
                self._config.spotify_profiles[existing_idx] = profile
            else:
                self._config.spotify_profiles.append(profile)
            self._save_locked()
            return profile.model_copy(deep=True)

    def update_spotify_tokens(
        self, profile_id: str, access_token: str, expires_at: float, refresh_token: Optional[str] = None
    ) -> None:
        with self._lock:
            for p in self._config.spotify_profiles:
                if p.id == profile_id:
                    p.access_token = access_token
                    p.expires_at = expires_at
                    if refresh_token:
                        p.refresh_token = refresh_token
                    self._save_locked()
                    return

    def remove_spotify_profile(self, profile_id: str) -> bool:
        with self._lock:
            before = len(self._config.spotify_profiles)
            self._config.spotify_profiles = [
                p for p in self._config.spotify_profiles if p.id != profile_id
            ]
            changed = len(self._config.spotify_profiles) != before
            if changed:
                self._save_locked()
            return changed
