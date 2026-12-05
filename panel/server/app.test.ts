import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
let proc: ReturnType<typeof Bun.spawn>,
  base: string,
  session = '',
  playerSession = '',
  id = '';
const tmp = mkdtempSync(join(tmpdir(), 'cs16-platform-test-'));
async function api(path: string, method = 'GET', b?: unknown, auth = session) {
  return fetch(base + path, {
    method,
    headers: { Origin: base, Cookie: auth, 'Content-Type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
    redirect: 'manual',
  });
}
beforeAll(async () => {
  mkdirSync(join(tmp, 'db'));
  const ownerPassword = 'test-password-only';
  writeFileSync(join(tmp, 'owner'), ownerPassword);
  const legacy = new Database(join(tmp, 'db', 'platform.sqlite'));
  legacy.run('CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE NOT NULL,hash TEXT NOT NULL)');
  legacy.run('INSERT INTO users VALUES(?,?,?)', ['legacy-vonder', 'vonder', await Bun.password.hash(ownerPassword)]);
  legacy.close();
  const probe = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: { data() {} },
  });
  const port = String(probe.port);
  probe.stop(true);
  base = 'http://127.0.0.1:' + port;
  proc = Bun.spawn([process.execPath, 'run', join(import.meta.dir, 'app.ts')], {
    stdout: 'ignore',
    stderr: 'inherit',
    env: {
      ...process.env,
      PORT: port,
      CS16_BIND: '127.0.0.1',
      CS16_ORIGIN: base,
      CS16_OWNER_NAME: 'vonder',
      CS16_OWNER_PASSWORD_FILE: join(tmp, 'owner'),
      CS16_PLAY_URL: base + '/game/{port}/?map={map}',
      CS16_ROOMS_DIR: join(tmp, 'rooms'),
      CS16_DATA_DIR: join(tmp, 'db'),
    },
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(base + '/health')
        .then((r) => r.ok)
        .catch(() => false)
    )
      return;
    await Bun.sleep(50);
  }
  throw Error('API did not start');
});
afterAll(async () => {
  proc?.kill();
  await proc?.exited;
  rmSync(tmp, { recursive: true, force: true });
});
test('only the platform owner creates accounts and their login survives nickname updates', async () => {
  expect((await api('/api/rooms')).status).toBe(401);
  expect((await api('/api/register', 'POST', {
    name: 'other', password: 'other-test-pass',
  })).status).toBe(404);
  const a = await api('/api/login', 'POST', {
    name: 'vonder',
    password: 'test-password-only',
  });
  expect(a.status).toBe(200);
  expect((await a.json()).user).toEqual({ id: 'legacy-vonder', name: 'vonder', nickname: 'vonder', owner: true, gameAdmin: true });
  session = a.headers.get('set-cookie')!.split(';')[0];
  const change = await api('/api/me', 'PATCH', { nickname: 'vonder in game' });
  expect((await change.json()).user.nickname).toBe('vonder in game');
  expect((await api('/api/login', 'POST', { name: 'vonder', password: 'test-password-only' })).status).toBe(200);
  const r = await api('/api/rooms', 'POST', {
    name: 'Test room',
    mode: 'Classic',
    map: 'de_dust2',
  });
  expect(r.status).toBe(201);
  expect((await r.json()).room.name).toBe('Test room');
  id = (await (await api('/api/rooms')).json()).rooms[0].id;
  const created = await api('/api/users', 'POST', {
    name: 'other',
    password: 'other-test-pass',
  });
  expect(created.status).toBe(201);
  expect(created.headers.get('set-cookie')).toBeNull();
  const stranger = await api('/api/login', 'POST', {
    name: 'other',
    password: 'other-test-pass',
  });
  playerSession = stranger.headers.get('set-cookie')!.split(';')[0];
  expect((await api('/api/users', 'GET', undefined, playerSession)).status).toBe(403);
  expect((await api('/api/users', 'POST', {
    name: 'third', password: 'third-test-pass',
  }, playerSession)).status).toBe(403);
  expect(
    (
      await api(
        '/api/rooms/' + id + '/console',
        'GET',
        undefined,
        playerSession,
      )
    ).status,
  ).toBe(404);
});
test('one-use tickets bind a live player to an account and follow grants and session expiry', async () => {
  const path = '/api/rooms/' + id + '/play';
  const state = join(tmp, 'rooms', id, 'state.json');
  const instance = 'instance-one';
  writeFileSync(state, JSON.stringify({ online: true, map: 'de_dust2', instanceId: instance }));
  const redirect = await api(path, 'GET', undefined, playerSession);
  expect(redirect.status).toBe(302);
  const url = new URL(redirect.headers.get('location')!);
  expect(url.searchParams.has('auth')).toBe(false);
  const code = new URLSearchParams(url.hash.slice(1)).get('auth');
  const game = '/public/game/' + url.pathname.split('/')[2];
  const activation = await api(game + '/activate', 'POST', { code }, '');
  expect(activation.status).toBe(200);
  const { id: accountId, nickname } = await activation.json();
  expect(nickname).toBe('other');
  expect((await api(game + '/activate', 'POST', { code }, '')).status).toBe(401);
  expect((await api(game + '/ticket', 'POST', undefined, playerSession)).status).toBe(401);
  const setCookie = activation.headers.get('set-cookie')!;
  expect(setCookie).toContain('HttpOnly; SameSite=Strict;');
  const gameCookie = setCookie.split(';')[0];
  expect((await api(game + '/ticket', 'POST', { id: 'legacy-vonder' }, gameCookie)).status).toBe(401);
  const ticket = await api(game + '/ticket', 'POST', { id: accountId }, gameCookie);
  expect(ticket.status).toBe(200);
  const { ticket: secret } = await ticket.json();
  const digest = createHash('sha256').update(secret).digest('hex');
  const sync = async (action: string, instanceId = instance, room = id) => {
    const res = await fetch('http://localhost/' + action, {
      unix: join(tmp, 'rooms', '.game-auth.sock'),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, instance: instanceId, digests: [digest] }),
    });
    expect(res.status).toBe(200);
    return (await res.json()).roles;
  };
  expect(await sync('roles')).toEqual([null]);
  expect(await sync('claim', 'wrong-instance')).toEqual([null]);
  expect(await sync('claim', instance, 'wrong-room')).toEqual([null]);
  expect(await sync('claim')).toEqual([false]);
  expect(await sync('claim')).toEqual([null]);
  expect(await sync('roles')).toEqual([false]);
  const { user } = await (await api('/api/me', 'GET', undefined, playerSession)).json();
  const permissions = '/api/users/' + user.id + '/game-admin';
  expect((await api(permissions, 'PUT', { gameAdmin: true }, playerSession)).status).toBe(403);
  expect((await api(permissions, 'PUT', { gameAdmin: true })).status).toBe(200);
  expect(await sync('roles')).toEqual([true]);
  expect((await api(permissions, 'PUT', { gameAdmin: false })).status).toBe(200);
  expect(await sync('roles')).toEqual([false]);
  expect((await api('/api/logout', 'POST', undefined, playerSession)).status).toBe(200);
  expect(await sync('roles')).toEqual([null]);
  expect((await api(game + '/ticket', 'POST', { id: accountId }, gameCookie)).status).toBe(401);
  const publicLink = await api('/public/play', 'GET', undefined, '');
  expect(publicLink.headers.get('location')).not.toContain('auth=');
});
test('settings persistence, modes and invitations', async () => {
  const url = '/api/rooms/' + id;
  expect(
    (
      await api(url + '/settings', 'POST', {
        startMoney: 800,
        gravity: 500,
        freezeTime: 2,
        friendlyFire: true,
        private: true,
        password: 'test-room-only',
      })
    ).status,
  ).toBe(200);
  expect((await api(url + '/mode', 'POST', { mode: 'GunGame' })).ok).toBe(true);
  const d = JSON.parse(
    readFileSync(join(tmp, 'rooms', id, 'desired.json'), 'utf8'),
  );
  expect(d.mode).toBe('gungame');
  expect(d.settings.gravity).toBe(500);
  const view = await (await api(url)).text();
  expect(view).not.toContain('test-room-only');
  const invite = (await (await api(url + '/invite', 'POST')).json()).url;
  writeFileSync(join(tmp, 'rooms', id, 'state.json'), JSON.stringify({ online: false }));
  expect((await fetch(invite, { redirect: 'manual' })).status).toBe(200);
  writeFileSync(
    join(tmp, 'rooms', id, 'state.json'),
    JSON.stringify({ online: true, map: 'de_dust2' }),
  );
  const joined = await fetch(invite, { redirect: 'manual' });
  expect(joined.status).toBe(302);
  expect(joined.headers.get('location')).toContain('#password=');
  await api(url + '/invite', 'POST');
  expect((await fetch(invite)).status).toBe(404);
  expect((await api(url + '/kick', 'POST', { id: 1 })).status).toBe(409);
  expect((await api(url + '/map', 'POST', { map: 'fake' })).status).toBe(400);
});
test('records are ingested once across repeated reads', async () => {
  writeFileSync(
    join(tmp, 'rooms', id, 'events.ndjson'),
    JSON.stringify({ type: 'kill', killer: 'CT1', victim: 'T1' }) +
      '\n' +
      JSON.stringify({ type: 'match_end', winner: 'CT', map: 'de_dust2' }) +
      '\n',
  );
  for (let i = 0; i < 2; i++) {
    const res = await (await api('/api/rooms/' + id)).json();
    expect(res.leaders[0].kills).toBe(1);
    expect(res.history.length).toBe(1);
  }
});
test('rejects cross-origin updates', async () => {
  const res = await fetch(base + '/api/logout', {
    method: 'POST',
    headers: { Origin: 'https://invalid.example', Cookie: session },
  });
  expect(res.status).toBe(403);
});
test('console streams duplicate lines with unique cursors and removes credential commands', async () => {
  writeFileSync(
    join(tmp, 'rooms', id, 'console.log'),
    'server ready\nserver ready\nsetinfo _pw private-test-value\nround begins\n',
  );
  const stop = new AbortController();
  try {
    const res = await fetch(base + '/api/rooms/' + id + '/console', {
      headers: { Cookie: session },
      signal: stop.signal,
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    let output = '';
    while (!output.includes('round begins')) {
      const part = await reader.read();
      if (part.done) break;
      output += new TextDecoder().decode(part.value);
    }
    expect(output.match(/data: server ready/g)?.length).toBe(2);
    expect(output).not.toContain('private-test-value');
    const ids = [...output.matchAll(/^id: (.+)$/gm)].map((x) => x[1]);
    expect(new Set(ids).size).toBe(3);
  } finally {
    stop.abort();
  }
});
test('publishes a validated map atomically and refuses an overwrite', async () => {
  const lump = Buffer.from('{\n"classname" "worldspawn"\n}\0');
  const bsp = Buffer.alloc(124 + lump.length);
  bsp.writeInt32LE(30, 0);
  bsp.writeInt32LE(124, 4);
  bsp.writeInt32LE(lump.length, 8);
  lump.copy(bsp, 124);
  async function upload(name: string, bytes: Buffer) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), name);
    return fetch(base + '/api/rooms/' + id + '/maps', {
      method: 'POST',
      headers: { Origin: base, Cookie: session },
      body: form,
    });
  }
  expect((await upload('broken.bsp', Buffer.alloc(17))).status).toBe(400);
  expect((await upload('de_new.bsp', bsp)).status).toBe(201);
  expect((await upload('de_new.bsp', bsp)).status).toBe(409);
  const view = await (await api('/api/rooms/' + id)).json();
  expect(view.maps).toContain('de_new');
  expect((await fetch(base + '/public/play')).status).toBe(403);
});
