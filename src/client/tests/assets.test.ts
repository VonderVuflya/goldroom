import assert from 'node:assert/strict';
import test from 'node:test';
import { getAssetPaths, getRoomUrls, parseManifest, readLiveRoom, roomChanged } from '../src/assets.ts';
import { downloadAsset, type AssetCache } from '../src/asset-transfer.ts';
import { chatCommand, readRoomPassword, sanitizePlayerName } from '../src/commands.ts';

const digest = '0'.repeat(64);
const asset = (path: string) => ({ path, sha256: digest, size: 2 });
const manifest = {
  version: 1,
  defaultMap: 'de_first',
  shared: [asset('valve/gfx.wad')],
  maps: {
    de_first: [asset('cstrike/maps/de_first.bsp')],
    de_second: [asset('cstrike/maps/de_second.bsp')],
  },
};

test('selects shared and requested map files only', () => {
  const parsed = parseManifest(manifest);
  assert.deepEqual(getAssetPaths(parsed, 'DE_SECOND').files.map((file) => file.path), [
    'valve/gfx.wad', 'cstrike/maps/de_second.bsp',
  ]);
  assert.equal(getAssetPaths(parsed, null).map, 'de_first');
  assert.throws(() => getAssetPaths(parsed, 'missing'), /missing/);
  assert.throws(() => parseManifest({ ...manifest, shared: [asset('cstrike/../test')] }));
});

test('preserves room path for assets and WebSocket without copying the query', () => {
  const room = getRoomUrls('https://localhost/game/sample/?map=de_second');
  assert.equal(room.assets.href, 'https://localhost/game/sample/game-assets/');
  assert.equal(room.websocket.href, 'wss://localhost/game/sample/websocket');
  assert.equal(room.state.href, 'https://localhost/game/sample/room-state.json');
  assert.equal(getRoomUrls('http://localhost/').websocket.href, 'ws://localhost/websocket');
});

test('only follows room state with a valid online map', () => {
  assert.deepEqual(readLiveRoom({ online: true, map: 'DE_SECOND' }), { map: 'de_second', instanceId: null });
  assert.equal(readLiveRoom({ online: false, map: 'de_first' }), null);
  assert.equal(readLiveRoom({ online: true, map: '../other-room' }), null);
  const previous = { map: 'de_first', instanceId: 'old-instance' };
  assert.equal(roomChanged(previous, { map: 'de_first', instanceId: 'new-instance' }), true);
  assert.equal(roomChanged(previous, { map: 'de_second', instanceId: null }), true);
  assert.equal(roomChanged(previous, { map: 'de_first', instanceId: null }), false);
});

test('only accepts console-safe password fragments and limits player names', () => {
  assert.equal(readRoomPassword('#password=Abc_123-z'), 'Abc_123-z');
  assert.throws(() => readRoomPassword('#password=abcd%22%3Bquit'), /Invalid room password/);
  assert.equal(readRoomPassword('#help'), null);
  assert.equal(sanitizePlayerName(' Vonder";\n\u0000\\ '), 'Vonder');
  assert.equal(sanitizePlayerName('";'), 'Player');
  assert.equal(sanitizePlayerName('я'.repeat(32)), 'я'.repeat(15));
});

function makeCache() {
  const entries = new Map<string, Uint8Array<ArrayBuffer>>();
  const cache: AssetCache = {
    async read(key) { return entries.get(key); },
    async write(key, value) { entries.set(key, value); },
    async remove(keys) { keys.forEach((key) => entries.delete(key)); },
  };
  return { entries, cache };
}

test('resumes an interrupted response across load attempts and verifies the cache', async () => {
  const { entries, cache } = makeCache();
  const bytes = new Uint8Array(600_000).map((_, index) => index % 251);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  const file = { path: 'cstrike/maps/de_first.bsp', size: bytes.length, sha256 };
  const url = new URL('http://localhost/asset');
  const ranges: (string | null)[] = [];
  const partial = 400_000;
  const interrupted: typeof fetch = async (_, options) => {
    ranges.push(new Headers(options?.headers).get('Range'));
    let first = true;
    return new Response(new ReadableStream({
      pull(controller) {
        if (first) {
          first = false;
          controller.enqueue(bytes.slice(0, partial));
        } else {
          controller.error(new TypeError('connection closed'));
        }
      },
    }));
  };
  await assert.rejects(downloadAsset(file, url, { cache, fetcher: interrupted, attempts: 1 }));

  const offsets: number[] = [];
  const resumed: typeof fetch = async (_, options) => {
    const range = new Headers(options?.headers).get('Range');
    ranges.push(range);
    const start = Number(range?.match(/^bytes=(\d+)-$/)?.[1]);
    assert.ok(start > 0 && start <= partial);
    return new Response(bytes.slice(start), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` },
    });
  };
  assert.deepEqual(await downloadAsset(file, url, { cache, fetcher: resumed, onBytes: (n) => offsets.push(n) }), bytes);
  assert.deepEqual(ranges, [null, 'bytes=262144-']);
  assert.equal(offsets[0], 262_144);
  assert.equal(offsets.at(-1), bytes.length);
  assert.equal(entries.size, 1);
  const noNetwork: typeof fetch = async () => assert.fail('cached asset made a network request');
  assert.deepEqual(await downloadAsset(file, url, { cache, fetcher: noNetwork }), bytes);
  for (const [key, value] of entries) entries.set(key, value.map((byte) => byte ^ 0xff));
  await assert.rejects(downloadAsset(file, url, {
    cache, attempts: 1, fetcher: async () => new Response(new Uint8Array(bytes.length)),
  }), /SHA-256/);
  assert.equal(entries.size, 0);
});

test('chat preserves Cyrillic and fits a single quoted GoldSrc argument', () => {
  assert.equal(chatCommand('Привет всем'), 'say "Привет всем"');
  assert.equal(chatCommand('  '), null);
  const command = chatCommand('а'.repeat(90))!;
  assert.equal(new TextEncoder().encode(command.slice(5, -1)).length, 124);
  assert.equal(chatCommand('a";quit'), 'say "a  quit"');
});
