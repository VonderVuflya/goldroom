#!/usr/bin/env python3
"""Reconcile local room intent with isolated Xash3D containers."""

import argparse
from datetime import datetime, timezone
from dataclasses import dataclass, replace
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import selectors
import secrets
import shutil
import signal
import socket
import stat
import struct
import subprocess
import tempfile
import time
import uuid


ROOM = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
MAP = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,47}")
PASSWORD = re.compile(r"[A-Za-z0-9_-]{0,64}")
AUTH_DIGEST = re.compile(r"[a-f0-9]{64}")
AUTH_REVISION = re.compile(r"[a-f0-9]{32}")
TERMINAL_COLOR = re.compile(r"\x1b\[[0-9;]*m")
ENGINE_TIME = re.compile(r"^\[[0-9]{2}:[0-9]{2}:[0-9]{2}\] ")
MOD_CATALOG = json.loads(Path(__file__).with_name("mod-catalog.json").read_text(encoding="utf-8"))
MODE_IDS = {entry["id"]: entry["id"].lower() for entry in MOD_CATALOG["modes"]}
MODES = set(MODE_IDS.values())
BUILTIN_PLUGINS = {entry["id"]: entry for entry in MOD_CATALOG["plugins"]}
UPLOAD_ID = re.compile(r"upload-([a-f0-9]{32})")
UPLOAD_FILE = re.compile(r"u([a-f0-9]{32})_[A-Za-z0-9][A-Za-z0-9_-]{0,31}\.amxx")
AMXX_STATUS = {"running", "debug", "bad load", "error", "locked", "stopped", "paused"}
DEFAULTS = dict(startMoney=800, freezeTime=6, gravity=800, friendlyFire=False, private=False)
BOT_DIFFICULTIES = ("noob", "easy", "normal", "hard", "expert")
CVARS = {
    "startMoney": ("mp_startmoney", 0, 16000),
    "freezeTime": ("mp_freezetime", 0, 60),
    "gravity": ("sv_gravity", 100, 2000),
    "friendlyFire": ("mp_friendlyfire", 0, 1),
}
MAX_BSP = 64 * 1024 * 1024
MAX_LINE = 512
MAX_CONSOLE = 4 * 1024 * 1024
LABEL = "io.cs16.room-supervisor"


def integer(value, low, high):
    return type(value) is int and low <= value <= high


@dataclass(frozen=True)
class Desired:
    running: bool
    map: str
    mode: str
    port: int
    max_players: int
    auto_bots: bool
    bot_difficulty: str
    settings: dict
    password: str
    wake_at: object
    plugins: tuple
    uploads: frozenset
    mods_restart_at: object
    map_change_at: object
    voice_enabled: bool

    @classmethod
    def parse(cls, raw):
        if not isinstance(raw, dict):
            raise ValueError("desired.json must contain an object")
        running = raw.get("running")
        map_name = raw.get("map")
        mode = raw.get("mode")
        port = raw.get("port")
        max_players = raw.get("maxPlayers", 16)
        auto_bots = raw.get("autoBots", False)
        bot_difficulty = raw.get("botDifficulty", "easy")
        wake_at = raw.get("wakeAt")
        if type(running) is not bool or not isinstance(map_name, str) or not MAP.fullmatch(map_name):
            raise ValueError("invalid running or map")
        if not isinstance(mode, str) or mode not in MODES or not integer(port, 1024, 65535):
            raise ValueError("invalid mode or port")
        if not integer(max_players, 2, 32):
            raise ValueError("maxPlayers must be 2–32")
        if type(auto_bots) is not bool:
            raise ValueError("autoBots must be a boolean")
        if bot_difficulty not in BOT_DIFFICULTIES:
            raise ValueError("unknown botDifficulty")
        if wake_at is not None and not (
            integer(wake_at, 0, 2**53 - 1) or isinstance(wake_at, str) and 0 < len(wake_at) <= 80
        ):
            raise ValueError("invalid wakeAt")
        supplied = raw.get("settings", {})
        if not isinstance(supplied, dict):
            raise ValueError("settings must be an object")
        settings = {key: supplied.get(key, default) for key, default in DEFAULTS.items()}
        for key in ("friendlyFire", "private"):
            if type(settings[key]) is not bool:
                raise ValueError(f"{key} must be a boolean")
        for key in ("startMoney", "freezeTime", "gravity"):
            _, low, high = CVARS[key]
            if not integer(settings[key], low, high):
                raise ValueError(f"{key} must be {low}–{high}")
        password = raw.get("password", "")
        if not isinstance(password, str) or not PASSWORD.fullmatch(password):
            raise ValueError("invalid room password token")
        if settings["private"] and (not password or password.lower() == "none"):
            raise ValueError("private room requires desired.password")
        restart = raw.get("modsRestartAt")
        if restart is not None and (not isinstance(restart, str) or not re.fullmatch(r"[a-f0-9-]{36}", restart)):
            raise ValueError("invalid modsRestartAt")
        map_change = raw.get("mapChangeAt")
        if map_change is not None and (not isinstance(map_change, str) or not re.fullmatch(r"[a-f0-9-]{36}", map_change)):
            raise ValueError("invalid mapChangeAt")
        voice_enabled = raw.get("voiceEnabled", False)
        if type(voice_enabled) is not bool:
            raise ValueError("invalid voiceEnabled")
        plugins, uploads = desired_plugins(raw, mode)
        # Dedicated Xash raises legacy limits of two or three to four.
        return cls(running, map_name, mode, port, max(4, max_players), auto_bots, bot_difficulty, settings, password, wake_at,
                   plugins, uploads, restart, map_change, voice_enabled)

    def round_intent(self):
        return dict(maxPlayers=self.max_players, autoBots=self.auto_bots,
                    difficulty=BOT_DIFFICULTIES.index(self.bot_difficulty),
                    password=self.password if self.settings["private"] else "",
                    voiceEnabled=self.voice_enabled,
                    **{key: self.settings[key] for key in CVARS})

    def offline_state(self):
        return dict(online=False, map=self.map, mode=self.mode, maxPlayers=self.max_players,
                    players=[], settings=self.settings)


