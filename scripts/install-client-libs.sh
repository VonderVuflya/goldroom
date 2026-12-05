#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo 'Usage: install-client-libs.sh UPSTREAM_PUBLIC_ASSETS DESTINATION' >&2
  exit 2
fi

upstream=$1
destination=$2
mkdir -p "$destination"

install_lib() {
  stem=$1
  extension=$2
  set -- "$upstream/$stem-"*."$extension"
  if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
    echo "Expected one upstream $stem.$extension module in $upstream" >&2
    exit 1
  fi
  cp "$1" "$destination/$stem.$extension"
}

install_lib client_emscripten_wasm32 wasm
install_lib cs_emscripten_wasm32 so
