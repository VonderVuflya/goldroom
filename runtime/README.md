# Xash3D room runtime

The supervisor runs on a Docker host with Python 3.9+ and Docker BuildKit. Each running room gets one Linux i386 Xash3D container with its own writable game files, process namespace and network endpoint. It uses the repository's existing Xash3D/Go WebRTC server, patched Metamod-R, AMX Mod X 1.10 and YaPB 4.4.957. The Bun backend and supervisor share a local room directory. Run them with the same service UID, or provision equivalent shared access.

## Build the room image

From the repository root, build the corrected engine and prepare the plugin dependencies.

```sh
deps="$(mktemp -d)"
runtime/fetch-deps.sh "$deps"
install -m 0644 /path/to/compatible/metamod_i386.so "$deps/metamod_i386.so"
engine_out="$(mktemp -d)"
docker buildx build --platform linux/386 -f engine/Dockerfile --output "type=local,dest=$engine_out" .
docker build --platform linux/386 --build-context "engine=$engine_out" --build-context "deps=$deps" -t cs16-room:local runtime
```

The fetch script checks the AMX Mod X and YaPB archive digests. The game data comes from the pinned base image. The executable is rebuilt from the pinned Xash3D and Go wrapper sources with the network memory ownership fix. To use an engine image built elsewhere in this fork, pass `--build-arg CS16_BASE_IMAGE=<image>`. The image builds the Pawn plugin and carries the standard AMXX administration and voting plugins. The owner grants in-game access to panel accounts. Launch the room from an authenticated panel session to use the AMXX menu with `/admin` in chat.

Use a Metamod-R build that supports the static Xash executable. The reference binary from the existing deployment has SHA-256 `e4d6d03c05c06b72c9b239a6d3efefd94536c1ef52dc11d4ef84f9db7ba9b28c`. To build the same source revision, use a Linux build environment with CMake, GCC/G++ multilib and Git.

```sh
git clone https://github.com/rehlds/Metamod-R.git /path/to/metamod-build
git -C /path/to/metamod-build checkout 56590c5c70fa95775051888b7fe0a4e285856ebb
git -C /path/to/metamod-build apply "$PWD/runtime/metamod-xash-static.patch"
cmake -S /path/to/metamod-build -B /path/to/metamod-build/build \
  -DCMAKE_BUILD_TYPE=COMPAT_GLIBC -DCMAKE_CXX_FLAGS=-DMETAMOD_XASH_STATIC_ENGINE
cmake --build /path/to/metamod-build/build --parallel
find /path/to/metamod-build/build -name metamod_i386.so
```

## Run the supervisor

Set the same absolute `CS16_ROOMS_DIR` in the Bun backend and the supervisor. When the supervisor runs in a container with the host Docker socket, mount the room directory at the same absolute path the daemon sees. The daemon uses that path for read-only bind mounts into game containers. The supervisor needs Docker access. The panel and game containers do not use the Docker socket.

