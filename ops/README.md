# CS 1.6 staging

Run the platform on a Docker host that can execute `linux/386` containers. The build uses Docker Compose v2 with BuildKit, Python 3.9 or later, curl and OpenSSL. On macOS, install Bun 1.4 and use a local Docker runtime with `host.docker.internal` support. OrbStack is the tested Mac runtime.

```bash
ops/prepare.sh
ops/stack.sh up
```

Open `http://localhost:38080` and sign in as `admin`. The launcher prints the path to the generated password file. The first sign-in uses the password from that file. Keep the launcher running during testing. Stop it with Ctrl+C, then run `ops/stack.sh down` to remove this project's Compose containers and network. `down` keeps the SQLite and room state.

`prepare.sh` verifies the stock client BSPs against the server BSPs from the pinned release image, builds the shared asset index, compiles the corrected Xash3D server and creates the room image. It can build the patched Metamod from pinned source. To reproduce an existing server's verified Metamod binary, give `ops/fetch-plugins.sh` an SSH host and container name before running `prepare.sh`. It uses a read-only release-file allowlist. AMX Mod X and YaPB are sourced from checksum-verified releases with a blank room admin file. The extracted archive, artifacts and development state live under the ignored `ops/.local` path by default.

## Runtime and gateway

- On Linux the panel and gateway run in Compose. The launcher runs the room supervisor and asset indexer on the Docker host. The Bun container and Python supervisor share the Linux host's room files and command FIFOs.
- On macOS, the launcher serves the compiled panel via native Bun and connects the Compose gateway to `host.docker.internal`. Bun and the supervisor share the macOS FIFO. The engine still runs in i386 Docker rooms.
- The gateway serves the static game client at `/game/<port>/` with subpath-aware assets and signaling. The HTML, manifest and stock hash blobs are shared across rooms. Uploaded maps are indexed within the room. Asset blobs are served with byte ranges and the browser cache is scoped to the game origin.
- The gateway proxies each room's WebSocket using the private Docker alias `cs16-room-<port>`. WebRTC uses the room's published UDP port directly. Local TCP and UDP are loopback-only by default.
- Use a separate project, state directory, room port window and gateway port for another stack. Run preparation against its own artifacts or use an existing prepared stock store. For an update, stop the affected staging stack before refreshing its artifacts and restart it so the gateway sees the new mount.

## Configuration

| Variable | Local default or use |
| --- | --- |
| `CS16_PROJECT` | `cs16-staging`. Names the Compose project, private network and derived room image. |
| `CS16_STATE`, `CS16_ARTIFACTS` | Absolute directories. Separate persistent panel/room data from prepared assets. |
| `CS16_OWNER_NAME`, `CS16_OWNER_PASSWORD_FILE` | Seed the owner and first room. Supply a protected raw password file for persistent environments. Changing the bootstrap file leaves the password of an existing owner intact. |
| `CS16_ORIGIN`, `CS16_GAME_ORIGIN` | Admin and game origins. The game origin defaults to the admin origin, and all Play and invite links for a stack use the same game origin. |
| `CS16_LEGACY_GAME_HOST` | Optional hostname whose `/` proxies to the on-demand default room endpoint. |
| `CS16_GATEWAY_PORT`, `CS16_LOCAL_PANEL_PORT` | Host ports `38080` and macOS-only `38081`. |
| `CS16_FIRST_PORT`, `CS16_ROOM_LIMIT` | Base `28000`, four rooms. Use contiguous ports within `28000`–`28999`. |
| `CS16_ADVERTISE_IP`, `CS16_UDP_BIND` | Loopback for staging. For remote clients use a reachable advertised IP and a bind address and firewall that allow UDP for the assigned room ports. |
| `CS16_IDLE_SECONDS` | Engine shutdown delay after the last human leaves or loading activity stops. The runtime default is 600 seconds. |
| `CS16_OPEN_HOSTING` | Set to `1` when authenticated users should be allowed to create rooms. The default permits the seeded platform owner. |

For infrastructure-managed Linux, start the Compose services with the same environment and run `ops/stack.sh supervise` as the dedicated state owner under a process manager. The gateway should be the only Compose service accessible through the TLS reverse proxy. Preserve the existing game and admin origins, use a separate state directory for the new platform, and keep the previous service artifacts and route configuration ready until the new flow is verified. Protect invitation tokens in access logs at the outer proxy as well as the gateway.

The panel accepts GoldSrc BSP uploads. A map that needs external WADs, models or other resources must have those resources available to the client and the engine. A valid BSP header alone establishes neither complete dependencies nor playability. YaPB uses installed navigation graphs. A map without a graph can still run for humans. The stage uses the existing Counter-Strike client and verified release assets. Engine binaries and game files are fetched at build time or staged locally, with no generated asset store tracked in Git.
