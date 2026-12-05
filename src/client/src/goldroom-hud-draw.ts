import type { GoldroomMessageUI, XashClientRuntime } from './goldroom-user-messages';

export interface XashClientRegion {
  memoryBase: number;
  memorySize: number;
  tableBase: number;
  tableSize: number;
}

const classes = { timer: '9CHudTimer', scoreboard: '14CHudScoreboard' } as const;
const encoder = new TextEncoder();

function findDrawIndex(runtime: XashClientRuntime, region: XashClientRegion, className: string): number | undefined {
  const { memoryBase, memorySize, tableBase, tableSize } = region;
  const heap = runtime.heap().subarray(memoryBase, memoryBase + memorySize);
  const words = new Uint32Array(heap.buffer, heap.byteOffset, Math.floor(heap.length / 4));
  const name = encoder.encode(className + '\0');
  const draws = new Set<number>();

  // The wasm32 C++ RTTI layout stores the class name in type_info and the
  // type_info address in the primary vtable. CHudBase declares two destructor
  // entries, Init, VidInit and then Draw. All of these pointers must be local.
  for (let offset = heap.indexOf(name[0]); offset >= 0; offset = heap.indexOf(name[0], offset + 1)) {
    if (!name.every((byte, index) => heap[offset + index] === byte)) continue;
    const nameAddress = memoryBase + offset;
    for (let nameWord = words.indexOf(nameAddress, 1); nameWord >= 0; nameWord = words.indexOf(nameAddress, nameWord + 1)) {
      const typeAddress = memoryBase + (nameWord - 1) * 4;
      for (let typeWord = words.indexOf(typeAddress, 1); typeWord >= 0; typeWord = words.indexOf(typeAddress, typeWord + 1)) {
        if (words[typeWord - 1] !== 0 || typeWord + 5 >= words.length) continue;
        const functions = words.subarray(typeWord + 1, typeWord + 6);
        if (!functions.every(index => index >= tableBase && index < tableBase + tableSize)) continue;
        const draw = functions[4];
        if (runtime.tableEntry(draw)?.length === 2) draws.add(draw);
      }
    }
  }
  return draws.size === 1 ? draws.values().next().value : undefined;
}

export function installGoldroomHudDraw(ui: GoldroomMessageUI, runtime: XashClientRuntime, region: XashClientRegion): void {
  for (const [part, className] of Object.entries(classes) as [keyof typeof classes, string][]) {
    const index = findDrawIndex(runtime, region, className);
    const draw = index === undefined ? null : runtime.tableEntry(index);
    if (index === undefined || !draw) continue;
    runtime.replaceFunction(index, (self, time) => ui.hideGoldroomNativeHud?.(part) ? 1 : draw(self, time), 'iif');
  }
}