```sh
export CS16_ROOMS_DIR=/var/lib/cs16/rooms
export CS16_ROOM_IMAGE=cs16-room:local
export CS16_ADVERTISE_IP=127.0.0.1
python3 runtime/supervisor.py
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `CS16_ROOMS_DIR` | required | Shared storage for room intent, commands, maps and telemetry |
| `CS16_ROOM_IMAGE` | `cs16-room:local` | Linux i386 room image |
| `CS16_HTTP_BIND` | `127.0.0.1` | Host TCP bind address for room web endpoints |
| `CS16_UDP_BIND` | `0.0.0.0` | Host UDP bind address for WebRTC |
| `CS16_ADVERTISE_IP` | Docker's ICE candidates | Address advertised to browser ICE clients. Set the reachable host IP for the browser's network. |
| `CS16_DOCKER_NETWORK` | Docker bridge | Existing gateway network. A room joins it as `cs16-room-<port>`. |
| `CS16_IDLE_SECONDS` | `600` | Stop a room after this many seconds without a connected human. `0` disables idle stop. |
| `CS16_START_TIMEOUT` | `45` | Seconds without a valid engine snapshot before recovering the room |
| `CS16_ROOM_MEMORY`, `CS16_ROOM_CPUS` | `768m`, `1.0` | Per-room Docker resource limits |
| `CS16_FIRST_PORT` | optional | Primary room's port, shared with the panel |
| `CS16_PRIMARY_ROTATION` | optional | Comma-separated mapcycle for the primary Classic room. Set `de_dust2,de_dust` to retain the previous rotation at 30 minutes per map. |

For a room at port 28000, the host TCP port forwards to the room's HTTP/WebSocket listener at 27016. A gateway on `CS16_DOCKER_NETWORK` can reach `cs16-room-28000:27016`. The host UDP port 28000 forwards to UDP port 28000 in the room. Open the configured UDP slots at the host firewall and forward WebSocket upgrades through the gateway. TLS and frontend asset serving are gateway responsibilities.

The supervisor assigns each engine connection a cryptographically random ID and sends live connections and AMXX acknowledgements to the panel over `.game-auth.sock`. Keep the shared room directory and socket private to the service UID. A browser exchanges a one-use engine ticket for a private live role signal tied to that connection. A room or platform owner can assign the AMXX flags for maps, kicks, slay, voting and access to the menu. A player with those flags can use `/admin`, `amxmodmenu` and `amx_restart`.

Permissions and their revisions live in the panel process. AMXX applies queued grants and revocations at round boundaries. The supervisor renews the currently confirmed grant over the private connection roughly twice a second. Each connected Goldroom browser receives a reliable boundary message and reads the combined room and role state once for that sequence. AMXX clears the flags and closes outstanding menus when a grant is revoked or its three-second lease expires. Reconnecting starts with ordinary rights. The current engine keeps reserved admin names until the room process stops, including across map changes.

### Files owned by the backend

- `<id>/desired.json` contains `running`, `map`, lowercase `mode`, and `port`. Optional fields are `wakeAt`, `mapChangeAt`, `maxPlayers` (4–32, default 16), `autoBots` (default `false`), `botDifficulty` (default `easy`), `voiceEnabled` (default `false`), `settings`, and `password`. The dedicated engine raises legacy limits of two or three to four without rewriting the saved intent. Use atomic replacement. Settings keys are `startMoney`, `freezeTime`, `gravity`, `friendlyFire`, and `private`. A private room requires a URL-safe engine password. Keep the shared directory private and restrict `desired.json` to the service UID.
- Each Play request that needs to start the room sets `running=true` with a fresh `wakeAt`, such as a UUID or timestamp. The idle marker persists the expired token across supervisor restarts. Editing parameters without refreshing the token leaves a dormant room off. An explicit `running=false` clears the marker.
- `<id>/maps/<name>.bsp` contains an uploaded GoldSrc BSP v30. Publish files atomically, then set `desired.map` and a fresh `mapChangeAt` UUID to select one, including when reselecting a map after automatic rotation. The room validates the BSP header and lump bounds and stages it in isolation. Uploads are installed when the room next starts or selects that custom map. The client must receive the same BSP via the asset gateway. Maps requiring extra WADs, models or sounds need those resources in the game and client installations. YaPB requires a navigation graph for the selected BSP.
- `desired.json` stores room mod intent in `modState`. `modsRestartAt` requests a new game process. Rooms from previous versions keep their selected mode and `mods.roundHud` setting. Their first mod update records the versioned state.
- Write newline-terminated commands to the `commands` FIFO using nonblocking open. Poll `state.json` for readiness first. The panel prefixes kicks and manual bot additions with `next_round <instanceId> <map>` so the runtime can queue them for the observed instance and map. The local FIFO also accepts immediate operations such as `changelevel de_dust2`, `sv_restart 1`, `kick #123` for humans, `bot_add`, `bot_add ct`, `bot_add t`, `bot_kick #123` for one bot, `bot_kick` for all bots, `status`, `stats`, `version`, `meta list`, `amxx plugins`, and `amxx modules`. Supported cvars include `mp_startmoney`, `mp_freezetime`, `sv_gravity`, `mp_friendlyfire`, and `sv_password`. The runtime validates commands before passing them to Xash stdin. Network RCON is disabled.

### Files published by the runtime

