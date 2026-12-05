import assert from 'node:assert/strict';
import test from 'node:test';
import * as bridge from '../src/goldroom-user-messages.ts';
import type { GoldroomMessageUI, XashClientRuntime } from '../src/goldroom-user-messages.ts';
import { installGoldroomHudDraw } from '../src/goldroom-hud-draw.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function clientFixture(ui: GoldroomMessageUI) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
  const heap = () => new Uint8Array(memory.buffer);
  const data = () => new DataView(memory.buffer);
  const names = new Map<number, string>();
  const handlers = new Map<string, number>();
  const functions = new Map<number, (...args: number[]) => number>();
  const allocate = (name: string) => {
    const pointer = 1024 + names.size * 32;
    heap().set(encoder.encode(name + '\0'), pointer);
    names.set(pointer, name);
    return pointer;
  };
  let stack = 8192;
  const runtime: XashClientRuntime = {
    heap,
    tableEntry: (index) => functions.get(index) ?? null,
    replaceFunction: (index, callback) => { functions.set(index, callback); },
    addFunction: (callback) => {
      const index = functions.size + 1;
      functions.set(index, callback);
      return index;
    },
    stackSave: () => stack,
    stackRestore: (pointer) => { stack = pointer; },
    stackAlloc: (size) => (stack -= size),
  };
  const engineFunctions = 256;
  const native: { name: string; bytes: number[]; duration: number }[] = [];
  const initialize = runtime.addFunction(() => 1, 'iii');
  const hook = runtime.addFunction((name, handler) => {
    handlers.set(names.get(name)!, handler);
    return 1;
  }, 'iii');
  const playerName = allocate('Player');
  const playerInfo = runtime.addFunction((slot, pointer) => {
    data().setUint32(pointer, slot === 4 ? playerName : 0, true);
    heap()[pointer + 6] = 1;
    heap()[pointer + 7] = 1;
    return 0;
  }, 'vii');
  const deathCvar = 768;
  data().setFloat32(deathCvar + 12, 6, true);
  const cvar = runtime.addFunction((name) => {
    const bytes = heap();
    return decoder.decode(bytes.subarray(name, bytes.indexOf(0, name))) === 'hud_deathnotice_time' ? deathCvar : 0;
  }, 'ii');
  data().setUint32(engineFunctions + 72, hook, true);
  data().setUint32(engineFunctions + 84, playerInfo, true);
  data().setUint32(engineFunctions + 288, cvar, true);
  const clientMessage = runtime.addFunction((name, length, pointer) => {
    native.push({
      name: names.get(name)!,
      bytes: Array.from(heap().subarray(pointer, pointer + length)),
      duration: data().getFloat32(deathCvar + 12, true),
    });
    return 7;
  }, 'iiii');

  assert.equal(typeof bridge.installGoldroomUserMessages, 'function');
  bridge.installGoldroomUserMessages(ui, runtime, initialize);
  assert.equal(runtime.tableEntry(initialize)?.(engineFunctions, 7), 1);
  return {
    memory,
    native,
    data,
    deathCvar,
    register(name: string) {
      const namePointer = allocate(name);
      const hookPointer = data().getUint32(engineFunctions + 72, true);
      assert.equal(runtime.tableEntry(hookPointer)?.(namePointer, clientMessage), 1);
      return (bytes: number[]) => {
        const pointer = memory.buffer.byteLength - 64;
        heap().set(bytes, pointer);
        return runtime.tableEntry(handlers.get(name)!)?.(namePointer, bytes.length, pointer);
      };
    },
  };
}

test('engine registrations deliver copied messages and preserve gameplay handlers', () => {
  const seen: { name: string; bytes: Uint8Array }[] = [];
  const ui: GoldroomMessageUI = {
    onGoldroomUserMessage(name, bytes) {
      seen.push({ name, bytes });
      return true;
    },
  };
  const fixture = clientFixture(ui);
  const score = fixture.register('TeamScore');
  const chat = fixture.register('SayText');
  const unknown = fixture.register('Other');

  assert.equal(score([1, 2]), 7);
  assert.equal(chat([3, 4]), 1);
  fixture.memory.grow(1);
  assert.equal(unknown([5, 6]), 7);
  assert.deepEqual(seen.map(({ name, bytes }) => [name, [...bytes]]), [
    ['TeamScore', [1, 2]], ['SayText', [3, 4]],
  ]);
  assert.deepEqual(fixture.native.map(({ name, bytes }) => [name, bytes]), [
    ['TeamScore', [1, 2]], ['Other', [5, 6]],
  ]);
  assert.deepEqual(ui.getGoldroomPlayerInfo?.(4), { name: 'Player', local: true, spectator: true });
  assert.equal(ui.getGoldroomPlayerInfo?.(8), undefined);
});

test('ShowMenu fragments are replayed for a native menu and discarded for a web menu', () => {
  const fixture = clientFixture({
    onGoldroomUserMessage: (_name, bytes) => bytes[0] === 1 ? -1 : bytes[0] === 2,
  });
  const menu = fixture.register('ShowMenu');
  assert.equal(menu([1, 10]), 1);
  assert.equal(fixture.native.length, 0);
  assert.equal(menu([0, 20]), 7);
  assert.deepEqual(fixture.native.map(({ bytes }) => bytes), [[1, 10], [0, 20]]);
  menu([1, 30]);
  menu([2, 40]);
  assert.equal(fixture.native.length, 2);
});

test('only the mirrored death notice expires early and the death handler still runs', () => {
  const fixture = clientFixture({ onGoldroomUserMessage: (_name, bytes) => !!bytes[0] });
  const death = fixture.register('DeathMsg');
  assert.equal(death([1, 2]), 7);
  assert.equal(death([0, 3]), 7);
  assert.deepEqual(fixture.native.map(({ duration }) => duration), [-1, 6]);
  assert.equal(fixture.data().getFloat32(fixture.deathCvar + 12, true), 6);
});

test('the client timer can draw natively until the web clock is visible', () => {
  const heap = new Uint8Array(512);
  const words = new Uint32Array(heap.buffer);
  const calls: number[] = [];
  let visible = false;
  const original = (_self: number, time: number) => calls.push(time);
  const functions = new Map<number, typeof original>([[44, original]]);
  const runtime: XashClientRuntime = {
    heap: () => heap,
    tableEntry: index => functions.get(index) ?? null,
    replaceFunction(index, callback, signature) {
      assert.equal(signature, 'iif');
      functions.set(index, callback);
    },
    addFunction() { throw new Error('Unexpected dynamic callback'); },
    stackSave: () => 0,
    stackRestore: () => undefined,
    stackAlloc: () => 0,
  };
  heap.set(encoder.encode('9CHudTimer\0'), 128);
  words.set([0, 128], 40);
  words.set([0, 160, 40, 41, 42, 43, 44], 44);

  installGoldroomHudDraw({ hideGoldroomNativeHud: part => part === 'timer' && visible }, runtime, {
    memoryBase: 64, memorySize: 448, tableBase: 40, tableSize: 5,
  });
  functions.get(44)!(0, 10.1);
  visible = true;
  functions.get(44)!(0, 21.3);
  visible = false;
  functions.get(44)!(0, 34.8);
  assert.deepEqual(calls, [10.1, 34.8]);
});
