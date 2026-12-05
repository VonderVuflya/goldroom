import { afterAll, beforeAll, expect, test } from 'bun:test';
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
const panelOrigin = 'https://control.example.test';
let proc: ReturnType<typeof Bun.spawn>,
  base: string,
  session = '',
  playerSession = '',
  id = '';
const tmp = mkdtempSync(join(tmpdir(), 'cs16-platform-test-'));
async function api(path: string, method = 'GET', b?: unknown, auth = session) {
  return fetch(base + path, {
    method,
    headers: { Origin: path.startsWith('/public/game/') ? base : panelOrigin, Cookie: auth, 'Content-Type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
    redirect: 'manual',
  });
}
beforeAll(async () => {
  mkdirSync(join(tmp, 'db'));
  const ownerPassword = 'test-password-only';
  writeFileSync(join(tmp, 'owner'), ownerPassword);
  writeFileSync(join(tmp, 'stock-maps'), 'de_dust2\nde_inferno\n');
  const legacy = new Database(join(tmp, 'db', 'platform.sqlite'));
  legacy.run('CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE NOT NULL,hash TEXT NOT NULL)');
  legacy.run('INSERT INTO users VALUES(?,?,?)', ['legacy-vonder', 'vonder', await Bun.password.hash(ownerPassword)]);
  legacy.run('CREATE TABLE game_admins(user TEXT PRIMARY KEY REFERENCES users(id))');
  legacy.run('INSERT INTO game_admins VALUES(?)', ['legacy-vonder']);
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
      CS16_ORIGIN: panelOrigin,
      CS16_OWNER_NAME: 'vonder',
      CS16_OWNER_PASSWORD_FILE: join(tmp, 'owner'),
      CS16_PLAY_URL: base + '/game/{port}/?map={map}',
      CS16_ROOMS_DIR: join(tmp, 'rooms'),
      CS16_DATA_DIR: join(tmp, 'db'),
      CS16_STOCK_MAPS: join(tmp, 'stock-maps'),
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
  expect((await a.json()).user).toEqual({ id: 'legacy-vonder', name: 'vonder', nickname: 'vonder', owner: true });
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
test('game rights follow a confirmed connection, including guests, and reject old requests', async () => {
  const state = join(tmp, 'rooms', id, 'state.json');
  const instance = 'instance-one';
  const guestId = 'a'.repeat(43), ownerId = 'b'.repeat(43), replacementId = 'c'.repeat(43);
  const writeState = (...ids: string[]) => writeFileSync(state, JSON.stringify({
    online: true, map: 'de_dust2', mode: 'classic', instanceId: instance, accessPassword: 'server-only',
    players: ids.map((connectionId, index) => ({ id: index + 1, name: 'same name', bot: false, connectionId })),
  }));
  writeState(guestId, ownerId);
  const redirect = await api('/api/rooms/' + id + '/play');
  expect(redirect.status).toBe(302);
  const url = new URL(redirect.headers.get('location')!);
  const code = new URLSearchParams(url.hash.slice(1)).get('auth');
  expect(url.pathname).toBe('/game/' + id + '/');
  expect(url.search).toBe('');
  const port = (await (await api('/public/rooms/' + id + '/endpoint')).json()).port;
  const legacy = await api('/game/' + port + '/?map=de_inferno');
  expect(legacy.headers.get('location')).toBe(url.pathname);
  expect((await api(url.pathname + '?map=de_inferno')).headers.get('location')).toBe(url.pathname);
  const game = '/public/game/' + port;
  const activation = await api(game + '/activate', 'POST', { code }, '');
  expect(activation.status).toBe(200);
  const { id: accountId, nickname } = await activation.json();
  expect(nickname).toBe('vonder in game');
  expect((await api(game + '/activate', 'POST', { code }, '')).status).toBe(401);
  const setCookie = activation.headers.get('set-cookie')!;
  expect(setCookie).toContain('HttpOnly; SameSite=Strict;');
  const gameCookie = setCookie.split(';')[0];
  expect((await api(game + '/ticket', 'POST', { id: 'incorrect' }, gameCookie)).status).toBe(401);
  const issue = async (id: string | null, cookie = '') => {
    const response = await api(game + '/ticket', 'POST', { id }, cookie);
    expect(response.status).toBe(200);
    return await response.json();
  };
  const guest = await issue(null);
  const owner = await issue(accountId, gameCookie);
  const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
  const role = async (roleToken: string) => (await (await api(game + '/role', 'POST', { token: roleToken }, '')).json()).gameAdmin;
  const roundState = (token: string, round: number) => api(game + '/round-state', 'POST', { token, round }, '');
  type Connection = { id: string; ticketDigest?: string; roleDigest?: string; applied?: { revision: string; gameAdmin: boolean } };
  const sync = async (connections: Connection[], instanceId = instance, round = 0) => {
    const response = await fetch('http://localhost/sync', {
      unix: join(tmp, 'rooms', '.game-auth.sock'),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: id, instance: instanceId, round, connections }),
    });
    expect(response.status).toBe(200);
    return (await response.json()).connections;
  };
  const guestConnection: Connection = { id: guestId, ticketDigest: digest(guest.ticket) };
  const ownerConnection: Connection = { id: ownerId, ticketDigest: digest(owner.ticket) };
  const [outside] = await sync([guestConnection], 'wrong-instance');
  expect(outside.roleDigest).toBeNull();
  const [initial, initialOwner] = await sync([guestConnection, ownerConnection]);
  expect(initial.gameAdmin).toBe(false);
  expect(initialOwner.gameAdmin).toBe(false);
  guestConnection.roleDigest = initial.roleDigest;
  ownerConnection.roleDigest = initialOwner.roleDigest;
  const warmup = await (await api('/api/rooms/' + id)).json();
  expect(warmup.state.players[0]).toMatchObject({ connectionId: guestId, gameAdmin: false, rolePending: false });
  const path = '/api/rooms/' + id + '/gameadmin';
  const update = (connectionId: string, roleRevision: string, gameAdmin: boolean, auth = session) =>
    api(path, 'PUT', { connectionId, roleRevision, gameAdmin }, auth);
  expect((await update(guestId, initial.revision, true, playerSession)).status).toBe(403);
  expect((await update(guestId, initial.revision, true)).status).toBe(202);
  const [granted] = await sync([guestConnection, ownerConnection]);
  expect(granted.gameAdmin).toBe(true);
  expect(await role(guest.roleToken)).toBe(false);
  const end = roundState(guest.roleToken, 1);
  expect(await Promise.race([end, Bun.sleep(50).then(() => 'waiting')])).toBe('waiting');
  guestConnection.applied = { revision: granted.revision, gameAdmin: true };
  await sync([guestConnection, ownerConnection], instance, 1);
  expect(await (await end).json()).toEqual({ online: true, map: 'de_dust2', mode: 'Classic', instanceId: instance, gameAdmin: true });
  expect((await (await roundState(guest.ticket, 1)).json()).gameAdmin).toBe(false);
  expect((await (await roundState(owner.roleToken, 1)).json()).gameAdmin).toBe(false);
  expect((await roundState(guest.roleToken, 0)).status).toBe(400);
  expect(await role(guest.roleToken)).toBe(true);
  expect(await role(guest.ticket)).toBe(false);
  expect(await role(owner.roleToken)).toBe(false);
  const view = await (await api('/api/rooms/' + id)).json();
  expect(view.state.players[0]).toMatchObject({ connectionId: guestId, gameAdmin: true, rolePending: false });
  expect(JSON.stringify(view)).not.toContain(granted.roleDigest);
  expect((await update(guestId, granted.revision, false)).status).toBe(202);
  const [revoked] = await sync([guestConnection, ownerConnection], instance, 1);
  expect(revoked.gameAdmin).toBe(false);
  expect(await role(guest.roleToken)).toBe(true);
  guestConnection.applied = { revision: revoked.revision, gameAdmin: false };
  await sync([guestConnection, ownerConnection], instance, 2);
  expect((await (await roundState(guest.roleToken, 2)).json()).gameAdmin).toBe(false);
  expect(await role(guest.roleToken)).toBe(false);
  expect((await update(guestId, initial.revision, true)).status).toBe(409);
  writeState(replacementId, ownerId);
  const [replacement] = await sync([{ id: replacementId, ticketDigest: digest(guest.ticket) }, ownerConnection]);
  expect(replacement.roleDigest).toBeNull();
  expect(replacement.gameAdmin).toBe(false);
  expect((await update(guestId, granted.revision, true)).status).toBe(409);
  expect(await role(guest.roleToken)).toBe(false);
  expect((await api('/api/users/' + accountId + '/game-admin', 'PUT', { gameAdmin: true })).status).toBe(404);
});
test('room slots and bot controls preserve legacy settings and validate the roster', async () => {
  const url = '/api/rooms/' + id;
  const desiredPath = join(tmp, 'rooms', id, 'desired.json');
  const statePath = join(tmp, 'rooms', id, 'state.json');
  const before = JSON.parse(readFileSync(desiredPath, 'utf8'));
  const instanceId = 'room-instance';
  const player = { id: 1, name: 'Human', team: 'CT', ping: 8, bot: false };
  const bot = { id: 2, name: 'YaPB', team: 'T', ping: 0, bot: true };
  try {
    expect((await (await api(url)).json()).state.desiredMaxPlayers).toBe(before.maxPlayers);
    expect((await (await api(url)).json()).state.bots.desiredDifficulty).toBe('easy');
    expect((await api(url + '/slots', 'POST', { maxPlayers: 33, autoBots: true })).status).toBe(400);
    expect((await api(url + '/slots', 'POST', { maxPlayers: 3, autoBots: true })).status).toBe(400);
    expect((await api(url + '/slots', 'POST', { maxPlayers: 10, autoBots: true }, playerSession)).status).toBe(404);
    expect((await api(url + '/slots', 'POST', { maxPlayers: 10, autoBots: true, botDifficulty: 'impossible' })).status).toBe(400);
    expect((await api(url + '/slots', 'POST', { maxPlayers: 10, autoBots: true, botDifficulty: 'expert' })).status).toBe(200);
    expect(JSON.parse(readFileSync(desiredPath, 'utf8'))).toEqual({ ...before, maxPlayers: 10, autoBots: true, botDifficulty: 'expert' });
    writeFileSync(statePath, JSON.stringify({ online: true, instanceId, map: 'de_dust2', maxPlayers: 14,
      players: [player, bot], bots: { auto: true, difficulty: 'easy', status: 'ready', heldSlots: 0 } }));
    const state = (await (await api(url)).json()).state;
    expect(state.maxPlayers).toBe(14);
    expect(state.desiredMaxPlayers).toBe(10);
    expect(state.bots.auto).toBe(true);
    expect(state.bots.difficulty).toBe('easy');
    expect(state.bots.desiredDifficulty).toBe('expert');
    expect((await api(url + '/kick', 'POST', { id: bot.id })).status).toBe(409);
    expect((await api(url + '/botkick', 'POST', { id: player.id, instanceId })).status).toBe(409);
    expect((await api(url + '/botkick', 'POST', { id: bot.id, instanceId: 'stale' })).status).toBe(409);
    expect((await api(url + '/bots', 'POST', { team: 'ct' })).status).toBe(409);
    expect((await api(url + '/slots', 'POST', { maxPlayers: 14, autoBots: false })).status).toBe(200);
    expect(JSON.parse(readFileSync(desiredPath, 'utf8')).botDifficulty).toBe('expert');
    writeFileSync(statePath, JSON.stringify({ online: true, instanceId, map: 'de_dust2x2',
      bots: { auto: false, status: 'missing_graph', heldSlots: 0 } }));
    const missing = await api(url + '/bots', 'POST', { team: 'ct' });
    expect(missing.status).toBe(409);
    expect(await missing.text()).toContain('граф');
    writeFileSync(desiredPath, JSON.stringify({ ...before, maxPlayers: 2 }));
    expect((await (await api(url)).json()).state.desiredMaxPlayers).toBe(4);
    expect((await api(url + '/slots', 'POST', { maxPlayers: 4, autoBots: true })).status).toBe(200);
    expect(JSON.parse(readFileSync(desiredPath, 'utf8')).maxPlayers).toBe(2);
  } finally {
    writeFileSync(desiredPath, JSON.stringify(before));
    rmSync(statePath, { force: true });
  }
});
test('map and roster actions are queued for the observed room and map', async () => {
  const url = '/api/rooms/' + id;
  const room = join(tmp, 'rooms', id);
  const commands = join(room, 'commands');
  const desiredPath = join(room, 'desired.json');
  const statePath = join(room, 'state.json');
  const before = readFileSync(desiredPath);
  const live = {
    online: true, instanceId: 'running-instance', map: 'de_inferno', maxPlayers: 14,
    players: [{ id: 8, name: 'Human', bot: false }, { id: 9, name: 'YaPB', bot: true }],
    bots: { auto: false, status: 'ready' },
  };
  expect(Bun.spawnSync(['mkfifo', commands]).exitCode).toBe(0);
  const pipe = openSync(commands, constants.O_RDWR | constants.O_NONBLOCK);
  try {
    writeFileSync(statePath, JSON.stringify(live));
    expect((await api(url + '/map', 'POST', { map: 'de_dust2' })).status).toBe(200);
    expect((await (await api(url)).json()).state).toMatchObject({ map: 'de_inferno', nextMap: 'de_dust2' });
    const target = { instanceId: live.instanceId, map: live.map };
    expect((await api(url + '/kick', 'POST', { ...target, map: 'de_dust2', id: 8 })).status).toBe(409);
    expect((await api(url + '/kick', 'POST', { ...target, id: 8 })).status).toBe(202);
    expect((await api(url + '/botkick', 'POST', { ...target, id: 9 })).status).toBe(202);
    expect((await api(url + '/bots', 'POST', { ...target, team: 'ct' })).status).toBe(202);
    const frames = Buffer.alloc(512);
    const size = readSync(pipe, frames, 0, frames.length, null);
    expect(frames.subarray(0, size).toString()).toBe(
      'next_round running-instance de_inferno kick #8\n' +
      'next_round running-instance de_inferno bot_kick #9\n' +
      'next_round running-instance de_inferno bot_add ct\n',
    );
    const appliedMapChangeAt = JSON.parse(readFileSync(desiredPath, 'utf8')).mapChangeAt;
    writeFileSync(statePath, JSON.stringify({ ...live, map: 'de_dust2', appliedMapChangeAt }));
    expect((await (await api(url)).json()).state).toMatchObject({ map: 'de_dust2', nextMap: null });
    writeFileSync(statePath, JSON.stringify({ ...live, appliedMapChangeAt }));
    expect((await (await api(url)).json()).state).toMatchObject({ map: 'de_inferno', nextMap: null });
  } finally {
    closeSync(pipe);
    rmSync(commands, { force: true });
    writeFileSync(desiredPath, before);
    rmSync(statePath, { force: true });
  }
});
test('settings persistence, modes and invitations', async () => {
  const url = '/api/rooms/' + id;
  const statePath = join(tmp, 'rooms', id, 'state.json');
  const liveAccess = (password: string) => writeFileSync(statePath, JSON.stringify({
    online: true, map: 'de_dust2', accessPassword: password,
    settings: { startMoney: 800, freezeTime: 6, gravity: 800, friendlyFire: false, private: Boolean(password) },
  }));
  liveAccess('');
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
  const state = (await (await api(url)).json()).state;
  expect(state.settings.gravity).toBe(800);
  expect(state.desiredSettings.gravity).toBe(500);
  expect(state.matchSettingsPending).toBe(true);
  expect(state.settings.private).toBe(false);
  expect(state.desiredSettings.private).toBe(true);
  expect((await api(url, 'GET', undefined, playerSession)).status).toBe(200);
  expect((await api(url + '/mode', 'POST', { mode: 'GunGame' })).ok).toBe(true);
  const d = JSON.parse(
    readFileSync(join(tmp, 'rooms', id, 'desired.json'), 'utf8'),
  );
  expect(d.mode).toBe('gungame');
  expect(d.settings.gravity).toBe(500);
  const view = await (await api(url)).text();
  expect(view).not.toContain('test-room-only');
  const invite = (await (await api(url + '/invite', 'POST')).json()).url;
  expect(new URL(invite).origin).toBe(base);
  const joinRoom = () => fetch(invite, { redirect: 'manual' });
  expect((await joinRoom()).headers.get('location')).not.toContain('password=');
  liveAccess('test-room-only');
  expect((await api(url, 'GET', undefined, playerSession)).status).toBe(404);
  expect((await joinRoom()).headers.get('location')).toContain('#password=test-room-only');
  const rules = { startMoney: 800, gravity: 500, freezeTime: 2, friendlyFire: true };
  expect((await api(url + '/settings', 'POST', { ...rules, private: true, password: 'rotated-room-key' })).status).toBe(200);
  expect((await joinRoom()).headers.get('location')).toContain('#password=test-room-only');
  liveAccess('rotated-room-key');
  expect((await joinRoom()).headers.get('location')).toContain('#password=rotated-room-key');
  expect(await (await api(url)).text()).not.toContain('rotated-room-key');
  expect((await api(url + '/settings', 'POST', { ...rules, private: false })).status).toBe(200);
  expect((await api(url, 'GET', undefined, playerSession)).status).toBe(404);
  expect((await joinRoom()).headers.get('location')).toContain('#password=rotated-room-key');
  liveAccess('');
  expect((await api(url, 'GET', undefined, playerSession)).status).toBe(200);
  expect((await joinRoom()).headers.get('location')).not.toContain('password=');
  writeFileSync(statePath, JSON.stringify({ online: false }));
  expect((await fetch(invite, { redirect: 'manual' })).status).toBe(200);
  liveAccess('');
  await api(url + '/invite', 'POST');
  expect((await fetch(invite)).status).toBe(404);
  expect((await api(url + '/settings', 'POST', { ...rules, private: true, password: 'test-room-only' })).status).toBe(200);
  liveAccess('test-room-only');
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
      headers: { Origin: panelOrigin, Cookie: session },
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

test('room mod lifecycle preserves legacy state and reports the observed engine separately', async () => {
  const path = '/api/rooms/' + id + '/mods';
  const desiredPath = join(tmp, 'rooms', id, 'desired.json');
  const statePath = join(tmp, 'rooms', id, 'state.json');
  const { modState, ...legacy } = JSON.parse(readFileSync(desiredPath, 'utf8'));
  writeFileSync(desiredPath, JSON.stringify({
    ...legacy, mods: { roundHud: true }, mode: 'classic',
    settings: { ...legacy.settings, private: false },
  }));
  writeFileSync(statePath, JSON.stringify({
    online: true, mode: 'classic', roundHud: true,
    modRuntime: { configured: ['cs16_round_hud.amxx'], active: { 'cs16_round_hud.amxx': 'running' } },
  }));
  const viewerLogin = await api("/api/login", "POST", { name: "other", password: "other-test-pass" });
  playerSession = viewerLogin.headers.get("set-cookie")!.split(";")[0];

  const initial = await (await api(path)).json();
  const byId = (catalog: any, name: string) => catalog.mods.find((m: any) => m.id === name);
  expect(byId(initial, 'roundHud')).toMatchObject({ installed: true, enabled: true, active: true });
  expect(byId(initial, 'cs16_auth')).toMatchObject({ actions: [], source: 'system' });
  expect(byId(initial, 'cs16_auth').protectedReason).toBeTruthy();
  const viewer = await (await api(path, 'GET', undefined, playerSession)).json();
  expect(viewer.canRestart).toBe(false);
  expect(byId(viewer, 'roundHud').actions).toEqual([]);

  const mutate = async (mod: string, action: string) => api(path, 'POST', { mod, action });
  expect((await mutate('cs16_auth', 'disable')).status).toBe(409);
  expect((await mutate('Classic', 'uninstall')).status).toBe(409);
  expect((await mutate('damageHud', 'enable')).status).toBe(409);
  expect(byId(await (await mutate('damageHud', 'install')).json(), 'damageHud'))
    .toMatchObject({ installed: true, enabled: false, active: false, restartRequired: false });
  expect(byId(await (await mutate('roundHud', 'disable')).json(), 'roundHud'))
    .toMatchObject({ installed: true, enabled: false, active: true, restartRequired: true });
  expect(byId(await (await mutate('damageHud', 'enable')).json(), 'damageHud'))
    .toMatchObject({ installed: true, enabled: true, active: false, restartRequired: true });

  const restart = await api(path + '/restart', 'POST');
  expect(restart.status).toBe(200);
  expect(JSON.parse(readFileSync(desiredPath, 'utf8')).modsRestartAt).toBeTruthy();
  writeFileSync(statePath, JSON.stringify({
    online: true, mode: 'classic',
    modRuntime: { configured: ['cs16_damage_hud.amxx'], active: { 'cs16_damage_hud.amxx': 'bad load' } },
  }));
  expect(byId(await (await api(path)).json(), 'damageHud'))
    .toMatchObject({ enabled: true, active: false, runtimeError: expect.any(String), restartRequired: false });
  expect((await (await api(path, 'POST', { mod: 'roundHud', enabled: true })).json()))
    .toEqual({ mod: 'roundHud', enabled: true });
  expect((await mutate('GunGame', 'enable')).status).toBe(200);
  expect((await (await mutate('GunGame', 'uninstall')).json()).desiredMode).toBe('Classic');
});

test('uploaded plugins are owner-only, bounded and stored only in their room', async () => {
  const path = '/api/rooms/' + id + '/mods';
  const packages = join(tmp, 'rooms', id, 'mod-packages');
  const bytes = Buffer.alloc(25);
  bytes.write('XXMA');
  bytes.writeUInt16LE(0x0300, 4);
  bytes[6] = 1;
  bytes[7] = 4;
  bytes.writeUInt32LE(1, 8);
  bytes.writeUInt32LE(64, 12);
  bytes.writeUInt32LE(128, 16);
  bytes.writeUInt32LE(24, 20);
  async function upload(name: string, data = bytes, auth = session, duplicate = false, sourceUrl?: string) {
    const form = new FormData();
    form.append('file', new File([data], name));
    if (duplicate) form.append('file', new File([data], name));
    if (sourceUrl !== undefined) form.append('sourceUrl', sourceUrl);
    return fetch(base + path + '/upload', {
      method: 'POST', headers: { Origin: panelOrigin, Cookie: auth }, body: form,
    });
  }
  expect((await upload('demo.amxx', bytes, playerSession)).status).toBe(403);
  expect((await upload('bad;command.amxx')).status).toBe(400);
  expect((await upload('bad.amxx', Buffer.from('not AMXX'))).status).toBe(400);
  expect((await upload('bad.amxx', Buffer.alloc(1024 * 1024 + 1))).status).toBe(413);
  expect((await upload('bad.amxx', bytes, session, true)).status).toBe(400);
  for (const invalid of ['javascript:alert(1)', '/plugin', 'https://user:pass@example.com/plugin']) {
    expect((await upload('bad.amxx', bytes, session, false, invalid)).status).toBe(400);
  }
  const sourceUrl = 'https://example.invalid/plugin?version=1#files';
  const created = await upload('Demo.amxx', bytes, session, false, sourceUrl);
  expect(created.status).toBe(201);
  const uploaded = (await created.json()).mods.find((m: any) => m.source === 'upload');
  expect(uploaded).toMatchObject({ name: 'Demo.amxx', enabled: false, installed: true });
  expect((await upload('demo.amxx')).status).toBe(409);
  const storedPath = join(packages, readdirSync(packages).find(file => file.endsWith('.amxx'))!);
  expect(uploaded.sourceLink).toEqual({ label: 'Первоисточник файла', url: sourceUrl });
  expect((await (await api(path)).json()).mods.find((m: any) => m.id === uploaded.id)
    .sourceLink).toEqual(uploaded.sourceLink);
  const legacy = await upload('Legacy.amxx');
  expect(legacy.status).toBe(201);
  const legacyMod = (await legacy.json()).mods.find((m: any) => m.name === 'Legacy.amxx');
  expect(legacyMod.sourceLink).toBeUndefined();
  expect((await api(path, 'POST', { mod: legacyMod.id, action: 'uninstall' })).status).toBe(200);
  expect(readFileSync(storedPath)).toEqual(bytes);
  const other = await (await api('/api/rooms', 'POST', {
    name: 'Other room', mode: 'Classic', map: 'de_dust2',
  })).json();
  expect((await (await api('/api/rooms/' + other.room.id + '/mods')).json()).mods
    .some((m: any) => m.id === uploaded.id)).toBe(false);
  for (const action of ['enable', 'disable']) {
    expect((await api(path, 'POST', { mod: uploaded.id, action })).status).toBe(200);
    expect(readFileSync(storedPath)).toEqual(bytes);
  }
  expect((await api(path, 'POST', { mod: uploaded.id, action: 'uninstall' })).status).toBe(200);
  expect(readdirSync(packages)).toEqual([]);
});

test('voice relays bounded frames only between live connections in an enabled room', async () => {
  const instance = 'voice-instance';
  const other = (await (await api('/api/rooms', 'POST', {
    name: 'Voice room', mode: 'Classic', map: 'de_dust2',
  })).json()).room.id;
  const roomPath = '/api/rooms/' + id;
  const statePath = join(tmp, 'rooms', id, 'state.json');
  const previousState = readFileSync(statePath);
  const connections = ['a'.repeat(43), 'b'.repeat(43), 'c'.repeat(43)];
  const sockets: WebSocket[] = [];
  const frame = Buffer.alloc(640, 42);
  const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
  const setup = async (room: string, ids: string[]) => {
    const observedPath = join(tmp, 'rooms', room, 'state.json');
    const observed = {
      online: true, instanceId: instance, map: 'de_dust2', voiceEnabled: false,
      players: ids.map((connectionId, index) => ({ id: index + 1, name: 'same name', bot: false, connectionId })),
    };
    const applyVoice = (enabled: boolean) => {
      observed.voiceEnabled = enabled;
      writeFileSync(observedPath, JSON.stringify(observed));
    };
    applyVoice(false);
    const port = (await (await api('/public/rooms/' + room + '/endpoint')).json()).port;
    const path = '/public/game/' + port;
    const tickets = await Promise.all(ids.map(async () => {
      const response = await api(path + '/ticket', 'POST', { id: null }, '');
      expect(response.status).toBe(200);
      return await response.json();
    }));
    const reports = ids.map((id, index) => ({ id, ticketDigest: digest(tickets[index].ticket) }));
    let round = 1;
    const sync = async (next = reports) => {
      const response = await fetch('http://localhost/sync', {
        unix: join(tmp, 'rooms', '.game-auth.sock'),
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room, instance, round, connections: next }),
      });
      expect(response.status).toBe(200);
    };
    await sync();
    return { path, tickets, reports, sync, applyVoice, nextRound: () => { round++; return sync(); } };
  };
  const open = (path: string, token: string, origin = base) => {
    const socket = new WebSocket(base.replace('http:', 'ws:') + path + '/voice', {
      headers: { Origin: origin },
      protocols: ['cs16-voice', token],
    });
    sockets.push(socket);
    socket.binaryType = 'arraybuffer';
    const messages: (Record<string, unknown> | Buffer)[] = [];
    socket.onmessage = event => {
      messages.push(typeof event.data === 'string' ? JSON.parse(event.data) : Buffer.from(event.data));
    };
    const closed = new Promise<number>(resolve => socket.onclose = event => resolve(event.code));
    return { socket, messages, closed };
  };
  const waitForCount = async (messages: unknown[], n: number) => {
    for (let i = 0; i < 80 && messages.length < n; i++) await Bun.sleep(10);
    expect(messages.length).toBe(n);
  };
  const state = (enabled: boolean, muted: boolean, connectionId: string) =>
    ({ type: 'state', enabled, muted, connectionId });
  const enable = (enabled: boolean, auth = session) => api(roomPath + '/voice', 'PUT', { enabled }, auth);
  const mute = (muted: boolean, instanceId = instance, auth = session) => api(roomPath + '/voicemute', 'PUT', {
    connectionId: connections[0], instanceId, muted,
  }, auth);
  try {
    const room = await setup(id, connections.slice(0, 2));
    const separateRoom = await setup(other, [connections[2]]);
    expect((await (await api(roomPath)).json()).state.voiceEnabled).toBe(false);
    expect((await enable(true, playerSession)).status).toBe(403);
    expect((await mute(true, instance, playerSession)).status).toBe(403);
    expect((await mute(true, 'restarted-instance')).status).toBe(409);
    expect([1002, 1006]).toContain(await open(room.path, room.tickets[0].ticket).closed);
    expect([1002, 1006]).toContain(await open(room.path, room.tickets[0].roleToken, 'https://other.invalid').closed);
    expect([1002, 1006]).toContain(await open(separateRoom.path, room.tickets[0].roleToken).closed);
    expect((await api('/api/rooms/' + other + '/voice', 'PUT', { enabled: true })).status).toBe(200);
    separateRoom.applyVoice(true);

    const speaker = open(room.path, room.tickets[0].roleToken);
    const listener = open(room.path, room.tickets[1].roleToken);
    const outsider = open(separateRoom.path, separateRoom.tickets[0].roleToken);
    await waitForCount(speaker.messages, 1);
    await waitForCount(listener.messages, 1);
    await waitForCount(outsider.messages, 1);
    expect(speaker.socket.protocol).toBe('cs16-voice');
    const speakerAlias = (speaker.messages[0] as Record<string, string>).connectionId;
    const listenerAlias = (listener.messages[0] as Record<string, string>).connectionId;
    expect(speakerAlias).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(connections).not.toContain(speakerAlias);
    expect(speakerAlias).not.toBe(listenerAlias);
    expect(speaker.messages[0]).toEqual(state(false, false, speakerAlias));
    expect(outsider.messages[0]).toMatchObject({ type: 'state', enabled: true });
    speaker.socket.send(frame);
    await Bun.sleep(25);
    expect(listener.messages.length).toBe(1);
    expect(await (await enable(true)).json()).toMatchObject({ enabled: true });
    expect(readFileSync(join(tmp, 'rooms', id, 'desired.json'), 'utf8')).toContain('"voiceEnabled":true');
    expect((await (await api(roomPath)).json()).state).toMatchObject({
      voiceEnabled: false, desiredVoiceEnabled: true, voicePending: true,
    });
    speaker.socket.send(frame);
    await Bun.sleep(25);
    expect(listener.messages.length).toBe(1);
    room.applyVoice(true);
    const visible = (await (await api(roomPath)).json()).state;
    expect(visible.voiceEnabled).toBe(true);
    expect(visible.players[0]).toMatchObject({ connectionId: connections[0], voiceMuted: false });
    const publicRoster = (await (await api(roomPath, 'GET', undefined, playerSession)).json()).state.players;
    expect(publicRoster[0].connectionId).toBeUndefined();
    expect(publicRoster[0].voiceMuted).toBeUndefined();
    await waitForCount(speaker.messages, 2);
    await waitForCount(listener.messages, 2);
    expect(listener.messages[1]).toEqual(state(true, false, listenerAlias));
    speaker.socket.send(frame.subarray(0, 639));
    speaker.socket.send(frame);
    speaker.socket.send('{"type":"stop"}');
    await waitForCount(listener.messages, 4);
    expect(listener.messages[2]).toEqual(Buffer.concat([Buffer.from(speakerAlias), frame]));
    expect(listener.messages[3]).toEqual({ type: 'silence', connectionId: speakerAlias });
    expect(speaker.messages.length).toBe(2);
    expect(outsider.messages.length).toBe(1);

    expect(await (await mute(true)).json()).toMatchObject({ muted: true, pending: true });
    await room.sync();
    expect((await (await api(roomPath)).json()).state.players[0]).toMatchObject({
      voiceMuted: false, voiceMutePending: true,
    });
    await room.nextRound();
    await waitForCount(speaker.messages, 3);
    await waitForCount(listener.messages, 5);
    expect(speaker.messages[2]).toEqual(state(true, true, speakerAlias));
    expect(listener.messages[4]).toEqual({ type: 'silence', connectionId: speakerAlias });
    await room.sync();
    speaker.socket.send(frame);
    listener.socket.send(frame);
    await waitForCount(speaker.messages, 4);
    expect(speaker.messages[3]).toEqual(Buffer.concat([Buffer.from(listenerAlias), frame]));
    expect(await (await enable(false)).json()).toMatchObject({ enabled: false });
    room.applyVoice(false);
    await waitForCount(listener.messages, 6);
    expect(listener.messages[5]).toEqual(state(false, false, listenerAlias));
    expect(await (await mute(false)).json()).toMatchObject({ muted: false, pending: true });
    await room.nextRound();
    await waitForCount(speaker.messages, 6);
    expect(speaker.messages[5]).toEqual(state(false, false, speakerAlias));

    const renewed = open(room.path, room.tickets[0].roleToken);
    await waitForCount(renewed.messages, 1);
    expect(renewed.messages[0]).toEqual(state(false, false, speakerAlias));
    expect(await speaker.closed).toBe(1008);
    expect(await (await enable(true)).json()).toMatchObject({ enabled: true });
    room.applyVoice(true);
    await waitForCount(renewed.messages, 2);
    await waitForCount(listener.messages, 7);
    for (let i = 0; i < 30; i++) renewed.socket.send(frame);
    await Bun.sleep(50);
    const burst = listener.messages.slice(7).filter(Buffer.isBuffer);
    expect(burst.length).toBeGreaterThanOrEqual(4);
    expect(burst.length).toBeLessThan(12);
    renewed.socket.send(Buffer.alloc(641));
    expect([1006, 1009]).toContain(await renewed.closed);

    const oversizedReplacement = open(room.path, room.tickets[0].roleToken);
    await waitForCount(oversizedReplacement.messages, 1);
    expect(oversizedReplacement.messages[0]).toEqual(state(true, false, speakerAlias));
    await room.sync(room.reports.slice(1));
    expect(await oversizedReplacement.closed).toBe(1008);
    expect((await mute(true)).status).toBe(409);
    expect([1002, 1006]).toContain(await open(room.path, room.tickets[0].roleToken).closed);
    expect((await api(roomPath + '/stop', 'POST', {})).status).toBe(200);
    expect(await listener.closed).toBe(1008);
  } finally {
    for (const socket of sockets) socket.close();
    writeFileSync(statePath, previousState);
  }
});
