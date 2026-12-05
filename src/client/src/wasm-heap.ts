export function bindLiveHeap(engine: object, memory: WebAssembly.Memory): void {
  function heapView(createView: (buffer: ArrayBuffer) => ArrayBufferView): PropertyDescriptor {
    let view = createView(memory.buffer);
    return {
      get() {
        const buffer = memory.buffer;
        if (view.buffer !== buffer) view = createView(buffer);
        return view;
      },
      configurable: true,
      enumerable: true,
    };
  }

  Object.defineProperties(engine, {
    HEAP8: heapView((buffer) => new Int8Array(buffer)),
    HEAPU8: heapView((buffer) => new Uint8Array(buffer)),
    HEAP16: heapView((buffer) => new Int16Array(buffer)),
    HEAP32: heapView((buffer) => new Int32Array(buffer)),
  });
}
