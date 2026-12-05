#!/bin/sh
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The client engine bundled by xash3d-fwgs@1.0.0 uses this menu ABI.
xash_rev=eeca965b5d65d8b43d15096cac7fa5803559713b
curl -fsSL --retry 3 "https://codeload.github.com/FWGS/xash3d-fwgs/tar.gz/$xash_rev" -o "$work/xash.tar.gz"
printf '%s  %s\n' 5e601bc4557152529774cb2894cc31dcf1be33dbe89732e95eb05e8abcfe69ce "$work/xash.tar.gz" | shasum -a 256 -c
mkdir "$work/xash"
tar -xzf "$work/xash.tar.gz" --strip-components=1 -C "$work/xash"

docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" -v "$here:/source:ro" -v "$work:/build" \
  emscripten/emsdk@sha256:520088b81877b610389dfd4cf7fb8c69f3ae41a611b0f80e222f57dafd930973 \
  emcc -Oz -Wall -Wextra -Werror -sSIDE_MODULE=2 \
  -I/build/xash/common -I/build/xash/engine -I/build/xash/public \
  /source/goldroom-ui.c -o /build/goldroom-ui.wasm
install -m 644 "$work/goldroom-ui.wasm" "$here/goldroom-ui.wasm"
