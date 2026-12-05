import { roomChanged, type LiveRoom } from './assets.ts';

export interface RoundRoom extends LiveRoom {
  gameAdmin: boolean;
}

interface MatchRoomOptions {
  readRoom(signal: AbortSignal): Promise<LiveRoom | null>;
  readRound?(round: number): Promise<RoundRoom | null>;
  setAdmin(allowed: boolean): void;
  rejoin(map: string): void;
}

const roundEnd = new TextEncoder().encode('\x01#Goldroom_RoundEnd\0');
const decoder = new TextDecoder();

export function createMatchRoomState(initial: LiveRoom, options: MatchRoomOptions) {
  let previous = initial;
  let active = false;
  let generation = 0;
  let lastRound = 0;
  let recovery: AbortController | undefined;
  let rejoining = false;

  function applyRoom(current: LiveRoom): boolean {
    if (roomChanged(previous, current)) {
      rejoining = true;
      options.rejoin(current.map);
      return true;
    }
    if (current.instanceId) previous = current;
    return false;
  }

  function setActive(value: boolean): void {
    if (active === value) return;
    active = value;
    generation++;
    if (active) recovery?.abort();
  }

  async function refreshRound(round: number, currentGeneration: number): Promise<void> {
    let state: RoundRoom | null | undefined;
    try { state = await options.readRound?.(round); }
    catch { state = null; }
    if (rejoining || currentGeneration !== generation || round !== lastRound) return;
    if (!state || !applyRoom(state)) options.setAdmin(state?.gameAdmin === true);
  }

  function onMessage(name: string, payload: Uint8Array): boolean {
    if (name !== 'TextMsg' || !roundEnd.every((byte, index) => byte === payload[index])) return false;
    if (!active || rejoining || !options.readRound || payload.at(-1) !== 0) return true;
    const value = decoder.decode(payload.subarray(roundEnd.length, -1));
    if (!/^[1-9][0-9]{0,9}$/.test(value)) return true;
    const round = Number(value);
    if (round <= lastRound || round > 2_147_483_647) return true;
    lastRound = round;
    void refreshRound(round, generation);
    return true;
  }

  async function recover(): Promise<void> {
    if (active || (recovery && !recovery.signal.aborted) || rejoining) return;
    const controller = new AbortController();
    recovery = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    try {
      // The old snapshot can briefly survive a map transition or process exit.
      while (!signal.aborted) {
        const current = await options.readRoom(signal);
        if (signal.aborted || (current && applyRoom(current))) return;
        await new Promise(resolve => setTimeout(resolve, 2_000));
      }
    } finally {
      if (recovery === controller) recovery = undefined;
    }
  }

  return { setActive, onMessage, recover };
}
