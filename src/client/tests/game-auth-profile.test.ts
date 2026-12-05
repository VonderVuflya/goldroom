import assert from 'node:assert/strict';
import test from 'node:test';
import { gameAuth } from '../src/game-auth.ts';

test('panel activation restores the same account identity on a room reload', async (t) => {
  const activation = { id: 'alice', nickname: 'Panel nickname' };
  const requests: Record<string, unknown> = {};
  const ticket = { ticket: 'T'.repeat(43), roleToken: 'R'.repeat(43) };
  const history = { state: { existing: true } as object, replaceState(state: object) { this.state = state; } };
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, 'history'));
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests[url] = JSON.parse(String(init.body));
    return Response.json(url.endsWith('/activate') ? activation : ticket);
  });

  const url = new URL('https://game.example/game/27016/');
  assert.deepEqual(await gameAuth(url, 'C'.repeat(43)).activate(), activation);
  const reloaded = gameAuth(url, null);
  assert.deepEqual(await reloaded.activate(), activation);
  assert.deepEqual(await reloaded.ticket(), ticket);
  assert.deepEqual(requests['/public/game/27016/ticket'], { id: 'alice' });
  assert.deepEqual(await gameAuth(new URL('/game/27017/', url), null).activate(), null);
});

test('reads the applied room state and game role in one authenticated round request', async (t) => {
  const history = { state: null };
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, 'history'));
  const token = 'R'.repeat(43);
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
    return Response.json({ online: true, map: 'DE_NUKE', mode: 'classic', instanceId: 'live-instance', gameAdmin: true });
  });

  const auth = gameAuth(new URL('https://game.example/game/28016/'), null);
  assert.deepEqual(await auth.roundState(token, 17), { map: 'de_nuke', instanceId: 'live-instance', gameAdmin: true });
  assert.deepEqual(requests, [{ url: '/public/game/28016/round-state', method: 'POST', body: { token, round: 17 } }]);
});
