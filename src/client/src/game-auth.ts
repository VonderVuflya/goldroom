import type { PlayerProfile } from './player';
import { readLiveRoom } from './assets.ts';
import type { RoundRoom } from './match-room-state.ts';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function gameAuth(location: URL, code: string | null) {
  const room = /^\/game\/(\d{4,5})\//.exec(location.pathname)?.[1];
  const endpoint = room ? `/public/game/${room}/` : null;
  let pending = code;
  const saved = room && history.state?.cs16AccountRoom === room ? history.state : null;
  let profile: PlayerProfile | null = typeof saved?.cs16AccountId === 'string'
    ? { id: saved.cs16AccountId, nickname: typeof saved.cs16AccountNickname === 'string' ? saved.cs16AccountNickname : null }
    : null;

  async function request(action: string, body: object) {
    if (!endpoint) throw new Error('Open the game from the control panel again.');
    const response = await fetch(endpoint + action, {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || 'Game sign-in failed.');
    return result;
  }

  return {
    hasRoom: endpoint !== null,
    openVoice(roleToken: string): WebSocket {
      if (!endpoint) throw new Error('Open the game from the control panel again.');
      const url = new URL(endpoint + 'voice', location);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      return new WebSocket(url, ['cs16-voice', roleToken]);
    },
    async activate(): Promise<PlayerProfile | null> {
      if (!pending) return profile;
      if (!TOKEN.test(pending)) throw new Error('Invalid game sign-in link.');
      const { id, nickname } = await request('activate', { code: pending });
      if (typeof id !== 'string' || typeof nickname !== 'string')
        throw new Error('Invalid game sign-in response.');
      profile = { id, nickname };
      pending = null;
      history.replaceState({ ...history.state, cs16AccountRoom: room, cs16AccountId: id, cs16AccountNickname: nickname }, '');
      return profile;
    },
    async ticket(): Promise<{ ticket: string; roleToken: string } | null> {
      if (!endpoint) return null;
      const { ticket, roleToken } = await request('ticket', { id: profile?.id ?? null });
      if (typeof ticket !== 'string' || !TOKEN.test(ticket) ||
          typeof roleToken !== 'string' || !TOKEN.test(roleToken))
        throw new Error('Invalid game connection response.');
      return { ticket, roleToken };
    },
    async roundState(roleToken: string, round: number): Promise<RoundRoom | null> {
      const response = await request('round-state', { token: roleToken, round });
      const state = readLiveRoom(response);
      return state && { ...state, gameAdmin: response?.gameAdmin === true };
    },
  };
}