def wake_requested(desired, idle):
    return desired.running and (idle is None or idle.get("wakeAt") != desired.wake_at)


def desired_plugins(raw, mode):
    if "modState" not in raw:
        legacy = raw.get("mods", {})
        if not isinstance(legacy, dict) or type(legacy.get("roundHud", False)) is not bool:
            raise ValueError("roundHud must be a boolean")
        files = [entry["file"] for entry in BUILTIN_PLUGINS.values() if entry.get("defaultEnabled")]
        if legacy.get("roundHud"):
            files.append(BUILTIN_PLUGINS["roundHud"]["file"])
        return tuple(files), frozenset()

    state = raw["modState"]
    if not isinstance(state, dict) or type(state.get("version")) is not int or state["version"] != 1:
        raise ValueError("invalid modState version")
    entries = state.get("entries")
    if not isinstance(entries, dict):
        raise ValueError("modState entries must be an object")
    optional_modes = {name for name in MODE_IDS if name != "Classic"}
    optional = {name for name, plugin in BUILTIN_PLUGINS.items() if not plugin.get("protectedReason")}
    uploads = set()
    for name, enabled in entries.items():
        if type(enabled) is not bool:
            raise ValueError("mod state must be a boolean")
        custom = UPLOAD_ID.fullmatch(name)
        if custom:
            if enabled:
                uploads.add(custom[1])
        elif name not in optional and name not in optional_modes:
            raise ValueError("unknown or protected mod id")
    if len(uploads) > 16:
        raise ValueError("too many custom plugins")
    if mode != "classic" and not any(MODE_IDS[name] == mode and name in entries for name in optional_modes):
        raise ValueError("gameplay mode is not installed")
    files = [
        plugin["file"] for name, plugin in BUILTIN_PLUGINS.items()
        if (plugin.get("defaultEnabled") if plugin.get("protectedReason") else entries.get(name))
    ]
    return tuple(files), frozenset(uploads)


def command(data):
    """Accept individual typed console operations, never an arbitrary command buffer."""
    if len(data) > MAX_LINE or any(byte < 32 or byte > 126 for byte in data):
        raise ValueError("invalid command frame")
    line = data.decode("ascii").strip()
    if line in {"status", "stats", "version", "meta list", "amxx plugins", "amxx modules"}:
        return line
    if line == "bot_kick":
        return "yb kickall"
    parts = line.split()
    if len(parts) == 1 and parts[0] == "bot_add":
        return "yb add"
    if len(parts) != 2:
        raise ValueError("unsupported command")
    name, value = parts
    if name in {"bot_add", "cs16_bot"} and value.lower() in {"auto", "t", "ct"}:
        team = value.lower()
        return "yb add" if team == "auto" else f"yb add_{team}"
    if name in {"changelevel", "amx_map"} and MAP.fullmatch(value):
        return f"changelevel {value}"
    if name in {"kick", "bot_kick"} and re.fullmatch(r"#[1-9][0-9]{0,9}", value) and int(value[1:]) <= 2**31 - 1:
        return f"cs16_bot_kick {value}" if name == "bot_kick" else f"kick {value}"
    if name == "sv_password" and len(value) >= 2 and value[0] == value[-1] == '"' and PASSWORD.fullmatch(value[1:-1]):
        return f"sv_password {value}"
    if re.fullmatch(r"[0-9]{1,5}", value):
        limits = {cvar: (low, high) for cvar, low, high in CVARS.values()}
        limits.update(sv_restart=(1, 60), sv_restartround=(1, 60))
        if name in limits and integer(int(value), *limits[name]):
            return f"{name} {int(value)}"
    raise ValueError("unsupported command")


def open_regular(path, flags=os.O_RDONLY, mode=0o640):
    fd = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK, mode)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise ValueError(f"{path.name} must be a regular file")
    return fd


def stage_plugins(source, target, desired):
    configured = list(desired.plugins)
    if desired.uploads:
        if source.is_symlink() or not source.is_dir():
            raise OSError("custom plugin directory is unavailable")
        custom = target / "plugins"
        custom.mkdir(mode=0o755)
        custom.chmod(0o755)
        remaining = set(desired.uploads)
        for path in sorted(source.iterdir()):
            match = UPLOAD_FILE.fullmatch(path.name)
            if not match or match[1] not in remaining:
                continue
            with os.fdopen(open_regular(path), "rb") as file:
                data = file.read(1024 * 1024 + 1)
            if not data or len(data) > 1024 * 1024:
                raise OSError("custom plugin exceeds the package size limit")
            output = custom / path.name
            output.write_bytes(data)
            output.chmod(0o644)
            configured.append(path.name)
            remaining.remove(match[1])
        if remaining:
            raise OSError("enabled custom plugin disappeared before launch")
    config = target / "plugins.ini"
    config.write_text("\n".join(configured) + "\n", encoding="ascii")
    config.chmod(0o644)
    return tuple(configured)


