# Game asset build

Generate the client asset store from the original ZIP or an extracted directory containing `valve/` and `cstrike/`.

```sh
python3 scripts/game-assets.py /path/to/gamefiles.zip src/client/public/game-assets
```

The store contains `manifest.json` and immutable `files/<sha256>` objects. Serve it at `game-assets/` relative to the game page. Serve the manifest without a stale cache and allow HTTP byte ranges on the objects. Managed rooms use `/game/<room UUID>/`. The client resolves the room endpoint and reads its current map from the server. The standalone client can still use `?map=...` when there is no managed room.

To prepare a room store that includes uploaded GoldSrc maps, use a flat directory of `.bsp` and optional `.res` files. Supply extra resources under `valve/` or `cstrike/` via `--custom-content` if the maps require them.

```sh
python3 scripts/game-assets.py /path/to/stock/game-assets /path/to/room/game-assets \
  --custom-maps /path/to/room/maps --default-map de_custom
```

The default Dockerfile target builds the patched native server and uses the pinned upstream archive and game modules. See [the engine build](../engine/README.md) to export the native files for room images. To build the browser client locally, extract the image's `/xashds/public/assets` directory, then run `sh scripts/install-client-libs.sh /path/to/extracted/assets src/client/src/client-libs`, `npm ci`, and `npm run build`. `npm test` covers the client and manifest generator.

The browser uses the Goldroom UI side module as Xash's game UI library. The module supplies Xash's interface callbacks and sends match state to the HTML client. The Counter-Strike team selector and AMX Mod X menus use the game client library. When changing the shim or upgrading Xash, regenerate the bundled module with `sh src/client/wasm/build.sh`, then build and check the browser client. The script pins the Xash headers and Emscripten image.

The browser build fetches the three CP1251 console fonts from the pinned FWGS xash-extras revision in `prepare-chat-fonts.mjs` and verifies their SHA-256 digests. The game uses these glyphs to show Cyrillic chat.
