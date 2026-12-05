import assert from 'node:assert/strict';
import test from 'node:test';
import { createMatchRoomState } from '../src/match-room-state.ts';

const room = { map: 'de_dust2', instanceId: 'live-instance' };
const roundMessage = (sequence: string) => new TextEncoder().encode(`\x01#Goldroom_RoundEnd\0${sequence}\0`);

test('refreshes only once per authoritative round end during active play', async () => {
  const rounds: number[] = [];
  const roles: boolean[] = [];
  const state = createMatchRoomState(room, {
    readRoom: async () => assert.fail('an active match read the bootstrap state'),
    readRound: async round => {
      rounds.push(round);
      return { ...room, gameAdmin: round === 2 };
    },
    setAdmin: allowed => roles.push(allowed),
    rejoin: () => assert.fail('the room did not change'),
  });
  assert.equal(state.onMessage('TextMsg', roundMessage('1')), true);
  state.setActive(true);
  assert.equal(state.onMessage('RoundTime', Uint8Array.of(10, 0)), false);
  assert.equal(state.onMessage('ResetHUD', new Uint8Array()), false);
  assert.equal(state.onMessage('TextMsg', new TextEncoder().encode('\x04#CTs_Win\0')), false);
  assert.equal(state.onMessage('TextMsg', roundMessage('2').subarray(0, -1)), true);
  assert.equal(state.onMessage('TextMsg', roundMessage('2147483648')), true);
  assert.deepEqual(rounds, []);

  state.onMessage('TextMsg', roundMessage('2'));
  await Promise.resolve();
  state.onMessage('TextMsg', roundMessage('2'));
  state.onMessage('TextMsg', roundMessage('1'));
  state.onMessage('TextMsg', roundMessage('3'));
  await Promise.resolve();
  assert.deepEqual(rounds, [2, 3]);
  assert.deepEqual(roles, [true, false]);
});

test('ignores a stale round response after a newer boundary or a native disconnect', async () => {
  const complete = new Map<number, (state: { map: string; instanceId: string; gameAdmin: boolean }) => void>();
  const roles: boolean[] = [];
  const state = createMatchRoomState(room, {
    readRoom: async () => null,
    readRound: round => new Promise(resolve => complete.set(round, resolve)),
    setAdmin: allowed => roles.push(allowed),
    rejoin: () => assert.fail('a stale response caused a reload'),
  });
  state.setActive(true);
  state.onMessage('TextMsg', roundMessage('1'));
  state.onMessage('TextMsg', roundMessage('2'));
  complete.get(2)!({ ...room, gameAdmin: false });
  complete.get(1)!({ ...room, gameAdmin: true });
  await Promise.resolve();
  state.onMessage('TextMsg', roundMessage('3'));
  state.setActive(false);
  state.setActive(true);
  complete.get(3)!({ ...room, map: 'de_nuke', gameAdmin: false });
  await Promise.resolve();
  assert.deepEqual(roles, [false]);
});

test('uses the round response to rejoin a changed map', async () => {
  const maps: string[] = [];
  const state = createMatchRoomState(room, {
    readRoom: async () => assert.fail('round refresh made a second request'),
    readRound: async () => ({ ...room, map: 'de_nuke', gameAdmin: false }),
    setAdmin: () => assert.fail('the snapshot belongs to another map'),
    rejoin: map => maps.push(map),
  });
  state.setActive(true);
  state.onMessage('TextMsg', roundMessage('1'));
  await Promise.resolve();
  assert.deepEqual(maps, ['de_nuke']);
});

test('checks for a new process after disconnect even if the previous snapshot survives briefly', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = [room, { ...room, instanceId: 'new-instance' }];
  const rejoins: string[] = [];
  const state = createMatchRoomState(room, {
    readRoom: async () => reads.shift() ?? null,
    setAdmin: () => assert.fail('disconnect recovery read game permissions'),
    rejoin: map => rejoins.push(map),
  });
  state.setActive(true);
  await state.recover();
  assert.equal(reads.length, 2);
  state.setActive(false);
  const recovery = state.recover();
  await Promise.resolve();
  assert.equal(reads.length, 1);
  t.mock.timers.runAll();
  await recovery;
  assert.deepEqual(rejoins, ['de_dust2']);
});

test('cancels the recovery check when the native game resumes', async () => {
  let started: AbortSignal | undefined;
  let complete!: (value: { map: string; instanceId: string }) => void;
  const state = createMatchRoomState(room, {
    readRoom: signal => {
      started = signal;
      return new Promise(resolve => { complete = resolve; });
    },
    setAdmin: () => assert.fail('disconnect recovery read game permissions'),
    rejoin: () => assert.fail('recovery response belonged to the previous native state'),
  });
  const recovery = state.recover();
  state.setActive(true);
  assert.equal(started?.aborted, true);
  complete({ ...room, instanceId: 'new-instance' });
  await recovery;
});
