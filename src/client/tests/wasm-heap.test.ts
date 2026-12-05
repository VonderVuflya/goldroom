import assert from 'node:assert/strict';
import test from 'node:test';
import { bindLiveHeap } from '../src/wasm-heap.ts';

test('network heap views keep the packet data and follow WASM memory growth', () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 3 });
  const heap = {
    HEAP8: new Int8Array(memory.buffer),
    HEAPU8: new Uint8Array(memory.buffer),
    HEAP16: new Int16Array(memory.buffer),
    HEAP32: new Int32Array(memory.buffer),
  };
  bindLiveHeap(heap, memory);

  heap.HEAPU8.set([127, 0, 0, 1], 48);
  heap.HEAP32[8] = 512;
  const initialView = heap.HEAPU8;
  assert.equal(heap.HEAPU8, initialView);

  for (const address of [65_536, 131_072]) {
    memory.grow(1);
    for (const view of [heap.HEAP8, heap.HEAPU8, heap.HEAP16, heap.HEAP32]) {
      assert.equal(view.buffer, memory.buffer);
    }
    assert.deepEqual(Array.from(heap.HEAPU8.subarray(48, 52)), [127, 0, 0, 1]);
    assert.equal(heap.HEAP32[8], 512);
    heap.HEAP8[address] = -1;
    assert.equal(new Uint8Array(memory.buffer)[address], 255);
  }
});
