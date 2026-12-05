import { sanitizePlayerName } from './commands.ts';

const PLAYER_NAME_KEY = 'player-name';

export interface PlayerProfile {
  id: string;
  nickname: string | null;
}

export function createPlayerName(input: Pick<HTMLInputElement, 'value'>, storage = (): Pick<Storage, 'getItem' | 'setItem'> => localStorage) {
  let storageKey = PLAYER_NAME_KEY;
  let initialValue = '';

  function read(key: string): string | null {
    try { return storage().getItem(key); }
    catch { return null; }
  }

  function load(profile?: PlayerProfile | null): void {
    storageKey = profile ? `${PLAYER_NAME_KEY}:${profile.id}` : PLAYER_NAME_KEY;
    const saved = read(storageKey);
    // Older room history entries only carried the ID and used the desktop cache.
    const value = saved ?? profile?.nickname ?? (profile ? read(PLAYER_NAME_KEY) : null);
    initialValue = input.value = value ? sanitizePlayerName(value) : '';
  }

  function persist(name: string): void {
    initialValue = input.value = name;
    try { storage().setItem(storageKey, name); }
    catch { /* Starting a match does not require saving the name. */ }
  }

  function get(): string {
    return sanitizePlayerName(input.value);
  }

  load();
  return {
    load,
    get,
    save(): string {
      const name = get();
      if (storageKey === PLAYER_NAME_KEY || input.value.trim() !== initialValue) persist(name);
      return name;
    },
    rename(value: string, runCommand: (command: string) => void): string {
      const name = sanitizePlayerName(value);
      runCommand(`name "${name}"`);
      persist(name);
      return name;
    },
  };
}
