const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function gameAuth(location: URL, code: string | null) {
  const room = /^\/game\/(\d{4,5})\//.exec(location.pathname)?.[1];
  const endpoint = room ? `/public/game/${room}/` : null;
  let pending = code;
  let accountId = room && history.state?.cs16AccountRoom === room ? history.state?.cs16AccountId : null;

  async function request(action: string, body: object) {
    if (!endpoint) throw new Error('Open the game from the control panel again.');
    const response = await fetch(endpoint + action, {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(action === 'role' ? 1500 : 6000),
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
    async activate(): Promise<string | null> {
      if (!pending) return null;
      if (!TOKEN.test(pending)) throw new Error('Invalid game sign-in link.');
      const { id, nickname } = await request('activate', { code: pending });
      if (typeof id !== 'string' || typeof nickname !== 'string')
        throw new Error('Invalid game sign-in response.');
      accountId = id;
      pending = null;
      history.replaceState({ ...history.state, cs16AccountRoom: room, cs16AccountId: id }, '');
      return nickname;
    },
    async ticket(): Promise<{ ticket: string; roleToken: string } | null> {
      if (!endpoint) return null;
      const { ticket, roleToken } = await request('ticket', { id: typeof accountId === 'string' ? accountId : null });
      if (typeof ticket !== 'string' || !TOKEN.test(ticket) ||
          typeof roleToken !== 'string' || !TOKEN.test(roleToken))
        throw new Error('Invalid game connection response.');
      return { ticket, roleToken };
    },
    async role(roleToken: string): Promise<boolean> {
      const response = await request('role', { token: roleToken });
      return response?.gameAdmin === true;
    },
  };
}
