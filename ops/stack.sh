#!/usr/bin/env bash
set -euo pipefail

ops=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo=$(dirname -- "$ops")
custom_password_file=${CS16_OWNER_PASSWORD_FILE:-}
runtime_pid= assets_pid= panel_pid= panel_copy= panel_dist=
export CS16_PROJECT=${CS16_PROJECT:-cs16-staging}
export CS16_ARTIFACTS=${CS16_ARTIFACTS:-$ops/.local/artifacts}
export CS16_STATE=${CS16_STATE:-$ops/.local/state}
export CS16_UID=${CS16_UID:-$(id -u)} CS16_GID=${CS16_GID:-$(id -g)}
export CS16_OWNER_PASSWORD_FILE=${CS16_OWNER_PASSWORD_FILE:-$CS16_STATE/owner-password}
export CS16_GATEWAY_PORT=${CS16_GATEWAY_PORT:-38080}
export CS16_ORIGIN=${CS16_ORIGIN:-http://localhost:$CS16_GATEWAY_PORT}
export CS16_GAME_ORIGIN=${CS16_GAME_ORIGIN:-$CS16_ORIGIN}
export CS16_OWNER_NAME=${CS16_OWNER_NAME:-admin}
export CS16_FIRST_PORT=${CS16_FIRST_PORT:-28000}
export CS16_ROOM_LIMIT=${CS16_ROOM_LIMIT:-4}
export CS16_ROOM_IMAGE=${CS16_ROOM_IMAGE:-$CS16_PROJECT-room:local}
export CS16_UDP_BIND=${CS16_UDP_BIND:-127.0.0.1}
export CS16_ADVERTISE_IP=${CS16_ADVERTISE_IP:-127.0.0.1}
export CS16_ROOMS_DIR=$CS16_STATE/rooms
export CS16_DOCKER_NETWORK=$CS16_PROJECT-net

[[ $CS16_PROJECT =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Invalid CS16_PROJECT' >&2; exit 2; }
if [[ ! $CS16_FIRST_PORT =~ ^28[0-9]{3}$ || ! $CS16_ROOM_LIMIT =~ ^[1-9][0-9]?$ ]] ||
   (( CS16_ROOM_LIMIT > 64 || CS16_FIRST_PORT + CS16_ROOM_LIMIT > 29000 )); then
    echo 'Choose 1–64 contiguous room ports within 28000–28999.' >&2
    exit 2
fi
for path in "$CS16_ARTIFACTS" "$CS16_STATE" "$CS16_OWNER_PASSWORD_FILE"; do
    [[ $path = /* && $path != *:* && $path != *,* ]] || { echo 'Use absolute paths without commas or colons.' >&2; exit 2; }
done

compose() {
    docker compose -f "$ops/compose.yml" "$@"
}

check_artifacts() {
    if [[ ! -s $CS16_ARTIFACTS/stock-maps.txt || ! -s $CS16_ARTIFACTS/game-assets/manifest.json ]]; then
        echo 'Run ops/prepare.sh before starting the platform.' >&2
        return 1
    fi
}

prepare_state() {
    check_artifacts
    mkdir -p -m 700 "$CS16_STATE" "$CS16_STATE/panel" "$CS16_ROOMS_DIR"
    mkdir -p -m 755 "$CS16_STATE/room-assets"
    if [[ ! -s $CS16_OWNER_PASSWORD_FILE ]]; then
        if [[ -n "$custom_password_file" ]]; then
            echo 'The configured owner password file must exist and be readable.' >&2
            return 1
        fi
        (umask 077; set -o noclobber; openssl rand -hex 18 >"$CS16_OWNER_PASSWORD_FILE")
    fi
}

start_native_panel() {
    local port=${CS16_LOCAL_PANEL_PORT:-38081}
    command -v bun >/dev/null || { echo 'Install Bun 1.4 before running the Mac staging panel.' >&2; return 1; }
    if curl -sS --max-time 2 -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null; then
        echo "The local panel port $port is already serving HTTP." >&2
        return 1
    fi
    compose build panel
    panel_copy=$(docker create "$CS16_PROJECT-panel:local")
    panel_dist=$(mktemp -d "$CS16_STATE/.web.XXXXXX")
    docker cp "$panel_copy:/app/panel/web/dist/." "$panel_dist"
    docker rm "$panel_copy" >/dev/null
    panel_copy=
    env PORT="$port" CS16_BIND=127.0.0.1 CS16_DATA_DIR="$CS16_STATE/panel" \
        CS16_STOCK_MAPS="$CS16_ARTIFACTS/stock-maps.txt" CS16_WEB_DIR="$panel_dist" \
        CS16_ROOM_ASSETS_DIR="$CS16_STATE/room-assets" \
        CS16_PLAY_URL="$CS16_GAME_ORIGIN/game/{id}/" \
        bun run "$repo/panel/server/app.ts" &
    panel_pid=$!
    local attempt
    for ((attempt=0; attempt<30; attempt++)); do
        if [[ $(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/health" 2>/dev/null) = 204 ]]; then
            export CS16_PANEL_UPSTREAM="host.docker.internal:$port"
            compose up -d --build --no-deps --wait --wait-timeout 60 gateway
            return
        fi
        kill -0 "$panel_pid" 2>/dev/null || break
        sleep 1
    done
    echo 'The native staging panel failed its health check.' >&2
    return 1
}

start_panel() {
    prepare_state
    if [[ $(uname -s) = Darwin ]]; then
        start_native_panel
    else
        compose up -d --build --wait --wait-timeout 60
    fi
    printf 'Panel %s\nLocal owner password file %s\n' "$CS16_ORIGIN" "$CS16_OWNER_PASSWORD_FILE"
}

supervise() {
    check_artifacts
    docker image inspect "$CS16_ROOM_IMAGE" >/dev/null
    docker network inspect "$CS16_DOCKER_NETWORK" >/dev/null
    [[ -d $CS16_ROOMS_DIR && -d $CS16_STATE/room-assets ]]

    python3 -B "$repo/runtime/supervisor.py" &
    runtime_pid=$!
    python3 -B "$ops/sync-assets.py" "$CS16_ARTIFACTS/game-assets" "$CS16_ROOMS_DIR" "$CS16_STATE/room-assets" &
    assets_pid=$!
    while kill -0 "$runtime_pid" && kill -0 "$assets_pid" &&
          { [[ -z $panel_pid ]] || kill -0 "$panel_pid"; }; do sleep 1; done
    echo 'A CS16 platform process exited.' >&2
    return 1
}

cleanup() {
    local pid
    for pid in "$runtime_pid" "$assets_pid" "$panel_pid"; do
        if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; fi
    done
    for pid in "$runtime_pid" "$assets_pid" "$panel_pid"; do
        if [[ -n $pid ]]; then wait "$pid" 2>/dev/null || true; fi
    done
    if [[ -n $panel_copy ]]; then docker rm "$panel_copy" >/dev/null; fi
    if [[ -n $panel_dist ]]; then rm -rf -- "$panel_dist"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

case ${1:-} in
    up) start_panel; supervise ;;
    supervise) supervise ;;
    down) compose down ;;
    config) compose config ;;
    *) echo "Usage: $0 {up|supervise|down|config}" >&2; exit 2 ;;
esac
