from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.config import ConfigStore, SpotifyProfileRecord
from app.main import create_app
from app.models import SpotifyItem
from app.sonos_manager import (
    SonosManager,
    compose_play_mode,
    format_seconds_to_hms,
    normalize_art_url,
    parse_hms_to_seconds,
    parse_play_mode,
)
from app.spotify_service import SpotifyService, extract_code_from_input


class FakeGroup:
    def __init__(self, coordinator):
        self.coordinator = coordinator


class FakeSpeaker:
    def __init__(
        self,
        uid: str,
        ip: str,
        name: str,
        model_name: str,
        software_version: str,
        household_id: str,
        volume: int = 25,
        playback_state: str = "STOPPED",
        track_uri: str = "",
        track_title: str = "",
    ):
        self.uid = uid
        self.ip_address = ip
        self.player_name = name
        self.is_visible = True
        self.household_id = household_id
        self.volume = volume
        self.mute = False
        self.play_mode = "NORMAL"
        self._model_name = model_name
        self._sw = software_version
        self._state = playback_state
        self._track_uri = track_uri
        self._track_title = track_title
        self.group = FakeGroup(self)
        self.all_zones = {self}
        self.queue: list[str] = []
        self.played_uris: list[str] = []

    def get_speaker_info(self, refresh: bool = False, timeout=None):
        return {
            "zone_name": self.player_name,
            "model_name": self._model_name,
            "software_version": self._sw,
        }

    def get_current_transport_info(self):
        return {"current_transport_state": self._state}

    def get_current_track_info(self):
        return {
            "title": self._track_title,
            "artist": "Test Artist" if self._track_title else "",
            "album": "Test Album" if self._track_title else "",
            "album_art": "/getaa?s=1&u=test" if self._track_title else "",
            "duration": "0:03:45" if self._track_title else "0:00:00",
            "position": "0:01:00" if self._track_title else "0:00:00",
            "uri": self._track_uri,
            "playlist_position": "1",
            "metadata": "",
        }

    def play(self):
        self._state = "PLAYING"

    def pause(self):
        self._state = "PAUSED_PLAYBACK"

    def next(self):
        pass

    def previous(self):
        pass

    def seek(self, _hms: str):
        pass

    def join(self, coordinator):
        self.group = FakeGroup(coordinator)

    def unjoin(self):
        self.group = FakeGroup(self)

    def clear_queue(self):
        self.queue.clear()

    def play_from_queue(self, _idx: int):
        self._state = "PLAYING"

    def play_uri(self, uri: str, meta: str = ""):
        self._track_uri = uri
        self._state = "PLAYING"
        self.played_uris.append(uri)


def test_helper_parsers():
    assert parse_hms_to_seconds("0:03:45") == 225
    assert parse_hms_to_seconds("NOT_IMPLEMENTED") == 0
    assert format_seconds_to_hms(225) == "00:03:45"
    assert parse_play_mode("SHUFFLE_NOREPEAT") == (True, "NONE")
    assert compose_play_mode(True, "ONE") == "SHUFFLE_REPEAT_ONE"
    assert (
        extract_code_from_input("http://127.0.0.1:8888/callback?code=AQB123&state=xyz")
        == "AQB123"
    )
    assert extract_code_from_input("RAW_CODE_999") == "RAW_CODE_999"
    assert normalize_art_url("/getaa?s=1&u=abc", "192.168.0.73").startswith("/api/art?url=")
    assert (
        normalize_art_url("https://ichef.bbci.co.uk/images/radio2.png", "192.168.0.73")
        == "https://ichef.bbci.co.uk/images/radio2.png"
    )


@pytest.fixture()
def s1_s2_client(tmp_path: Path):
    store = ConfigStore(tmp_path / "config.json")
    store.update(
        spotify_client_id="client_123",
        spotify_client_secret="secret_456",
    )
    store.upsert_spotify_profile(
        SpotifyProfileRecord(
            id="prof1",
            label="Simon",
            spotify_user_id="simon_sp",
            display_name="Simon",
            access_token="tok1",
            refresh_token="ref1",
            expires_at=9999999999.0,
        )
    )

    s1_play5 = FakeSpeaker(
        uid="RINCON_S1_PLAY5",
        ip="192.168.1.10",
        name="Kitchen Play 5",
        model_name="Sonos Play:5",
        software_version="57.21-52290",
        household_id="Sonos_HH_S1",
        volume=30,
        playback_state="PLAYING",
    )
    s1_connect = FakeSpeaker(
        uid="RINCON_S1_CONNECT",
        ip="192.168.1.11",
        name="HiFi Connect",
        model_name="Sonos Connect",
        software_version="57.21-52290",
        household_id="Sonos_HH_S1",
        volume=40,
    )
    s2_era = FakeSpeaker(
        uid="RINCON_S2_ERA",
        ip="192.168.1.20",
        name="Living Room Era",
        model_name="Sonos Era 100",
        software_version="80.1-55014",
        household_id="Sonos_HH_S2",
        volume=20,
        playback_state="PLAYING",
        track_uri="x-sonos-spotify:spotify%3atrack%3a4cOdK2wGLETKBW3PvgPWqT?sid=9",
        track_title="Never Gonna Give You Up",
    )

    s1_play5.all_zones = {s1_play5, s1_connect}
    s1_connect.all_zones = {s1_play5, s1_connect}
    s2_era.all_zones = {s2_era}

    mgr = SonosManager(store)
    spotify = SpotifyService(store)
    app = create_app(
        config_store=store,
        sonos_manager=mgr,
        spotify_service=spotify,
        auto_start_sonos=False,
    )

    ip_to_speaker = {
        s1_play5.ip_address: s1_play5,
        s1_connect.ip_address: s1_connect,
        s2_era.ip_address: s2_era,
    }

    with (
        patch.object(
            mgr,
            "_ssdp_discover_all_households",
            return_value={s1_play5.ip_address, s2_era.ip_address},
        ),
        patch("app.sonos_manager.SoCo", side_effect=lambda ip: ip_to_speaker[ip]),
        patch("app.sonos_manager.scan_network", return_value=set()),
        patch(
            "app.sonos_manager.detect_generation_from_xml",
            side_effect=lambda ip, sw: "S1" if ip.endswith(".10") or ip.endswith(".11") else "S2",
        ),
        patch.object(mgr, "_setup_subscriptions", return_value=None),
    ):
        with TestClient(app) as client:
            resp = client.post("/api/discover")
            assert resp.status_code == 200
            yield client, s1_play5, s1_connect, s2_era, spotify


