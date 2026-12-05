#!/bin/sh
set -eu

install_dependencies() {
    # Freeze package resolution alongside the pinned Go builder image.
    rm -f /etc/apt/sources.list.d/debian.sources
    printf '%s\n' \
        'deb https://snapshot.debian.org/archive/debian/20250630T000000Z/ bookworm main' \
        'deb https://snapshot.debian.org/archive/debian/20250630T000000Z/ bookworm-updates main' \
        'deb https://snapshot.debian.org/archive/debian-security/20250630T000000Z/ bookworm-security main' \
        > /etc/apt/sources.list
    apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=3 update
    apt-get install -y --no-install-recommends gcc-multilib g++-multilib python3
    rm -rf /var/lib/apt/lists/*
}

fetch_archive() {
    archive=$(mktemp)
    curl --fail --silent --show-error --location --retry 3 "$1" --output "$archive"
    printf '%s  %s\n' "$2" "$archive" | sha256sum --check
    mkdir -p "$3"
    tar -xzf "$archive" --strip-components=1 -C "$3"
    rm "$archive"
}

compile() {
    xash_rev=d3bc7fabeea8586f38a501b4cc6233fa0545f5f0
    wrapper_rev=90b4aa816099db3c45cfa01dd8246f12473bce22
    backtrace_rev=793921876c981ce49759114d7bb89bb89b2d3a2d

    git init -q xash
    git -C xash fetch -q --depth=1 https://github.com/FWGS/xash3d-fwgs.git "$xash_rev"
    git -C xash checkout -qb go FETCH_HEAD
    test "$(git -C xash rev-parse HEAD)" = "$xash_rev"
    test "$(git -C xash rev-parse HEAD:3rdparty/libbacktrace/libbacktrace)" = "$backtrace_rev"

    fetch_archive "https://codeload.github.com/ianlancetaylor/libbacktrace/tar.gz/$backtrace_rev" \
        858b1225351052234f7e71f0f36622fc9ad33aac947db7816d0b443ae0dd33ce \
        xash/3rdparty/libbacktrace/libbacktrace
    fetch_archive "https://codeload.github.com/kzzalews/goxash3d-fwgs/tar.gz/$wrapper_rev" \
        f41225131a0901af9d24b8855853e759137293e8ac07fa67b038b921461b441d goxash

    git -C xash apply ../engine/net-send-ownership.patch
    git -C xash apply ../engine/bot-displacement.patch
    git -C xash apply ../engine/live-player-limit.patch
    python3 engine/check-send-ownership.py xash/engine/common/net_ws.c /tmp/net-send-under-test.inc
    gcc -m32 -I/tmp engine/test-send-ownership.c -o /tmp/test-send-ownership
    /tmp/test-send-ownership
    export SOURCE_DATE_EPOCH=$(git -C xash show -s --format=%ct HEAD)
    export PYTHONHASHSEED=0
    (
        cd xash
        ./waf configure -T release -d --enable-lto --enable-openmp
        ./waf build -j4
    )

    cp xash/build/engine/libxash.a xash/build/public/libbuild_vcs.a \
        xash/build/public/libpublic.a xash/build/3rdparty/libbacktrace/libbacktrace.a goxash/pkg/
    go mod edit -replace github.com/yohimik/goxash3d-fwgs=./goxash

    mkdir -p /out
    GOOS=linux GOARCH=386 GO386=sse2 CGO_ENABLED=1 CC='gcc -m32 -D__i386__' \
        CGO_CFLAGS='-fopenmp -m32' CGO_LDFLAGS='-fopenmp -m32' GOTOOLCHAIN=local \
        go build -mod=readonly -trimpath -buildvcs=false -o /out/xash ./src/server
    install -m755 xash/build/filesystem/filesystem_stdio.so /out/filesystem_stdio.so
}

case "$1" in
    install-dependencies) install_dependencies ;;
    compile) compile ;;
    *) exit 2 ;;
esac
