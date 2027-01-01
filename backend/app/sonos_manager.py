from __future__ import annotations

import asyncio
import logging
import re
import select
import socket
import struct
import threading
import time
import xml.etree.ElementTree as ET
from typing import Any, Callable, Optional
from urllib.parse import quote

import httpx
import soco
from soco import SoCo
from soco.discovery import _find_ipv4_addresses, scan_network
from soco.exceptions import SoCoException, SoCoUPnPException
from soco.plugins.sharelink import ShareLinkPlugin

from .config import ConfigStore
from .models import (
    FavoriteItem,
    Generation,
    LineInSource,
    QueueItem,
    RoomGroup,
    SpeakerInfo,
    SystemState,
    TrackInfo,
)

logger = logging.getLogger("sonos_unified.sonos")

LINE_IN_MODEL_KEYWORDS = (
    "play:5",
    "five",
    "connect",
    "port",
    "amp",
    "era 100",
    "era 300",
    "move 2",
)
TV_INPUT_MODEL_KEYWORDS = (
    "beam",
    "arc",
    "playbar",
    "playbase",
    "ray",
    "amp",
)

SPOTIFY_TRACK_RE = re.compile(
    r"spotify(?:%3a|:)track(?:%3a|:)([A-Za-z0-9]+)", re.IGNORECASE
)


def parse_hms_to_seconds(hms: Optional[str]) -> int:
    if not hms or hms in ("NOT_IMPLEMENTED", ""):
        return 0
    parts = hms.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(float(parts[2]))
        if len(parts) == 2:
            return int(parts[0]) * 60 + int(float(parts[1]))
        return int(float(parts[0]))
    except ValueError:
        return 0


def format_seconds_to_hms(seconds: int) -> str:
    seconds = max(0, int(seconds))
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}"


def normalize_art_url(url: Optional[str], speaker_ip: str) -> Optional[str]:
    if not url:
        return None
    url = url.strip()
    if not url:
        return None
    if url.startswith("/"):
        full_url = f"http://{speaker_ip}:1400{url}"
        return f"/api/art?url={quote(full_url, safe='')}"
    if url.startswith("http://"):
        return f"/api/art?url={quote(url, safe='')}"
    if url.startswith("https://"):
        # Load external HTTPS artwork (Spotify, BBC, TuneIn, etc.) directly in the browser
        return url
    return None


def parse_play_mode(play_mode: str) -> tuple[bool, str]:
    mode = (play_mode or "NORMAL").upper()
    if mode == "SHUFFLE":
        return True, "ALL"
    if mode == "SHUFFLE_NOREPEAT":
        return True, "NONE"
    if mode == "SHUFFLE_REPEAT_ONE":
        return True, "ONE"
    if mode == "REPEAT_ALL":
        return False, "ALL"
    if mode == "REPEAT_ONE":
        return False, "ONE"
    return False, "NONE"


def compose_play_mode(shuffle: bool, repeat: str) -> str:
    rep = (repeat or "NONE").upper()
    if shuffle:
        if rep == "ALL":
            return "SHUFFLE"
        if rep == "ONE":
            return "SHUFFLE_REPEAT_ONE"
        return "SHUFFLE_NOREPEAT"
    if rep == "ALL":
        return "REPEAT_ALL"
    if rep == "ONE":
        return "REPEAT_ONE"
    return "NORMAL"


def detect_generation_from_xml(ip: str, software_version: str = "") -> Generation:
    """Query Sonos device_description.xml for <swGen>1|2</swGen>, falling back to version."""
    try:
        resp = httpx.get(f"http://{ip}:1400/xml/device_description.xml", timeout=2.0)
        if resp.status_code == 200 and resp.text:
            root = ET.fromstring(resp.text)
            for elem in root.iter():
                tag = elem.tag.split("}")[-1] if "}" in elem.tag else elem.tag
                if tag == "swGen" and elem.text:
                    val = elem.text.strip()
                    if val == "1":
                        return "S1"
                    if val == "2":
                        return "S2"
    except Exception as exc:
        logger.debug("swGen XML probe failed for %s: %s", ip, exc)

    if software_version:
        try:
            major = int(software_version.split(".")[0])
            return "S1" if major < 60 else "S2"
        except (ValueError, IndexError):
            pass
    return "Unknown"


