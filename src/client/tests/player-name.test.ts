import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlayerName } from '../src/player.ts';

test('a live rename sends one safe, byte-limited command and persists after account launches', () => {
  const saved = new Map([['player-name', 'Guest']]);
  const storage = () => ({ getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  const profile = { id: 'alice', nickname: 'Panel nickname' };
  const first = createPlayerName({ value: '' }, storage);
  first.load(profile);
  assert.equal(first.get(), 'Panel nickname');
  const commands: string[] = [];
  const newName = 'я'.repeat(15) + 'x';
  assert.equal(first.rename('\r";\\  ' + newName + 'too long', (command) => commands.push(command)), newName);
  assert.deepEqual(commands, [`name "${newName}"`]);

  const subsequent = createPlayerName({ value: '' }, storage);
  assert.equal(subsequent.get(), 'Guest');
  subsequent.load({ id: 'bob', nickname: 'Another profile' });
  assert.equal(subsequent.get(), 'Another profile');
  subsequent.load(profile);
  assert.equal(subsequent.get(), newName);
});

test('starting with an untouched account nickname follows future panel profile updates', () => {
  const saved = new Map<string, string>();
  const storage = () => ({ getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  const identity = createPlayerName({ value: '' }, storage);
  identity.load({ id: 'alice', nickname: 'Before' });
  assert.equal(identity.save(), 'Before');
  identity.load({ id: 'alice', nickname: 'Updated in panel' });
  assert.equal(identity.get(), 'Updated in panel');
});
