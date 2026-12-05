import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readKeybindings } from '../src/keybindings.ts';

test('a saved layout preserves swaps and keeps chat and voice keys reserved', () => {
  const keys = readKeybindings(null);
  [keys[0], keys[1]] = [keys[1], keys[0]];
  assert.deepEqual(readKeybindings(JSON.stringify(keys)), keys);
  for (const invalid of ['v', 't', keys[1], '']) {
    assert.deepEqual(readKeybindings(JSON.stringify([invalid, ...keys.slice(1)])), readKeybindings(null));
  }
});