def read_json(path):
    with os.fdopen(open_regular(path), "rb") as file:
        data = file.read(32769)
    if len(data) > 32768:
        raise ValueError(f"{path.name} exceeds 32 KiB")
    return json.loads(data)


def atomic_json(path, value, mode=0o640):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        scratch = Path(file.name)
        try:
            os.fchmod(file.fileno(), mode)
            json.dump(value, file, ensure_ascii=False, separators=(",", ":"))
            file.write("\n")
            file.close()
            os.replace(scratch, path)
        finally:
            scratch.unlink(missing_ok=True)


def append(path, value):
    with os.fdopen(open_regular(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND), "w", encoding="utf-8") as file:
        file.write(value)


def stage_maps(source, target):
    """Validate BSP v30 directories and stage a bounded snapshot of regular files."""
    if source.is_symlink() or not source.is_dir():
        return
    total = 0
    for path in sorted(source.iterdir()):
        if path.suffix != ".bsp" or not MAP.fullmatch(path.stem):
            continue
        try:
            with os.fdopen(open_regular(path), "rb") as file:
                size = os.fstat(file.fileno()).st_size
                header = file.read(124)
                if len(header) != 124 or size > MAX_BSP or total + size > 4 * MAX_BSP:
                    continue
                version, *lumps = struct.unpack("<31i", header)
                if version != 30 or not any(lumps[1::2]):
                    continue
                if any(length < 0 or length and (offset < 124 or offset + length > size)
                       for offset, length in zip(lumps[::2], lumps[1::2])):
                    continue
                staged = target / path.name
                with staged.open("wb") as out:
                    out.write(header)
                    out.write(file.read(size - 124))
                if staged.stat().st_size != size:
                    staged.unlink()
                    continue
                staged.chmod(0o644)
                total += size
        except (OSError, ValueError):
            continue


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Room:
    def __init__(self, path, namespace, selector, config):
        self.path = path
        self.namespace = namespace
        self.name = f"cs16-{namespace}-{path.name}"
        self.selector = selector
        self.config = config
        self.desired = None
        self.launched = None
        self.process = None
        self.work = None
        self.instance_id = None
        self.state = None
        self.pending = None
        self.configured_plugins = ()
        self.applied_map_change_at = None
        self.round_commands = []
        self.stdout = bytearray()
        self.fifo_buffer = bytearray()
        self.discard_command = False
        self.output_queue = bytearray()
        self.quit_reason = None
        self.restart_at = 0
        self.failures = 0
        self.deadline = 0
        self.last_active = 0
        self.last_state = 0
        self.last_error = None
        self.wins = {}
        self.match_id = None
        self.match_sequence = 0
        self.secrets = set()
        self.auth_key = None
        self.bindings = {}
        self.auth_round = 0
        self.reconciled_round = 0
        self.auth_dirty = False
        self.next_auth_check = 0
        self.idle_path = path / ".runtime-idle.json"
        try:
            self.idle = read_json(self.idle_path)
            if not isinstance(self.idle, dict):
                self.idle = None
        except (OSError, ValueError):
            self.idle = None

        fifo = path / "commands"
        try:
            os.mkfifo(fifo, 0o660)
        except FileExistsError:
            pass
        self.fifo = os.open(fifo, os.O_RDWR | os.O_NONBLOCK | os.O_NOFOLLOW)
        if not stat.S_ISFIFO(os.fstat(self.fifo).st_mode):
            os.close(self.fifo)
            self.fifo = None
            raise ValueError("commands must be a FIFO")
        self.selector.register(self.fifo, selectors.EVENT_READ, self.read_commands)

    def log(self, line):
        for secret in sorted(self.secrets, key=len, reverse=True):
            line = line.replace(secret, "[redacted]")
        path = self.path / "console.log"
        try:
            if path.lstat().st_size >= MAX_CONSOLE:
                path.replace(self.path / "console.log.1")
        except FileNotFoundError:
            pass
        append(path, line + "\n")

    def error(self, message):
        if self.last_error != message:
            self.log(f"[runtime] {message}")
            self.last_error = message

    def publish(self, state):
        if self.state != state:
            atomic_json(self.path / "state.json", state)
            self.state = state

    def event(self, event_type, **payload):
        ts = timestamp()
        record = dict(payload, type=event_type, at=ts, ts=ts, matchId=self.match_id, roomId=self.path.name)
        append(self.path / "events.ndjson", json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")

    def finish_match(self, reason, winner=None):
        if self.match_id is None:
            return
        ct, t = self.wins.get("CT", 0), self.wins.get("T", 0)
        if winner is None:
            winner = "CT" if ct > t else "T" if t > ct else None
        self.event("match_end", map=self.state["map"], mode=self.state["mode"],
                   winner=winner, score={"CT": ct, "T": t}, reason=reason)
        self.match_id = None

    def read_commands(self):
        data = os.read(self.fifo, 8192)
        # Only LF ends a frame. CR and all other controls are rejected by command().
        for index, fragment in enumerate(data.split(b"\n")):
            if index:
                if not self.discard_command and self.fifo_buffer:
                    self.handle_command(bytes(self.fifo_buffer))
                self.fifo_buffer.clear()
                self.discard_command = False
            if len(self.fifo_buffer) + len(fragment) > MAX_LINE:
                self.discard_command = True
                self.fifo_buffer.clear()
            if not self.discard_command:
                self.fifo_buffer.extend(fragment)

    def handle_command(self, raw):
        if raw.startswith(b"next_round "):
            self.queue_round_command(raw)
            return
        try:
            line = command(raw)
        except ValueError:
            self.log("[runtime] rejected unsupported console command")
            return
        if not self.process or self.quit_reason or not self.state or not self.state["online"]:
            self.log("[runtime] discarded console command while room is not ready")
            return
        if line.startswith("sv_password "):
            secret = line.split('"')[1]
            if secret:
                self.secrets.add(secret)
        if line.startswith("changelevel "):
            map_name = line.split()[1]
            # Desired map reconciliation installs uploads made after launch.
            if (self.path / "maps" / f"{map_name}.bsp").is_file() and not (self.work / "maps" / f"{map_name}.bsp").is_file():
                self.log("[runtime] waiting for desired.map to install the uploaded map")
                return
        if line.startswith("kick "):
            line = f"cs16_{line}"
        self.send(line)

    def queue_round_command(self, raw):
        try:
            _, instance, map_name, requested = raw.decode("ascii").split(" ", 3)
            line = command(requested.encode("ascii"))
        except ValueError:
            self.log("[runtime] rejected unsupported round command")
            return
        if not (self.process and not self.quit_reason and self.state and self.state["online"] and
                instance == self.instance_id and map_name == self.state["map"]):
            return
        if len(self.round_commands) >= 64:
            self.log("[runtime] round command queue is full")
            return
        if line.startswith("yb add"):
            self.round_commands.append((map_name, line))
        elif line.startswith(("kick #", "cs16_bot_kick #")) and (map_name, line) not in self.round_commands:
            self.round_commands.append((map_name, line))
        self.publish(dict(self.state, pendingActions=self.pending_actions()))

    def pending_actions(self):
        return [dict(action="bots") if line.startswith("yb add") else
                dict(action="botkick" if line.startswith("cs16_bot_kick") else "kick",
                     id=int(line.rsplit("#", 1)[1]))
                for map_name, line in self.round_commands if map_name == self.state["map"]]

    def apply_round_commands(self, desired):
        if not self.round_commands:
            return
        population = len(self.state["players"])
        bots = self.state.get("bots", {})
        for map_name, line in self.round_commands:
            if map_name != self.state["map"]:
                continue
            if line.startswith("yb add"):
                if (not desired.auto_bots and bots.get("auto") is False and bots.get("status") == "ready" and
                        population < min(self.state["maxPlayers"], desired.max_players)):
                    self.send(line)
                    population += 1
                continue
            userid = int(line.rsplit("#", 1)[1])
            is_bot = line.startswith("cs16_bot_kick")
            if any(player["id"] == userid and player["bot"] == is_bot for player in self.state["players"]):
                self.send(line if is_bot else f"cs16_{line}")
                population -= 1
        self.round_commands.clear()
        self.publish(dict(self.state, pendingActions=[]))

    def send(self, line):
        if len(self.output_queue) + len(line) > 16384:
            self.log("[runtime] console queue is full")
            return
        self.output_queue.extend((line + "\n").encode("ascii"))
        fd = self.process.stdin.fileno()
        try:
            self.selector.register(fd, selectors.EVENT_WRITE, self.write_commands)
        except KeyError:
            pass

    def write_commands(self):
        fd = self.process.stdin.fileno()
        try:
            count = os.write(fd, self.output_queue)
            del self.output_queue[:count]
        except BlockingIOError:
            return
        except BrokenPipeError:
            self.output_queue.clear()
        if not self.output_queue:
            self.selector.unregister(fd)

    def sync_connections(self, connections):
        body = json.dumps(dict(room=self.path.name, instance=self.instance_id, round=self.auth_round,
                               connections=connections))
        conn = http.client.HTTPConnection("localhost", timeout=0.25)
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
                channel.settimeout(0.25)
                channel.connect(self.config.auth_socket)
                conn.sock = channel
                conn.request("POST", "/sync", body=body, headers={"Content-Type": "application/json"})
                response = conn.getresponse()
                if response.status != 200:
                    return None
                results = json.loads(response.read(16384)).get("connections")
                if isinstance(results, list) and len(results) == len(connections):
                    return results
        except (OSError, ValueError, http.client.HTTPException):
            return None
        finally:
            conn.close()
        return None

    def auth_command(self, fields):
        if self.quit_reason:
            return
        if fields == ["reset"]:
            self.bindings.clear()
            self.auth_dirty = True
            return
        if len(fields) == 2 and fields[0] == "boundary" and re.fullmatch(r"[1-9][0-9]{0,9}", fields[1]):
            sequence = int(fields[1])
            if self.auth_round < sequence <= 2147483647:
                self.auth_round = sequence
                self.auth_dirty = True
                self.next_auth_check = 0
            return
        if len(fields) not in (3, 4, 5):
            return
        operation, userid, nonce, *args = fields
        if not (userid.isascii() and userid.isdigit() and 0 < int(userid) <= 2147483647
                and nonce.isascii() and nonce.isdigit() and 0 < int(nonce) <= 2147483647):
            return
        key = (int(userid), int(nonce))
        if operation == "drop" and not args:
            self.bindings.pop(key, None)
            self.auth_dirty = True
        elif operation == "join" and len(args) == 1 and (args[0] == "-" or AUTH_DIGEST.fullmatch(args[0])):
            if key in self.bindings:
                return
            for previous in [entry for entry in self.bindings if entry[0] == key[0]]:
                self.bindings.pop(previous)
            binding = dict(id=secrets.token_urlsafe(32))
            if args[0] != "-":
                binding["ticketDigest"] = args[0]
            self.bindings[key] = binding
            self.auth_dirty = True
        elif (operation == "applied" and key in self.bindings and len(args) == 2
              and AUTH_REVISION.fullmatch(args[0]) and args[1] in ("0", "1")):
            self.bindings[key]["applied"] = dict(revision=args[0], gameAdmin=args[1] == "1")
            self.auth_dirty = True

    def refresh_auth(self, now):
        if not (self.auth_dirty or self.bindings) or now < self.next_auth_check:
            return
        self.next_auth_check = now + 0.4
        bindings = list(self.bindings.items())
        results = self.sync_connections([binding for _, binding in bindings])
        if results is None:
            # Flags expire in the engine if the panel stops renewing them.
            return
        self.auth_dirty = False
        for ((userid, nonce), binding), result in zip(bindings, results):
            if not isinstance(result, dict) or result.get("id") != binding["id"]:
                continue
            revision, allowed = result.get("revision"), result.get("gameAdmin")
            if not isinstance(revision, str) or not AUTH_REVISION.fullmatch(revision) or type(allowed) is not bool:
                continue
            private = result.get("roleDigest")
            if isinstance(private, str) and AUTH_DIGEST.fullmatch(private):
                binding["roleDigest"] = private
            binding.pop("ticketDigest", None)
            if allowed or binding.get("applied") != dict(revision=revision, gameAdmin=False):
                lease = result.get("leaseRevision")
                if not isinstance(lease, str) or not AUTH_REVISION.fullmatch(lease):
                    lease = "-"
                self.send(f"cs16_player_auth {self.auth_key} {userid} {nonce} {revision} {int(allowed)} {lease}")

    def read_engine(self):
        data = os.read(self.process.stdout.fileno(), 65536)
        if not data:
            self.selector.unregister(self.process.stdout.fileno())
            return
        self.stdout.extend(data)
        while b"\n" in self.stdout:
            raw, _, self.stdout = self.stdout.partition(b"\n")
            self.engine_line(raw.decode("utf-8", errors="replace").rstrip("\r"))
        if len(self.stdout) > 65536:
            self.stdout.clear()

    def engine_line(self, line):
        line = ENGINE_TIME.sub("", TERMINAL_COLOR.sub("", line), count=1)
        marker, _, rest = line.partition(" ")
        if marker.startswith("CS16_AUTH_"):
            if self.auth_key and marker == "CS16_AUTH_" + self.auth_key:
                self.auth_command(rest.split())
            return
        if 'cs16_player_auth' in line or re.search(r'(?:setinfo\s+|\\)_cs16(?:\s|\\)', line, re.I):
            return
        if marker == "CS16_ACCESS":
            if rest != "-" and not AUTH_DIGEST.fullmatch(rest):
                return
            if self.pending is not None:
                self.pending["accessDigest"] = rest
            elif self.state and self.state["online"] and not self.quit_reason:
                settings = dict(self.state["settings"], private=rest != "-")
                self.publish(dict(self.state, settings=settings, accessPassword=self.applied_password(rest)))
            return
        if marker not in {"CS16_STATE", "CS16_BOTS", "CS16_PLAYER", "CS16_AMXX", "CS16_END", "CS16_EVENT"}:
            self.log(line)
            return
        if marker == "CS16_END":
            if self.pending is not None:
                if self.quit_reason is None:
                    self.snapshot(self.pending)
                self.pending = None
            return
        try:
            payload = json.loads(rest)
        except ValueError:
            return
        if not isinstance(payload, dict):
            return
        if marker == "CS16_STATE":
            self.pending = dict(payload, players=[], plugins={})
        elif marker == "CS16_BOTS" and self.pending is not None:
            self.pending["bots"] = payload
        elif marker == "CS16_PLAYER" and self.pending is not None:
            if len(self.pending["players"]) < 32:
                self.pending["players"].append(payload)
        elif marker == "CS16_AMXX" and self.pending is not None:
            file, status = payload.get("file"), payload.get("status")
            if isinstance(file, str) and file in self.configured_plugins and isinstance(status, str) and status in AMXX_STATUS:
                self.pending["plugins"][file] = status
        elif marker == "CS16_EVENT" and self.match_id:
            event_type = payload.pop("type", None)
            if event_type in ("kill", "round_start", "round_end", "mode_win", "respawn", "weapon_level", "infection"):
                if event_type == "round_end" and payload.get("winner") in {"CT", "T"}:
                    team = payload["winner"]
                    self.wins[team] = self.wins.get(team, 0) + 1
                self.event(event_type, **dict(payload, map=self.state["map"], mode=self.state["mode"]))
                if event_type == "mode_win":
                    self.finish_match("mode_win", payload.get("name"))

    def applied_password(self, digest):
        if digest == "-":
            return ""
        if not isinstance(digest, str) or not AUTH_DIGEST.fullmatch(digest):
            return None
        return next((secret for secret in self.secrets if hashlib.sha256(secret.encode("ascii")).hexdigest() == digest),
                    None)

    def snapshot(self, payload):
        map_name, mode = payload.get("map"), payload.get("mode")
        slots, settings = payload.get("maxPlayers"), payload.get("settings")
        if not (
            isinstance(map_name, str) and MAP.fullmatch(map_name) and self.launched and mode == self.launched.mode
            and integer(slots, 1, 32) and isinstance(settings, dict) and settings.keys() == DEFAULTS.keys()
        ):
            return
        players = []
        for player in payload["players"]:
            if (integer(player.get("id"), 1, 2**31 - 1) and isinstance(player.get("name"), str)
                    and player.get("team") in ("CT", "T", "SPEC", "UNASSIGNED")
                    and integer(player.get("ping"), 0, 65535) and type(player.get("bot")) is bool):
                players.append({k: player[k] for k in ("id", "name", "team", "ping", "bot")})
        humans = {player["id"] for player in players if not player["bot"]}
        live_ids = {}
        for key, binding in list(self.bindings.items()):
            if key[0] not in humans:
                self.bindings.pop(key)
                self.auth_dirty = True
            else:
                live_ids[key[0]] = binding["id"]
        new_roster = [dict(player, connectionId=live_ids[player["id"]])
                      if player["id"] in live_ids else player for player in players]
        previous = self.state
        new_map_or_mode = not previous["online"] or previous["map"] != map_name or previous["mode"] != mode
        new_match = not self.match_id or new_map_or_mode
        if new_match:
            self.finish_match("map_change")
        if new_map_or_mode:
            self.round_commands.clear()
        state = dict(online=True, map=map_name, mode=mode, maxPlayers=slots, settings=settings,
                     players=new_roster, instanceId=self.instance_id, pendingActions=self.pending_actions())
        if map_name == self.launched.map:
            self.applied_map_change_at = self.launched.map_change_at
        state["appliedMapChangeAt"] = self.applied_map_change_at
        if type(payload.get("waitingForOpponents")) is bool:
            state["waitingForOpponents"] = payload["waitingForOpponents"]
        if type(payload.get("voiceEnabled")) is bool:
            state["voiceEnabled"] = payload["voiceEnabled"]
        if "accessDigest" in payload:
            state["accessPassword"] = self.applied_password(payload["accessDigest"])
        bots = payload.get("bots")
        if (isinstance(bots, dict) and type(bots.get("auto")) is bool
                and bots.get("status") in ("ready", "missing_graph", "unavailable")
                and integer(bots.get("heldSlots"), 0, slots)):
            state["bots"] = {key: bots[key] for key in ("auto", "status", "heldSlots")}
            if integer(bots.get("difficulty"), 0, len(BOT_DIFFICULTIES) - 1):
                state["bots"]["difficulty"] = BOT_DIFFICULTIES[bots["difficulty"]]
        if type(payload.get("roundHud")) is bool:
            state["roundHud"] = payload["roundHud"]
        if payload.get("pluginInventory") is True:
            state["modRuntime"] = dict(configured=self.configured_plugins, active=payload["plugins"])
        self.publish(state)
        now = time.monotonic()
        self.last_state = now
        self.failures = 0
        if any(not player["bot"] for player in players):
            self.last_active = now
        if new_match:
            self.match_sequence += 1
            self.match_id = f"{self.path.name}-{time.time_ns()}-{self.match_sequence}"
            self.wins = {}
            self.event("match_start", map=map_name, mode=mode)
        old_players = {} if new_map_or_mode else {p["id"]: p for p in previous["players"]}
        new_players = {p["id"]: p for p in players}
        for event_type, removed, added in (("leave", old_players, new_players), ("join", new_players, old_players)):
            for user_id in removed.keys() - added.keys():
                player = {key: value for key, value in removed[user_id].items() if key != "connectionId"}
                self.event(event_type, **player, map=map_name, mode=mode)

    def launch(self, desired, now):
        self.work = Path(tempfile.mkdtemp(prefix=f"{self.path.name}-", dir=self.path.parent / ".instances"))
        self.work.chmod(0o755)
        self.auth_key = uuid.uuid4().hex
        key_file = self.work / ".auth-key"
        key_file.write_text(self.auth_key, encoding="ascii")
        key_file.chmod(0o644)
        maps = self.work / "maps"
        maps.mkdir()
        maps.chmod(0o755)
        stage_maps(self.path / "maps", maps)
        self.configured_plugins = stage_plugins(self.path / "mod-packages", self.work, desired)
        primary_classic = desired.port == self.config.first_port and desired.mode == "classic"
        rotation = self.config.primary_rotation if primary_classic else []
        mapcycle = self.work / "mapcycle.txt"
        mapcycle.write_text("\n".join(rotation or [desired.map]) + "\n", encoding="ascii")
        mapcycle.chmod(0o644)
        config_file = self.work / "room.cfg"
        config_file.write_text("\n".join([
            'rcon_password ""', "sv_lan 0", "sv_allowupload 0", f"mp_timelimit {30 if rotation else 0}",
            "sv_voiceenable 0",  # Browser voice uses the moderated room relay.
            "mapcyclefile cs16_mapcycle.txt", "",
        ]), encoding="ascii")
        config_file.chmod(0o644)
        atomic_json(self.work / "round.json", desired.round_intent(), mode=0o644)
        if desired.password:
            self.secrets.add(desired.password)
        args = [
            self.config.docker, "run", "--rm", "-i", "--name", self.name,
            "--label", f"{LABEL}={self.namespace}",
            "--platform", "linux/386", "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--memory", self.config.memory, "--cpus", self.config.cpus, "--pids-limit", "128",
            "--log-driver", "none", "-e", f"PORT={desired.port}",
            "-p", f"{self.config.http_bind}:{desired.port}:27016/tcp",
            "-p", f"{self.config.udp_bind}:{desired.port}:{desired.port}/udp",
            "--mount", f"type=bind,source={self.work},target=/run/cs16-room,readonly",
        ]
        if self.config.advertise_ip:
            args.extend(["-e", f"IP={self.config.advertise_ip}"])
        if self.config.network:
            args.extend(["--network", self.config.network, "--network-alias", f"cs16-room-{desired.port}"])
        args.extend([self.config.image, desired.map, str(desired.max_players), desired.mode])
        self.log("[runtime] starting room")
        self.process = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT, bufsize=0)
        self.instance_id = str(uuid.uuid4())
        os.set_blocking(self.process.stdout.fileno(), False)
        os.set_blocking(self.process.stdin.fileno(), False)
        self.selector.register(self.process.stdout.fileno(), selectors.EVENT_READ, self.read_engine)
        self.launched = desired
        self.applied_map_change_at = None
        self.last_active = self.last_state = now

    def request_stop(self, reason, now):
        if self.quit_reason is None:
            self.quit_reason = reason
            self.deadline = now + 5
            self.send("quit")

    def remove_container(self):
        subprocess.run([self.config.docker, "rm", "-f", self.name], stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=False, timeout=10)
        if self.process and self.process.poll() is None:
            self.process.terminate()

    def reap(self, now):
        for file in (self.process.stdout, self.process.stdin):
            try:
                self.selector.unregister(file.fileno())
            except KeyError:
                pass
            file.close()
        reason = self.quit_reason or "engine_exit"
        if self.path.is_dir():
            self.finish_match(reason)
            self.log(f"[runtime] room stopped ({reason}, exit {self.process.returncode})")
        self.process = self.launched = self.pending = self.quit_reason = None
        self.bindings.clear()
        self.auth_round = 0
        self.reconciled_round = 0
        self.auth_dirty = False
        self.next_auth_check = 0
        self.stdout.clear()
        self.output_queue.clear()
        self.round_commands.clear()
        self.cleanup_work()
        if self.path.is_dir():
            self.publish(self.desired.offline_state())
        if reason in {"engine_exit", "telemetry_timeout"}:
            self.defer_restart(now)
        else:
            self.restart_at = now

    def defer_restart(self, now):
        self.failures = min(self.failures + 1, 5)
        self.restart_at = now + min(60, 2 ** self.failures)

    def cleanup_work(self):
        if self.work:
            shutil.rmtree(self.work, ignore_errors=True)
            self.work = None

    def reconcile(self, now, reserved_ports):
        try:
            desired = Desired.parse(read_json(self.path / "desired.json"))
            self.last_error = None if desired != self.desired else self.last_error
            self.desired = desired
        except (OSError, ValueError) as error:
            self.error(f"invalid room intent ({error.__class__.__name__})")
            if self.desired is None:
                return
            desired = self.desired
        if not desired.running and self.idle is not None:
            self.idle_path.unlink(missing_ok=True)
            self.idle = None
        want_run = wake_requested(desired, self.idle)
        if self.process:
            if self.process.poll() is not None:
                self.reap(now)
                return
            if self.quit_reason:
                if now >= self.deadline:
                    self.remove_container()
                return
            self.refresh_auth(now)
            if not want_run:
                self.request_stop("requested", now)
            elif desired.mods_restart_at != self.launched.mods_restart_at:
                self.request_stop("mods_restart", now)
            elif desired.port != self.launched.port:
                self.request_stop("configuration_change", now)
            elif now - self.last_state > self.config.start_timeout:
                self.request_stop("telemetry_timeout", now)
            elif (desired.wake_at == self.launched.wake_at and self.config.idle and
                    now - self.last_active >= self.config.idle and self.state["online"]):
                self.idle = {"wakeAt": desired.wake_at}
                atomic_json(self.idle_path, self.idle)
                self.request_stop("idle", now)
            else:
                can_change = self.reconciled_round != self.auth_round or self.state.get("waitingForOpponents") is True
                self.apply_intent(desired, now, can_change)
                self.reconciled_round = self.auth_round
            return
        self.publish(desired.offline_state())
        if want_run and now >= self.restart_at:
            if desired.port in reserved_ports:
                self.error(f"port {desired.port} is assigned to another running room")
                return
            try:
                self.launch(desired, now)
                reserved_ports.add(desired.port)
                self.last_error = None
            except (OSError, ValueError) as error:
                self.error(f"cannot start room ({error.__class__.__name__})")
                self.cleanup_work()
                self.defer_restart(now)

    def apply_intent(self, desired, now, can_change):
        if desired.wake_at != self.launched.wake_at:
            self.last_active = now
        round_intent = desired.round_intent()
        if round_intent != self.launched.round_intent():
            if desired.password:
                self.secrets.add(desired.password)
            atomic_json(self.work / "round.json", round_intent, mode=0o644)
        if can_change:
            if (desired.mode, desired.plugins, desired.uploads) != (
                self.launched.mode, self.launched.plugins, self.launched.uploads
            ):
                self.request_stop("configuration_change", now)
                return
            map_requested = (desired.map, desired.map_change_at) != (self.launched.map, self.launched.map_change_at)
            if map_requested and self.state.get("map") != desired.map:
                if (self.path / "maps" / f"{desired.map}.bsp").is_file() and not (
                    self.work / "maps" / f"{desired.map}.bsp"
                ).is_file():
                    self.request_stop("map_install", now)
                    return
                self.send(f"changelevel {desired.map}")
                self.round_commands.clear()
                self.publish(dict(self.state, pendingActions=[]))
            else:
                self.apply_round_commands(desired)
            self.launched = desired
        else:
            # The game reads these settings itself at RestartRound. Keep the
            # launched map and plugin set until their transition is requested.
            self.launched = replace(self.launched, wake_at=desired.wake_at, settings=desired.settings,
                                    password=desired.password, max_players=desired.max_players,
                                    auto_bots=desired.auto_bots, bot_difficulty=desired.bot_difficulty,
                                    voice_enabled=desired.voice_enabled)

    def close(self):
        if self.process:
            self.quit_reason = self.quit_reason or "supervisor_stop"
            self.remove_container()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
            self.reap(time.monotonic())
        self.selector.unregister(self.fifo)
        os.close(self.fifo)
        self.cleanup_work()


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rooms-dir", default=os.environ.get("CS16_ROOMS_DIR"), type=Path)
    parser.add_argument("--image", default=os.environ.get("CS16_ROOM_IMAGE", "cs16-room:local"))
    parser.add_argument("--docker", default=os.environ.get("CS16_DOCKER", "docker"))
    parser.add_argument("--http-bind", default=os.environ.get("CS16_HTTP_BIND", "127.0.0.1"))
    parser.add_argument("--udp-bind", default=os.environ.get("CS16_UDP_BIND", "0.0.0.0"))
    parser.add_argument("--advertise-ip", default=os.environ.get("CS16_ADVERTISE_IP"))
    parser.add_argument("--network", default=os.environ.get("CS16_DOCKER_NETWORK"))
    parser.add_argument("--first-port", default=os.environ.get("CS16_FIRST_PORT"), type=int)
    parser.add_argument("--primary-rotation", default=os.environ.get("CS16_PRIMARY_ROTATION", ""))
    parser.add_argument("--memory", default=os.environ.get("CS16_ROOM_MEMORY", "768m"))
    parser.add_argument("--cpus", default=os.environ.get("CS16_ROOM_CPUS", "1.0"))
    parser.add_argument("--idle", type=int, default=os.environ.get("CS16_IDLE_SECONDS", "600"))
    parser.add_argument("--start-timeout", type=int, default=os.environ.get("CS16_START_TIMEOUT", "45"))
    config = parser.parse_args()
    if config.rooms_dir is None or config.idle < 0 or config.start_timeout < 1:
        parser.error("set CS16_ROOMS_DIR and use nonnegative idle and positive telemetry timeout")
    config.primary_rotation = config.primary_rotation.split(",") if config.primary_rotation else []
    if any(not MAP.fullmatch(name) for name in config.primary_rotation):
        parser.error("CS16_PRIMARY_ROTATION must be a comma-separated list of map names")
    if config.primary_rotation and not integer(config.first_port, 1024, 65535):
        parser.error("CS16_PRIMARY_ROTATION requires CS16_FIRST_PORT")
    return config


