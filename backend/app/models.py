from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field


Generation = Literal["S1", "S2", "Unknown"]


class TrackInfo(BaseModel):
    title: str = ""
    artist: str = ""
    album: str = ""
    album_art: Optional[str] = None
    duration_sec: int = 0
    position_sec: int = 0
    uri: str = ""
    playlist_position: Optional[int] = None
    is_stream: bool = False


class SpeakerInfo(BaseModel):
    uid: str
    ip: str
    name: str
    model_name: str = ""
    software_version: str = ""
    generation: Generation = "Unknown"
    household_id: str = ""
    coordinator_uid: str = ""
    is_coordinator: bool = False
    volume: int = 0
    muted: bool = False
    has_line_in: bool = False
    has_tv_input: bool = False
    online: bool = True


class RoomGroup(BaseModel):
    coordinator_uid: str
    name: str
    member_uids: list[str] = Field(default_factory=list)
    members: list[SpeakerInfo] = Field(default_factory=list)
    generation: Generation = "Unknown"
    household_id: str = ""
    playback_state: str = "STOPPED"  # PLAYING, PAUSED_PLAYBACK, STOPPED, TRANSITIONING
    volume: int = 0
    muted: bool = False
    shuffle: bool = False
    repeat: str = "NONE"  # NONE, ALL, ONE
    track: TrackInfo = Field(default_factory=TrackInfo)


class SystemState(BaseModel):
    groups: list[RoomGroup] = Field(default_factory=list)
    speakers: list[SpeakerInfo] = Field(default_factory=list)
    households: dict[str, Generation] = Field(default_factory=dict)
    discovering: bool = False
    last_updated: float = 0.0
    error: Optional[str] = None


class QueueItem(BaseModel):
    index: int
    title: str
    artist: str = ""
    album: str = ""
    album_art: Optional[str] = None
    uri: str = ""


class FavoriteItem(BaseModel):
    id: str
    title: str
    description: str = ""
    album_art: Optional[str] = None
    uri: str = ""
    metadata: str = ""
    generation: Generation = "Unknown"
    household_id: str = ""
    item_type: Literal["favorite", "sonos_playlist"] = "favorite"


class LineInSource(BaseModel):
    speaker_uid: str
    speaker_name: str
    model_name: str
    generation: Generation
    household_id: str
    input_type: Literal["line_in", "tv"]
    uri: str


# --- Request payloads ---

class VolumeRequest(BaseModel):
    volume: int = Field(ge=0, le=100)


class MuteRequest(BaseModel):
    muted: bool


class SeekRequest(BaseModel):
    position_sec: int = Field(ge=0)


class PlayModeRequest(BaseModel):
    shuffle: Optional[bool] = None
    repeat: Optional[Literal["NONE", "ALL", "ONE"]] = None


class GroupChangeRequest(BaseModel):
    member_uid: str
    coordinator_uid: Optional[str] = None  # None => unjoin into standalone group


class PlaySameRequest(BaseModel):
    source_coordinator_uid: str
    target_coordinator_uid: str


class QueueJumpRequest(BaseModel):
    index: int = Field(ge=0)


class PlayFavoriteRequest(BaseModel):
    uri: str
    metadata: str = ""
    title: str = ""
    item_type: Literal["favorite", "sonos_playlist"] = "favorite"


class PlayLineInRequest(BaseModel):
    source_speaker_uid: str
    input_type: Literal["line_in", "tv"] = "line_in"


class PlaySpotifyRequest(BaseModel):
    uri: str
    mode: Literal["play_now", "play_next", "queue"] = "play_now"
    profile_id: Optional[str] = None
    is_liked_songs: bool = False
    is_private_playlist: bool = False
    playlist_id: Optional[str] = None
    title: str = ""


class SettingsUpdateRequest(BaseModel):
    seed_ips: Optional[list[str]] = None
    spotify_client_id: Optional[str] = None
    spotify_client_secret: Optional[str] = None
    spotify_redirect_uri: Optional[str] = None


class SpotifyExchangeRequest(BaseModel):
    callback_url_or_code: str
    label: Optional[str] = None
    state: Optional[str] = None


class SpotifyProfilePublic(BaseModel):
    id: str
    label: str
    spotify_user_id: str
    display_name: str
    avatar_url: Optional[str] = None


class SpotifyItem(BaseModel):
    id: str
    uri: str
    name: str
    subtitle: str = ""
    image_url: Optional[str] = None
    item_type: Literal["track", "album", "playlist", "artist"]
    duration_ms: Optional[int] = None
    track_count: Optional[int] = None
    is_public: Optional[bool] = None
    owner_name: Optional[str] = None