class SonosManager:
    """Manages unified discovery, real-time state, and control across S1 & S2 Sonos households."""

    def __init__(
        self,
        config_store: ConfigStore,
        on_state_change: Optional[Callable[[SystemState], Any]] = None,
    ) -> None:
        self._config_store = config_store
        self._on_state_change = on_state_change
        self._lock = threading.RLock()
        self._speakers: dict[str, SoCo] = {}
        self._static_meta: dict[str, dict[str, Any]] = {}
        self._state = SystemState()
        self._discovering = False
        self._subscriptions: list[Any] = []
        self._event_dirty = threading.Event()
        self._stop_event = asyncio.Event()
        self._loop_task: Optional[asyncio.Task[Any]] = None
        self._event_watcher_thread: Optional[threading.Thread] = None
        self._shutdown_flag = threading.Event()

    def get_state(self) -> SystemState:
        with self._lock:
            return self._state.model_copy(deep=True)

    def get_known_speaker_ips(self) -> set[str]:
        with self._lock:
            return {sp.ip_address for sp in self._speakers.values()}

    async def start(self) -> None:
        self._stop_event.clear()
        self._shutdown_flag.clear()
        # Run initial discovery in background so server starts immediately
        self._loop_task = asyncio.create_task(self._background_sync_loop())

    async def stop(self) -> None:
        self._stop_event.set()
        self._shutdown_flag.set()
        self._event_dirty.set()
        if self._loop_task:
            self._loop_task.cancel()
            try:
                await self._loop_task
            except asyncio.CancelledError:
                pass
        await asyncio.to_thread(self._teardown_subscriptions)

    async def _background_sync_loop(self) -> None:
        try:
            await self.discover()
        except Exception as exc:
            logger.exception("Initial Sonos discovery failed: %s", exc)

        last_full_discover = time.time()
        while not self._stop_event.is_set():
            # Wait up to 3.5s, or wake early if a UPnP GENA event arrived
            triggered = await asyncio.to_thread(self._event_dirty.wait, 3.5)
            if self._stop_event.is_set():
                break
            if triggered:
                self._event_dirty.clear()
                # Small debounce to coalesce burst UPnP events
                await asyncio.sleep(0.2)

            now = time.time()
            # Re-discover every 5 minutes or if we currently have 0 speakers
            if (not self._speakers and now - last_full_discover > 15) or (
                now - last_full_discover > 300
            ):
                last_full_discover = now
                try:
                    await self.discover()
                except Exception as exc:
                    logger.warning("Periodic Sonos discovery error: %s", exc)
            elif self._speakers:
                try:
                    await self.refresh_state()
                except Exception as exc:
                    logger.warning("Periodic Sonos refresh error: %s", exc)

    async def discover(self, force_subnet_scan: bool = False) -> SystemState:
        with self._lock:
            if self._discovering:
                return self._state.model_copy(deep=True)
            self._discovering = True
            self._state.discovering = True

        try:
            # Tear down subscriptions BEFORE discovery so SoCo's ZoneGroupState never serves stale cached topology
            await asyncio.to_thread(self._teardown_subscriptions)
            seed_ips = self._config_store.get().seed_ips
            await asyncio.to_thread(self._discover_sync, seed_ips, force_subnet_scan)
            state = await self.refresh_state()
            await asyncio.to_thread(self._setup_subscriptions)
            return state
        finally:
            with self._lock:
                self._discovering = False
                self._state.discovering = False
            self._emit_state()

    def _ssdp_discover_all_households(self, timeout: float = 3.0) -> set[str]:
        """Send SSDP M-SEARCH and collect ALL responding Sonos IPs across S1 & S2 households.

        Unlike soco.discover(), which exits on the very first reply (missing a second
        Sonos household on split S1/S2 networks), this listens for the full timeout window.
        """
        msearch = (
            "M-SEARCH * HTTP/1.1\r\n"
            "HOST: 239.255.255.250:1900\r\n"
            'MAN: "ssdp:discover"\r\n'
            "MX: 2\r\n"
            "ST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n"
        ).encode("utf-8")
        mcast_addr = ("239.255.255.250", 1900)

        ips: set[str] = set()
        sockets: list[socket.socket] = []
        try:
            iface_addrs = _find_ipv4_addresses()
        except Exception:
            iface_addrs = set()

        for iface in iface_addrs or {"0.0.0.0"}:
            try:
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
                sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, struct.pack("B", 4))
                if iface != "0.0.0.0":
                    sock.setsockopt(
                        socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(iface)
                    )
                sockets.append(sock)
            except OSError as exc:
                logger.debug("SSDP socket failed on %s: %s", iface, exc)

        if not sockets:
            return ips

        try:
            for _ in range(3):
                for sock in list(sockets):
                    try:
                        sock.sendto(msearch, mcast_addr)
                    except OSError:
                        sockets.remove(sock)
                        sock.close()
                time.sleep(0.05)

            deadline = time.monotonic() + timeout
            while sockets and time.monotonic() < deadline:
                remaining = max(0.01, min(0.15, deadline - time.monotonic()))
                ready, _, _ = select.select(sockets, [], [], remaining)
                for sock in ready:
                    try:
                        data, addr = sock.recvfrom(2048)
                        if b"Sonos" in data or b"RINCON_" in data:
                            ips.add(addr[0])
                    except OSError:
                        continue
        finally:
            for sock in sockets:
                try:
                    sock.close()
                except OSError:
                    pass

        return ips

    def _discover_sync(self, seed_ips: list[str], force_subnet_scan: bool = False) -> None:
        found: dict[str, SoCo] = {}

        # 1. Multi-household SSDP discovery (collects ALL replying S1 & S2 speakers)
        try:
            ssdp_ips = self._ssdp_discover_all_households(timeout=3.0)
            for ip in ssdp_ips:
                try:
                    sp = SoCo(ip)
                    if sp.uid:
                        found[sp.uid] = sp
                except Exception as exc:
                    logger.warning("SSDP speaker %s failed init: %s", ip, exc)
        except Exception as exc:
            logger.warning("Multi-household SSDP discovery error: %s", exc)

        # 2. Multi-household subnet scan on manual Rescan or when <2 households found via SSDP
        # (catches multicast-shy speakers, newly powered-on speakers, or 3+ households)
        discovered_households = set()
        for sp in found.values():
            try:
                if sp.household_id:
                    discovered_households.add(sp.household_id)
            except Exception:
                continue

        if force_subnet_scan or len(discovered_households) < 2:
            try:
                scanned = (
                    scan_network(
                        include_invisible=True,
                        multi_household=True,
                        scan_timeout=0.5,
                    )
                    or set()
                )
                for sp in scanned:
                    try:
                        found[sp.uid] = sp
                    except Exception:
                        continue
            except Exception as exc:
                logger.warning("Multi-household network scan error: %s", exc)

        # 3. Manual seed IPs (optional override / cross-VLAN fallback)
        for ip in seed_ips:
            ip = ip.strip()
            if not ip:
                continue
            try:
                sp = SoCo(ip)
                uid = sp.uid
                if uid:
                    found[uid] = sp
            except Exception as exc:
                logger.warning("Seed speaker IP %s unreachable: %s", ip, exc)

        # 4. Clear SoCo's ZoneGroupState cache on every household before expanding all_zones
        cleared_households: set[str] = set()
        for sp in list(found.values()):
            try:
                hh = sp.household_id or sp.ip_address
                if hh not in cleared_households:
                    cleared_households.add(hh)
                    zgs = getattr(sp, "zone_group_state", None)
                    if zgs is not None:
                        zgs.clear_cache()
            except Exception:
                continue

        # 5. Expand each discovered speaker's household via fresh all_zones
        expanded: dict[str, SoCo] = dict(found)
        for sp in list(found.values()):
            try:
                for zone in sp.all_zones:
                    try:
                        expanded[zone.uid] = zone
                    except Exception:
                        continue
            except Exception as exc:
                logger.warning("all_zones expansion failed for %s: %s", sp.ip_address, exc)

        # 6. Keep visible speakers & gather static metadata (S1 vs S2, model, line-in)
        visible: dict[str, SoCo] = {}
        new_meta: dict[str, dict[str, Any]] = {}
        for uid, sp in expanded.items():
            try:
                if not sp.is_visible:
                    logger.info(
                        "Skipping invisible/bonded Sonos device %s (%s)", uid, sp.ip_address
                    )
                    continue
                info = sp.get_speaker_info(refresh=True, timeout=3.0)
                if not info:
                    logger.warning("Empty speaker_info for %s (%s)", uid, sp.ip_address)
                    continue
                model_name = info.get("model_name", "") or ""
                sw_ver = info.get("software_version", "") or ""
                zone_name = info.get("zone_name", "") or sp.player_name or sp.ip_address
                household_id = sp.household_id or ""
                gen = detect_generation_from_xml(sp.ip_address, sw_ver)
                model_lower = model_name.lower()
                has_line_in = any(k in model_lower for k in LINE_IN_MODEL_KEYWORDS)
                has_tv_input = any(k in model_lower for k in TV_INPUT_MODEL_KEYWORDS)

                visible[uid] = sp
                new_meta[uid] = {
                    "name": zone_name,
                    "model_name": model_name,
                    "software_version": sw_ver,
                    "generation": gen,
                    "household_id": household_id,
                    "has_line_in": has_line_in,
                    "has_tv_input": has_tv_input,
                }
            except Exception as exc:
                logger.warning("Failed reading metadata for %s (%s): %s", uid, sp.ip_address, exc)

        with self._lock:
            self._speakers = visible
            self._static_meta = new_meta
            logger.info(
                "Discovered %d visible Sonos speakers across %d household(s)",
                len(visible),
                len({m["household_id"] for m in new_meta.values() if m["household_id"]}),
            )

    def _teardown_subscriptions(self) -> None:
        for sub in self._subscriptions:
            try:
                sub.unsubscribe()
            except Exception:
                pass
        self._subscriptions = []

    def _setup_subscriptions(self) -> None:
        """Subscribe to UPnP GENA events for instant reactivity; falls back gracefully to polling."""
        self._teardown_subscriptions()
        with self._lock:
            speakers = list(self._speakers.values())

        if not speakers:
            return

        subs: list[Any] = []
        # Note: Do NOT subscribe to zoneGroupTopology via default soco.events — SoCo 0.30.x
        # freezes ZoneGroupState.poll() when a ZGT subscription exists without events_asyncio.
        # Leaving ZGT unsubscribed lets SoCo refresh topology cleanly every 5s.
        for sp in speakers:
            try:
                subs.append(sp.avTransport.subscribe(auto_renew=True))
                subs.append(sp.renderingControl.subscribe(auto_renew=True))
            except Exception as exc:
                logger.debug("UPnP event subscription skipped for %s: %s", sp.ip_address, exc)

        self._subscriptions = subs

        if subs and (
            self._event_watcher_thread is None or not self._event_watcher_thread.is_alive()
        ):
            self._event_watcher_thread = threading.Thread(
                target=self._watch_upnp_events, daemon=True, name="sonos-upnp-events"
            )
            self._event_watcher_thread.start()

    def _watch_upnp_events(self) -> None:
        while not self._shutdown_flag.is_set():
            got_any = False
            for sub in list(self._subscriptions):
                try:
                    while not sub.events.empty():
                        sub.events.get_nowait()
                        got_any = True
                except Exception:
                    pass
            if got_any:
                self._event_dirty.set()
            time.sleep(0.25)

    async def refresh_state(self) -> SystemState:
        state = await asyncio.to_thread(self._build_state_sync)
        with self._lock:
            self._state = state
        self._emit_state()
        return state

    def _emit_state(self) -> None:
        if self._on_state_change:
            try:
                self._on_state_change(self.get_state())
            except Exception as exc:
                logger.debug("State change callback error: %s", exc)

    def _build_state_sync(self) -> SystemState:
        with self._lock:
            speakers_map = dict(self._speakers)
            meta_map = dict(self._static_meta)

        if not speakers_map:
            return SystemState(
                groups=[],
                speakers=[],
                households={},
                discovering=self._discovering,
                last_updated=time.time(),
            )

        speaker_infos: dict[str, SpeakerInfo] = {}
        households: dict[str, Generation] = {}

        # Read each speaker's live state
        for uid, sp in speakers_map.items():
            meta = meta_map.get(uid, {})
            hh = meta.get("household_id", "")
            gen: Generation = meta.get("generation", "Unknown")
            if hh:
                households[hh] = gen

            try:
                group = sp.group
                coord = group.coordinator if group else sp
                coord_uid = coord.uid if coord else uid
                vol = int(sp.volume)
                muted = bool(sp.mute)
                online = True
            except Exception as exc:
                logger.debug("Speaker %s poll failed: %s", sp.ip_address, exc)
                coord_uid = uid
                vol = 0
                muted = False
                online = False

            speaker_infos[uid] = SpeakerInfo(
                uid=uid,
                ip=sp.ip_address,
                name=meta.get("name", sp.ip_address),
                model_name=meta.get("model_name", ""),
                software_version=meta.get("software_version", ""),
                generation=gen,
                household_id=hh,
                coordinator_uid=coord_uid,
                is_coordinator=(coord_uid == uid),
                volume=vol,
                muted=muted,
                has_line_in=meta.get("has_line_in", False),
                has_tv_input=meta.get("has_tv_input", False),
                online=online,
            )

        # Bucket speakers by coordinator_uid
        grouped_members: dict[str, list[SpeakerInfo]] = {}
        for info in speaker_infos.values():
            key = info.coordinator_uid if info.coordinator_uid in speaker_infos else info.uid
            grouped_members.setdefault(key, []).append(info)

        groups: list[RoomGroup] = []
        for coord_uid, members in grouped_members.items():
            members.sort(key=lambda m: (not m.is_coordinator, m.name.lower()))
            coord_sp = speakers_map.get(coord_uid)
            coord_info = speaker_infos.get(coord_uid, members[0])

            playback_state = "STOPPED"
            shuffle = False
            repeat = "NONE"
            track = TrackInfo()

            if coord_sp and coord_info.online:
                try:
                    t_info = coord_sp.get_current_transport_info()
                    playback_state = t_info.get("current_transport_state", "STOPPED") or "STOPPED"
                except Exception:
                    pass

                try:
                    shuffle, repeat = parse_play_mode(coord_sp.play_mode)
                except Exception:
                    pass

                try:
                    tr = coord_sp.get_current_track_info()
                    title = tr.get("title", "") or ""
                    artist = tr.get("artist", "") or ""
                    album = tr.get("album", "") or ""
                    uri = tr.get("uri", "") or ""
                    dur = parse_hms_to_seconds(tr.get("duration"))
                    pos = parse_hms_to_seconds(tr.get("position"))
                    pl_pos_raw = tr.get("playlist_position")
                    pl_pos = int(pl_pos_raw) if pl_pos_raw and str(pl_pos_raw).isdigit() else None
                    art = normalize_art_url(tr.get("album_art"), coord_sp.ip_address)
                    is_stream = dur == 0 and bool(uri)

                    # Friendly fallback title for Line-In or TV input
                    if not title and uri.startswith("x-rincon-stream:"):
                        src_uid = uri.split(":", 1)[1]
                        src_name = speaker_infos.get(src_uid).name if src_uid in speaker_infos else "Speaker"
                        title = f"Line-In ({src_name})"
                        is_stream = True
                    elif not title and uri.startswith("x-sonos-htastream:"):
                        title = "TV Audio"
                        is_stream = True

                    track = TrackInfo(
                        title=title,
                        artist=artist,
                        album=album,
                        album_art=art,
                        duration_sec=dur,
                        position_sec=pos,
                        uri=uri,
                        playlist_position=pl_pos,
                        is_stream=is_stream,
                    )
                except Exception:
                    pass

            avg_vol = round(sum(m.volume for m in members) / len(members)) if members else 0
            all_muted = all(m.muted for m in members) if members else False

            if len(members) == 1:
                group_name = members[0].name
            elif len(members) == 2:
                group_name = f"{members[0].name} + {members[1].name}"
            else:
                group_name = f"{members[0].name} + {len(members) - 1}"

            groups.append(
                RoomGroup(
                    coordinator_uid=coord_uid,
                    name=group_name,
                    member_uids=[m.uid for m in members],
                    members=members,
                    generation=coord_info.generation,
                    household_id=coord_info.household_id,
                    playback_state=playback_state,
                    volume=avg_vol,
                    muted=all_muted,
                    shuffle=shuffle,
                    repeat=repeat,
                    track=track,
                )
            )

        # Sort groups: PLAYING first, then alphabetically
        groups.sort(key=lambda g: (g.playback_state != "PLAYING", g.name.lower()))
        all_speakers = sorted(speaker_infos.values(), key=lambda s: s.name.lower())

        return SystemState(
            groups=groups,
            speakers=all_speakers,
            households=households,
            discovering=self._discovering,
            last_updated=time.time(),
        )

    def _get_speaker(self, uid: str) -> SoCo:
        with self._lock:
            sp = self._speakers.get(uid)
        if not sp:
            raise KeyError(f"Speaker not found: {uid}")
        return sp

    def _get_coordinator(self, uid: str) -> SoCo:
        sp = self._get_speaker(uid)
        try:
            if sp.group and sp.group.coordinator:
                return sp.group.coordinator
        except Exception:
            pass
        return sp

    # --- Playback Controls ---

    async def play(self, uid: str) -> SystemState:
        await asyncio.to_thread(lambda: self._get_coordinator(uid).play())
        return await self.refresh_state()

    async def pause(self, uid: str) -> SystemState:
        await asyncio.to_thread(lambda: self._get_coordinator(uid).pause())
        return await self.refresh_state()

    async def next_track(self, uid: str) -> SystemState:
        await asyncio.to_thread(lambda: self._get_coordinator(uid).next())
        return await self.refresh_state()

    async def previous_track(self, uid: str) -> SystemState:
        await asyncio.to_thread(lambda: self._get_coordinator(uid).previous())
        return await self.refresh_state()

    async def seek(self, uid: str, position_sec: int) -> SystemState:
        hms = format_seconds_to_hms(position_sec)
        await asyncio.to_thread(lambda: self._get_coordinator(uid).seek(hms))
        return await self.refresh_state()

    async def set_play_mode(
        self, uid: str, shuffle: Optional[bool], repeat: Optional[str]
    ) -> SystemState:
        def _do() -> None:
            coord = self._get_coordinator(uid)
            cur_shuffle, cur_repeat = parse_play_mode(coord.play_mode)
            new_shuffle = cur_shuffle if shuffle is None else shuffle
            new_repeat = cur_repeat if repeat is None else repeat
            coord.play_mode = compose_play_mode(new_shuffle, new_repeat)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    async def set_speaker_volume(self, uid: str, volume: int) -> SystemState:
        def _do() -> None:
            sp = self._get_speaker(uid)
            sp.volume = max(0, min(100, int(volume)))

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    async def set_group_volume(self, coordinator_uid: str, target_volume: int) -> SystemState:
        """Proportionally scale group volume (matches official Sonos app feel)."""
        def _do() -> None:
            target = max(0, min(100, int(target_volume)))
            state = self.get_state()
            grp = next((g for g in state.groups if g.coordinator_uid == coordinator_uid), None)
            if not grp:
                sp = self._get_speaker(coordinator_uid)
                sp.volume = target
                return

            members = [self._get_speaker(u) for u in grp.member_uids if u in self._speakers]
            if len(members) <= 1:
                if members:
                    members[0].volume = target
                return

            current_vols = [int(m.volume) for m in members]
            cur_avg = sum(current_vols) / len(current_vols)
            delta = target - cur_avg
            for sp, v in zip(members, current_vols):
                sp.volume = max(0, min(100, round(v + delta)))

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    async def set_speaker_mute(self, uid: str, muted: bool) -> SystemState:
        def _do() -> None:
            sp = self._get_speaker(uid)
            sp.mute = bool(muted)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    async def pause_all(self) -> SystemState:
        """Pause all playing coordinators across both S1 and S2."""
        def _do() -> None:
            state = self.get_state()
            for grp in state.groups:
                if grp.playback_state == "PLAYING":
                    try:
                        self._get_coordinator(grp.coordinator_uid).pause()
                    except Exception as exc:
                        logger.debug("Pause all skipped %s: %s", grp.name, exc)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    # --- Grouping & Cross-Generation ---

    async def set_group_membership(
        self, member_uid: str, coordinator_uid: Optional[str]
    ) -> SystemState:
        def _do() -> None:
            member = self._get_speaker(member_uid)
            if coordinator_uid is None or coordinator_uid == member_uid:
                member.unjoin()
                return

            coord = self._get_coordinator(coordinator_uid)
            m_meta = self._static_meta.get(member_uid, {})
            c_meta = self._static_meta.get(coord.uid, {})
            m_hh = m_meta.get("household_id")
            c_hh = c_meta.get("household_id")
            if m_hh and c_hh and m_hh != c_hh:
                raise ValueError(
                    f"Cannot natively group {m_meta.get('generation', 'S1/S2')} speaker "
                    f"with {c_meta.get('generation', 'S1/S2')} household. Use 'Play Same Here' instead."
                )
            member.join(coord)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    async def play_same_on_target(
        self, source_coordinator_uid: str, target_coordinator_uid: str
    ) -> SystemState:
        """Start the same track or stream from source group on target group (works S1 <-> S2)."""
        def _do() -> None:
            src = self._get_coordinator(source_coordinator_uid)
            dst = self._get_coordinator(target_coordinator_uid)
            tr = src.get_current_track_info()
            uri = tr.get("uri", "") or ""
            metadata = tr.get("metadata", "") or ""
            if not uri:
                raise ValueError("Source room has nothing currently playing.")

            # If Spotify track, use ShareLinkPlugin so it cleanly plays across S1 <-> S2
            m = SPOTIFY_TRACK_RE.search(uri)
            if m:
                track_id = m.group(1)
                plugin = ShareLinkPlugin(dst)
                dst.clear_queue()
                plugin.add_share_link_to_queue(f"https://open.spotify.com/track/{track_id}")
                dst.play_from_queue(0)
                return

            # Otherwise play direct stream / radio / URI with metadata
            dst.play_uri(uri, meta=metadata)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    # --- Queue Management ---

    async def get_queue(self, uid: str, start: int = 0, max_items: int = 100) -> list[QueueItem]:
        def _do() -> list[QueueItem]:
            coord = self._get_coordinator(uid)
            items = coord.get_queue(start=start, max_items=max_items)
            result: list[QueueItem] = []
            for idx, item in enumerate(items, start=start):
                uri = ""
                if getattr(item, "resources", None):
                    uri = item.resources[0].uri or ""
                art = normalize_art_url(getattr(item, "album_art_uri", None), coord.ip_address)
                result.append(
                    QueueItem(
                        index=idx,
                        title=getattr(item, "title", "") or "Unknown Track",
                        artist=getattr(item, "creator", "") or "",
                        album=getattr(item, "album", "") or "",
                        album_art=art,
                        uri=uri,
                    )
                )
            return result

        return await asyncio.to_thread(_do)

    async def play_from_queue(self, uid: str, index: int) -> SystemState:
        await asyncio.to_thread(lambda: self._get_coordinator(uid).play_from_queue(index))
        return await self.refresh_state()

    async def remove_from_queue(self, uid: str, index: int) -> SystemState:
        await asyncio.to_thread(lambda: self._get_coordinator(uid).remove_from_queue(index))
        return await self.refresh_state()

    async def clear_queue(self, uid: str) -> SystemState:
        await asyncio.to_thread(lambda: self._get_coordinator(uid).clear_queue())
        return await self.refresh_state()

    # --- Favorites, Sonos Playlists & Line-In ---

    async def get_favorites_and_playlists(self) -> list[FavoriteItem]:
        def _do() -> list[FavoriteItem]:
            with self._lock:
                speakers = list(self._speakers.values())
                meta_map = dict(self._static_meta)

            seen_households: set[str] = set()
            results: list[FavoriteItem] = []

            for sp in speakers:
                meta = meta_map.get(sp.uid, {})
                hh = meta.get("household_id", sp.uid)
                if hh in seen_households:
                    continue
                seen_households.add(hh)
                gen: Generation = meta.get("generation", "Unknown")

                # Sonos Favorites
                try:
                    favs = sp.music_library.get_sonos_favorites(max_items=100)
                    for idx, fav in enumerate(favs):
                        uri = fav.get_uri() if hasattr(fav, "get_uri") else ""
                        if not uri and getattr(fav, "resources", None):
                            uri = fav.resources[0].uri or ""
                        fav_meta = getattr(fav, "resource_meta_data", "") or ""
                        art = normalize_art_url(getattr(fav, "album_art_uri", None), sp.ip_address)
                        results.append(
                            FavoriteItem(
                                id=f"fav-{hh}-{idx}",
                                title=getattr(fav, "title", "") or "Favorite",
                                description=getattr(fav, "description", "") or "",
                                album_art=art,
                                uri=uri,
                                metadata=fav_meta,
                                generation=gen,
                                household_id=hh,
                                item_type="favorite",
                            )
                        )
                except Exception as exc:
                    logger.debug("Favorites fetch failed on %s: %s", sp.ip_address, exc)

                # Sonos Playlists
                try:
                    pls = sp.music_library.get_sonos_playlists(max_items=100)
                    for idx, pl in enumerate(pls):
                        uri = pl.get_uri() if hasattr(pl, "get_uri") else ""
                        if not uri and getattr(pl, "resources", None):
                            uri = pl.resources[0].uri or ""
                        art = normalize_art_url(getattr(pl, "album_art_uri", None), sp.ip_address)
                        results.append(
                            FavoriteItem(
                                id=f"pl-{hh}-{idx}",
                                title=getattr(pl, "title", "") or "Sonos Playlist",
                                description="Sonos Playlist",
                                album_art=art,
                                uri=uri,
                                metadata="",
                                generation=gen,
                                household_id=hh,
                                item_type="sonos_playlist",
                            )
                        )
                except Exception as exc:
                    logger.debug("Sonos playlists fetch failed on %s: %s", sp.ip_address, exc)

            return results

        return await asyncio.to_thread(_do)

    async def play_favorite(
        self, uid: str, uri: str, metadata: str = "", item_type: str = "favorite"
    ) -> SystemState:
        def _do() -> None:
            coord = self._get_coordinator(uid)
            if item_type == "sonos_playlist":
                coord.clear_queue()
                coord.add_uri_to_queue(uri)
                coord.play_from_queue(0)
                return

            # Try play_uri first (works for radio/streams/tracks); if container, queue it
            try:
                coord.play_uri(uri, meta=metadata)
            except SoCoUPnPException:
                coord.clear_queue()
                coord.add_uri_to_queue(uri)
                coord.play_from_queue(0)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    def get_line_in_sources(self) -> list[LineInSource]:
        state = self.get_state()
        sources: list[LineInSource] = []
        for sp in state.speakers:
            if sp.has_line_in:
                sources.append(
                    LineInSource(
                        speaker_uid=sp.uid,
                        speaker_name=sp.name,
                        model_name=sp.model_name,
                        generation=sp.generation,
                        household_id=sp.household_id,
                        input_type="line_in",
                        uri=f"x-rincon-stream:{sp.uid}",
                    )
                )
            if sp.has_tv_input:
                sources.append(
                    LineInSource(
                        speaker_uid=sp.uid,
                        speaker_name=sp.name,
                        model_name=sp.model_name,
                        generation=sp.generation,
                        household_id=sp.household_id,
                        input_type="tv",
                        uri=f"x-sonos-htastream:{sp.uid}:spdif",
                    )
                )
        return sources

    async def play_line_in(
        self, target_uid: str, source_speaker_uid: str, input_type: str = "line_in"
    ) -> SystemState:
        def _do() -> None:
            coord = self._get_coordinator(target_uid)
            if input_type == "tv":
                uri = f"x-sonos-htastream:{source_speaker_uid}:spdif"
            else:
                uri = f"x-rincon-stream:{source_speaker_uid}"
            coord.play_uri(uri)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    # --- Spotify ShareLink Queueing (S1 & S2 Compatible) ---

    async def play_spotify_uri(self, uid: str, uri: str, mode: str = "play_now") -> SystemState:
        """Queue/play a Spotify URI (track, album, or public playlist) via Sonos ShareLink."""
        def _do() -> None:
            coord = self._get_coordinator(uid)
            plugin = ShareLinkPlugin(coord)

            if mode == "play_now":
                coord.clear_queue()
                plugin.add_share_link_to_queue(uri)
                coord.play_from_queue(0)
            elif mode == "play_next":
                tr = coord.get_current_track_info()
                cur_pos = tr.get("playlist_position")
                insert_pos = int(cur_pos) + 1 if cur_pos and str(cur_pos).isdigit() else 1
                plugin.add_share_link_to_queue(uri, position=insert_pos)
            else:
                plugin.add_share_link_to_queue(uri)

        await asyncio.to_thread(_do)
        return await self.refresh_state()

    async def play_spotify_track_list(
        self, uid: str, track_uris: list[str], mode: str = "play_now"
    ) -> SystemState:
        """Queue a list of Spotify track URIs (used for Liked Songs & private playlists).

        Starts playing the first track immediately and appends remaining tracks in background.
        """
        if not track_uris:
            raise ValueError("No playable Spotify tracks found in this collection.")

        first_uri = track_uris[0]
        rest_uris = track_uris[1:75]  # Cap at 75 tracks per batch to keep queueing snappy

        def _start_first() -> None:
            coord = self._get_coordinator(uid)
            plugin = ShareLinkPlugin(coord)
            if mode == "play_now":
                coord.clear_queue()
                plugin.add_share_link_to_queue(first_uri)
                coord.play_from_queue(0)
            elif mode == "play_next":
                tr = coord.get_current_track_info()
                cur_pos = tr.get("playlist_position")
                insert_pos = int(cur_pos) + 1 if cur_pos and str(cur_pos).isdigit() else 1
                plugin.add_share_link_to_queue(first_uri, position=insert_pos)
            else:
                plugin.add_share_link_to_queue(first_uri)

        await asyncio.to_thread(_start_first)
        state = await self.refresh_state()

        if rest_uris:
            asyncio.create_task(self._append_tracks_background(uid, rest_uris))

        return state

    async def _append_tracks_background(self, uid: str, track_uris: list[str]) -> None:
        def _do() -> None:
            try:
                coord = self._get_coordinator(uid)
                plugin = ShareLinkPlugin(coord)
                for uri in track_uris:
                    try:
                        plugin.add_share_link_to_queue(uri)
                    except SoCoException as exc:
                        logger.debug("Skipped track %s: %s", uri, exc)
            except Exception as exc:
                logger.warning("Background track append failed: %s", exc)

        await asyncio.to_thread(_do)
        await self.refresh_state()