def main():
    config = parse_args()
    root = config.rooms_dir.resolve()
    root.mkdir(parents=True, exist_ok=True)
    if "," in str(root):
        raise ValueError("room root path must not contain a comma")
    namespace = hashlib.sha256(os.fsencode(root)).hexdigest()[:12]
    # Keep the Unix endpoint address below the kernel pathname limit, including
    # on deploy hosts that mount the room directory at a deep absolute path.
    os.chdir(root)
    config.auth_socket = ".game-auth.sock"
    with os.fdopen(open_regular(root / ".supervisor.lock", os.O_RDWR | os.O_CREAT, 0o600), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        stale = subprocess.check_output([config.docker, "ps", "-aq", "--filter", f"label={LABEL}={namespace}"],
                                        text=True, timeout=10).split()
        if stale:
            subprocess.run([config.docker, "rm", "-f", *stale], check=True, timeout=20)
        instances = root / ".instances"
        if instances.is_dir() and not instances.is_symlink():
            shutil.rmtree(instances)
        instances.mkdir(mode=0o700)
        supervise(root, namespace, config)


def supervise(root, namespace, config):
    stopping = False

    def stop(_signal, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    rooms = {}
    reported = set()
    with selectors.DefaultSelector() as selector:
        try:
            while not stopping:
                discovered = {
                    path for path in root.iterdir()
                    if ROOM.fullmatch(path.name) and not path.is_symlink()
                    and path.is_dir() and (path / "desired.json").exists()
                }
                for path in sorted(rooms.keys() - discovered):
                    rooms.pop(path).close()
                for path in sorted(discovered - rooms.keys()):
                    try:
                        rooms[path] = Room(path, namespace, selector, config)
                        reported.discard(path)
                    except (OSError, ValueError) as error:
                        if path not in reported:
                            print(f"{path.name}: {error}", flush=True)
                            reported.add(path)
                now = time.monotonic()
                ports = {room.launched.port for room in rooms.values() if room.launched}
                for room in rooms.values():
                    try:
                        room.reconcile(now, ports)
                    except (OSError, ValueError, subprocess.SubprocessError) as error:
                        room.error(f"reconciliation failed ({error.__class__.__name__})")
                for key, _ in selector.select(0.25):
                    try:
                        key.data()
                    except (BlockingIOError, FileNotFoundError):
                        pass
        finally:
            for room in rooms.values():
                room.close()


if __name__ == "__main__":
    main()
