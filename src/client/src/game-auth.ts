const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function gameAuth(location: URL, code: string | null) {
  const room = /^\/game\/(\d{4,5})\//.exec(location.pathname)?.[1];
  const endpoint = room ? `/public/game/${room}/` : null;
  let pending = code;
  const required = Boolean(code || (room && history.state?.cs16AccountRoom === room));

  async function request(action: string, body?: { code: string }) {
    if (!endpoint) throw new Error('Open the game from the control panel again.');
    const response = await fetch(endpoint + action, {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: body && { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || 'Game sign-in failed.');
    return result;
  }

  return {
    async activate(): Promise<string | null> {
      if (!pending) return null;
      if (!TOKEN.test(pending)) throw new Error('Invalid game sign-in link.');
      const { nickname } = await request('activate', { code: pending });
      pending = null;
      history.replaceState({ ...history.state, cs16AccountRoom: room }, '');
      return typeof nickname === 'string' ? nickname : null;
    },
    async ticket(): Promise<string | null> {
      if (!required) return null;
      const { ticket } = await request('ticket');
      if (typeof ticket !== 'string' || !TOKEN.test(ticket))
        throw new Error('Invalid game sign-in response.');
      return ticket;
    },
  };
}
