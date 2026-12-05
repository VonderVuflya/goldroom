import { installGoldroomHudDraw, type XashClientRegion } from './goldroom-hud-draw.ts';

export interface GoldroomPlayerInfo {
  name: string;
  local: boolean;
  spectator: boolean;
}

export interface GoldroomMessageUI {
  // true mirrors an owned presentation, and -1 waits for the next ShowMenu packet.
  onGoldroomUserMessage?(name: string, payload: Uint8Array): boolean | -1 | void;
  getGoldroomPlayerInfo?(slot: number): GoldroomPlayerInfo | undefined;
  installGoldroomHudText?(runtime: XashClientRuntime, engineFunctions: number, redrawIndex: number): void;
  hideGoldroomNativeHud?(part: 'timer' | 'scoreboard'): boolean;
}

type WasmFunction = (...args: number[]) => number;

export interface XashClientRuntime {
  heap(): Uint8Array;
  tableEntry(index: number): WasmFunction | null;
  replaceFunction(index: number, callback: WasmFunction, signature: string): void;
  addFunction(callback: WasmFunction, signature: string): number;
  stackSave(): number;
  stackRestore(pointer: number): void;
  stackAlloc(size: number): number;
}

// wasm32 offsets in Xash's engine/cdll_int.h, client interface version 7.
const hookUserMsgOffset = 72;
const getPlayerInfoOffset = 84;
const getCvarPointerOffset = 288;
const playerInfoSize = 32;
const cvarValueOffset = 12;
const maxUserMessageLength = 2048;
const observedMessages = new Set([
  'InitHUD', 'ResetHUD', 'TeamInfo', 'ScoreInfo', 'ScoreAttrib', 'TeamScore',
  'RoundTime', 'ShowTimer', 'HideWeapon', 'DeathMsg', 'SayText', 'ShowMenu', 'VGUIMenu',
  'TextMsg', 'BombDrop', 'BombPickup', 'StatusIcon', 'StatusText', 'StatusValue',
]);
const suppressedMessages = new Set(['SayText', 'TextMsg', 'ShowMenu', 'VGUIMenu']);
const deathNoticeCvar = new TextEncoder().encode('hud_deathnotice_time\0');
const utf8 = new TextDecoder('utf-8', { fatal: true });
const cp1251 = new TextDecoder('windows-1251');

function nativeString(heap: Uint8Array, pointer: number, limit: number): string {
  if (pointer <= 0 || pointer >= heap.length) return '';
  const bytes = heap.subarray(pointer, pointer + limit);
  const terminator = bytes.indexOf(0);
  const value = terminator < 0 ? bytes : bytes.subarray(0, terminator);
  try { return utf8.decode(value); }
  catch { return cp1251.decode(value); }
}