- `state.json` is an atomic snapshot with `online`, `map`, `mode`, `maxPlayers`, `players`, and `settings`. A live snapshot includes `instanceId`, `waitingForOpponents`, `appliedMapChangeAt`, `voiceEnabled`, and `pendingActions`. Players carry numeric engine user IDs for kicks, display names, teams (`T`, `CT`, `SPEC`, `UNASSIGNED`), ping in milliseconds and a `bot` flag. Startup waits for engine telemetry. During play, the supervisor applies map and mode intent at the authenticated round boundary. It can also act while the room waits for opponents. A mode change restarts the isolated instance. A stock map change issues one live `changelevel`. Room capacity changes while existing human connections keep their slots.
- Live `bots` telemetry includes the applied `auto` switch, `heldSlots` after individual kicks, and a `status` of `ready`, `missing_graph` or `unavailable`. Auto-fill accounts for spectators and players choosing a team. After a panel kick, that slot stays open for people until the map changes, the room restarts, or auto-fill is toggled off and back on. Turning auto-fill off clears the automatic quota and allows manual additions. Xash can replace a bot at the actual slot limit with either setting. The image includes a pinned graph for the exact `de_dust2x2` BSP from the map catalogue. An uploaded BSP that differs from its stock counterpart requires its own compatible graph.
- `console.log` is a live engine log. The runtime redacts configured room passwords and keeps one rotated file, `console.log.1`, at about 4 MiB each.
- `events.ndjson` is append-only. Events have `type`, `ts` (ISO UTC, also emitted as `at`), `roomId`, `matchId`, `map` and `mode`. Kill records carry killer/victim names and IDs, weapon, headshot and bot flags. Events also cover player joins/leaves, round starts/ends, match starts/ends, GunGame progression and Zombie infection. The Bun backend owns aggregation and history retention.

### Modes

- **Classic** keeps the standard Counter-Strike rules.
- **Deathmatch** adds rifle/pistol loadouts and respawns dead team players after 1.5 seconds. The stock game still governs round boundaries.
- **GunGame** advances a ten-weapon ladder after enemy kills with the current weapon. Players respawn after death. A knife kill at the final level ends the match and resets the ladder.
- **Zombie** starts infection with at least two alive players. One player becomes a T with 200 HP and a knife. Humans use the CT team. Zombie knife hits convert humans. The infection wins when all surviving humans have converted.

### AMXX plugins

- `mod-catalog.json` describes the game modes and the AMXX binaries supplied by the room image. Stock plugins used for Goldroom authentication, management and rotation have per-plugin protection reasons. Switchable plugins include Round HUD, Damage HUD, chat, voting, time-left and statistics.
- Use `GET /api/rooms/:id/mods` for the inventory and available actions. Use `POST /api/rooms/:id/mods` with `{mod, action}` to install, enable, disable or uninstall an entry. Plugins are installed disabled. Selecting a mode restarts the room and disabling or uninstalling the selected optional mode restores Classic.
- The platform owner can send one 32-bit `.amxx` file of up to 1 MiB as multipart field `file` to `POST /api/rooms/:id/mods/upload`. Each room can hold up to 16 uploads. The panel checks the file name and AMXX container header and stores the bytes in the room's `mod-packages` directory. Only the game process loads bytecode. Disabling an upload keeps its package. Uninstalling removes it.
- Changes to the loaded plugin set restart the room at the round boundary or while it waits for opponents. `POST /api/rooms/:id/mods/restart` requests an immediate full restart. The existing `/restart` endpoint restarts a round. The runtime exposes the staged configuration and the AMXX plugin statuses in `state.json` under `modRuntime`. The API returns load failures through `runtimeError` on the affected entries.
- Upgrade the panel, supervisor and room image together so that the API can observe the AMXX inventory. The game container sees a read-only mount of the staged launch files and uses its own writable game directories.

## Local checks

```sh
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=runtime python3 -m unittest discover -s runtime/tests -v
sh -n runtime/fetch-deps.sh
sh -n runtime/room-entrypoint.sh
```

The room image can be exercised with a temporary `CS16_ROOMS_DIR`, an unused port, and `desired.json` such as `{"running":true,"map":"de_dust2","mode":"classic","port":28000,"wakeAt":1}`. Once `state.json` reports online, write `bot_add ct` and `bot_add t` to the FIFO. Check that the observed roster and logs change, then set `running=false`. Separate rooms can start with the same map on different ports.