def test_unified_s1_s2_discovery_and_line_in(s1_s2_client):
    client, _s1_play5, _s1_connect, _s2_era, _spotify = s1_s2_client
    st = client.get("/api/state").json()
    assert len(st["speakers"]) == 3
    assert st["households"] == {"Sonos_HH_S1": "S1", "Sonos_HH_S2": "S2"}

    # Play:5, Connect, and Era 100 all support Line-In
    line_ins = client.get("/api/line-in").json()["sources"]
    assert len(line_ins) == 3
    assert any(
        s["speaker_uid"] == "RINCON_S1_CONNECT" and s["uri"] == "x-rincon-stream:RINCON_S1_CONNECT"
        for s in line_ins
    )


def test_grouping_enforces_same_generation(s1_s2_client):
    client, s1_play5, s1_connect, s2_era, _spotify = s1_s2_client

    # Same generation (S1 Connect joins S1 Play:5) succeeds
    ok = client.post(
        "/api/grouping",
        json={"member_uid": s1_connect.uid, "coordinator_uid": s1_play5.uid},
    )
    assert ok.status_code == 200
    assert any(len(g["member_uids"]) == 2 for g in ok.json()["groups"])

    # Cross generation (S2 Era trying to join S1 Play:5) returns clear 400 error
    bad = client.post(
        "/api/grouping",
        json={"member_uid": s2_era.uid, "coordinator_uid": s1_play5.uid},
    )
    assert bad.status_code == 400
    assert "Play Same Here" in bad.json()["detail"]


def test_pause_all_and_play_same_across_generations(s1_s2_client):
    client, s1_play5, _s1_connect, s2_era, _spotify = s1_s2_client

    # Pause all pauses both S1 and S2 playing groups
    res = client.post("/api/pause-all")
    assert res.status_code == 200
    assert s1_play5._state == "PAUSED_PLAYBACK"
    assert s2_era._state == "PAUSED_PLAYBACK"

    # Cross-generation Play Same Here sends S2 Spotify track to S1 Play:5 via ShareLinkPlugin
    added_links: list[str] = []

    class FakeShareLink:
        def __init__(self, coord):
            self.coord = coord

        def add_share_link_to_queue(self, uri: str, position: int = 0):
            added_links.append(uri)
            self.coord.queue.append(uri)
            return len(self.coord.queue)

    with patch("app.sonos_manager.ShareLinkPlugin", FakeShareLink):
        same = client.post(
            "/api/play-same",
            json={
                "source_coordinator_uid": s2_era.uid,
                "target_coordinator_uid": s1_play5.uid,
            },
        )
        assert same.status_code == 200
        assert added_links == ["https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"]
        assert s1_play5._state == "PLAYING"


def test_spotify_private_playlist_expands_tracks_for_s1(s1_s2_client):
    client, s1_play5, _s1_connect, _s2_era, spotify = s1_s2_client

    queued: list[str] = []

    class FakeShareLink:
        def __init__(self, coord):
            self.coord = coord

        def add_share_link_to_queue(self, uri: str, position: int = 0):
            queued.append(uri)
            return len(queued)

    fake_tracks = [
        SpotifyItem(
            id="t1",
            uri="spotify:track:t1",
            name="Track One",
            item_type="track",
        ),
        SpotifyItem(
            id="t2",
            uri="spotify:track:t2",
            name="Track Two",
            item_type="track",
        ),
    ]

    with (
        patch("app.sonos_manager.ShareLinkPlugin", FakeShareLink),
        patch.object(spotify, "get_playlist_tracks", return_value=fake_tracks),
    ):
        resp = client.post(
            f"/api/groups/{s1_play5.uid}/play-spotify",
            json={
                "uri": "spotify:playlist:priv123",
                "mode": "play_now",
                "profile_id": "prof1",
                "is_private_playlist": True,
                "playlist_id": "priv123",
            },
        )
        assert resp.status_code == 200
        assert "spotify:track:t1" in queued


def test_art_proxy_blocks_untrusted_hosts(s1_s2_client):
    client, *_ = s1_s2_client
    blocked = client.get("/api/art?url=http://169.254.169.254/latest/meta-data/")
    assert blocked.status_code == 403