export function installGoldroomUserMessages(
  ui: GoldroomMessageUI,
  runtime: XashClientRuntime,
  initializeIndex: number,
  redrawIndex?: number,
  region?: XashClientRegion,
): void {
  const initialize = runtime.tableEntry(initializeIndex);
  if (!initialize) return;

  const heap = runtime.heap;
  const data = () => new DataView(heap().buffer);
  const tableEntry = (address: number) => runtime.tableEntry(data().getUint32(address, true));
  const hookedRegistrars = new Set<number>();
  const bufferedMenu: Uint8Array[] = [];
  let bufferedBytes = 0;
  let reportedError = false;
  let hudTextInstalled = false;
  let hudDrawInstalled = false;

  function withStack<T>(size: number, use: (pointer: number) => T): T {
    const stack = runtime.stackSave();
    try { return use(runtime.stackAlloc(size)); }
    finally { runtime.stackRestore(stack); }
  }

  function clearMenu(): void {
    bufferedMenu.length = 0;
    bufferedBytes = 0;
  }

  function wrapHandler(name: string, native: WasmFunction, getCvar: WasmFunction | null): number {
    return runtime.addFunction((namePointer, size, payloadPointer) => {
      const currentHeap = heap();
      if (size >= maxUserMessageLength || size < 0 || payloadPointer < 0 || payloadPointer + size > currentHeap.length) {
        return native(namePointer, size, payloadPointer);
      }
      if (name === 'InitHUD' || name === 'ResetHUD') clearMenu();

      let handled: boolean | -1 | void = undefined;
      try {
        handled = ui.onGoldroomUserMessage?.(name, currentHeap.slice(payloadPointer, payloadPointer + size));
      } catch (error) {
        if (!reportedError) console.error('Goldroom game message handler failed:', error);
        reportedError = true;
      }

      if (name === 'ShowMenu') {
        if (handled === -1 && bufferedMenu.length < 16 && bufferedBytes + size <= 4096) {
          bufferedMenu.push(heap().slice(payloadPointer, payloadPointer + size));
          bufferedBytes += size;
          return 1;
        }
        if (handled !== true) {
          for (const fragment of bufferedMenu) {
            withStack(fragment.length, (pointer) => {
              heap().set(fragment, pointer);
              native(namePointer, fragment.length, pointer);
            });
          }
        }
        clearMenu();
      }

      if (handled === true && suppressedMessages.has(name)) return 1;
      if (handled === true && name === 'DeathMsg' && getCvar) {
        const cvar = withStack(deathNoticeCvar.length, (pointer) => {
          heap().set(deathNoticeCvar, pointer);
          return getCvar(pointer);
        });
        if (cvar) {
          // Keep the native spectator, scoreboard, audio and console effects.
          // An already expired notice is removed before the next native draw.
          const valueAddress = cvar + cvarValueOffset;
          const previous = data().getUint32(valueAddress, true);
          data().setFloat32(valueAddress, -1, true);
          try { return native(namePointer, size, payloadPointer); }
          finally { data().setUint32(valueAddress, previous, true); }
        }
      }
      return native(namePointer, size, payloadPointer);
    }, 'iiii');
  }

  runtime.replaceFunction(initializeIndex, (engine, version) => {
    if (version !== 7) return initialize(engine, version);
    clearMenu();
    if (!hudDrawInstalled && region) {
      installGoldroomHudDraw(ui, runtime, region);
      hudDrawInstalled = true;
    }
    if (!hudTextInstalled && redrawIndex && ui.installGoldroomHudText) {
      hudTextInstalled = true;
      try { ui.installGoldroomHudText(runtime, engine, redrawIndex); }
      catch (error) { console.error('Goldroom HUD text integration failed:', error); }
    }

    const getPlayerInfo = tableEntry(engine + getPlayerInfoOffset);
    if (getPlayerInfo) {
      ui.getGoldroomPlayerInfo = (slot) => {
        if (!Number.isInteger(slot) || slot < 1 || slot > 255) return;
        return withStack(playerInfoSize, (pointer) => {
          getPlayerInfo(slot, pointer);
          const bytes = heap();
          const name = nativeString(bytes, data().getUint32(pointer, true), 128);
          if (name) return { name, local: !!bytes[pointer + 6], spectator: !!bytes[pointer + 7] };
        });
      };
    }

    const hookIndex = data().getUint32(engine + hookUserMsgOffset, true);
    const hook = runtime.tableEntry(hookIndex);
    if (hook && !hookedRegistrars.has(hookIndex)) {
      const getCvar = tableEntry(engine + getCvarPointerOffset);
      const wrappers = new Map<string, Map<number, number>>();
      runtime.replaceFunction(hookIndex, (namePointer, handlerIndex) => {
        const name = nativeString(heap(), namePointer, 32);
        if (!handlerIndex || !observedMessages.has(name)) return hook(namePointer, handlerIndex);
        let handlers = wrappers.get(name);
        if (!handlers) wrappers.set(name, handlers = new Map());
        let wrapped = handlers.get(handlerIndex);
        if (!wrapped) {
          const handler = runtime.tableEntry(handlerIndex);
          if (!handler) return hook(namePointer, handlerIndex);
          wrapped = wrapHandler(name, handler, getCvar);
          handlers.set(handlerIndex, wrapped);
        }
        return hook(namePointer, wrapped);
      }, 'iii');
      hookedRegistrars.add(hookIndex);
    }
    return initialize(engine, version);
  }, 'iii');
}
