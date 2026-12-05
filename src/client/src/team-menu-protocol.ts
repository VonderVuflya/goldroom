export interface ServerTeamMenu {
  kind: 'team' | 'ct' | 't';
  slots: number;
  duration: number;
  format: 'text' | 'vgui';
}

export interface ServerTextMenu {
  kind: 'generic';
  slots: number;
  duration: number;
  format: 'text';
  title: string;
  rows: { text: string; slot?: number }[];
}

export type ServerMenu = ServerTeamMenu | ServerTextMenu;
type MenuMessage = ServerMenu | { kind: 'pending' } | { kind: 'native' } | { kind: 'close' };

const textMenus = new Map<string, ServerTeamMenu['kind']>([
  ['#Team_Select', 'team'],
  ['#Team_Select_Spect', 'team'],
  ['#IG_Team_Select', 'team'],
  ['#IG_Team_Select_Spect', 'team'],
  ['#IG_VIP_Team_Select', 'team'],
  ['#IG_VIP_Team_Select_Spect', 'team'],
  ['#CT_Select', 'ct'],
  ['#Terrorist_Select', 't'],
]);

const vguiMenus = new Map<number, ServerTeamMenu['kind']>([[2, 'team'], [26, 't'], [27, 'ct']]);
const utf8 = new TextDecoder('utf-8', { fatal: true });
const cp1251 = new TextDecoder('windows-1251');

function parseTextMenu(source: string, slots: number, duration: number): ServerTextMenu | undefined {
  const lines = source.replace(/\\n/g, '\n').replace(/\\R/g, ' ').replace(/\\[rwdy]/g, '')
    .split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const rows: ServerTextMenu['rows'] = [];
  let title = '';
  let found = 0;
  for (const line of lines) {
    const option = /^([0-9])(?:[.)]\s*|\s+)(\S.*)$/.exec(line);
    if (option) {
      const slot = Number(option[1]) || 10;
      const bit = 1 << (slot - 1);
      if (found & bit) return undefined;
      found |= bit;
      rows.push({ text: option[2], slot });
    } else if (!rows.length && !title) {
      title = line;
    } else {
      rows.push({ text: line });
    }
  }
  if (!found || (found & slots) !== slots) return undefined;
  return { kind: 'generic', slots, duration, format: 'text', title: title || 'Игровое меню', rows };
}

export function createTeamMenuDecoder(localize?: (key: string) => string | undefined) {
  const fragments = new Uint8Array(2048);
  let length = 0;
  let chunks = 0;
  let nativeRemainder = false;

  function reset(): void {
    length = 0;
    chunks = 0;
    nativeRemainder = false;
  }

  function decode(name: string, payload: Uint8Array): MenuMessage | undefined {
    if (name === 'VGUIMenu') {
      reset();
      const kind = vguiMenus.get(payload[0]);
      if (!kind || payload.length === 2) return { kind: 'native' };
      const slots = payload.length >= 3 ? payload[1] | payload[2] << 8 : kind === 'team' ? 0x13 : 0x1f;
      if (!slots) return { kind: 'native' };
      const duration = payload.length >= 4 ? (payload[3] << 24) >> 24 : -1;
      return { kind, slots, duration, format: 'vgui' };
    }
    if (name !== 'ShowMenu') {
      if (name === 'InitHUD' || name === 'ResetHUD') reset();
      return undefined;
    }
    if (payload.length < 4) {
      reset();
      return { kind: 'native' };
    }

    const slots = payload[0] | payload[1] << 8;
    if (!slots) {
      reset();
      return { kind: 'close' };
    }
    const more = payload[3] !== 0;
    const end = payload.indexOf(0, 4);
    if (nativeRemainder || end === -1 || length + end - 4 > fragments.length || chunks >= 16) {
      reset();
      nativeRemainder = more;
      return { kind: 'native' };
    }

    fragments.set(payload.subarray(4, end), length);
    length += end - 4;
    if (more) {
      chunks++;
      return { kind: 'pending' };
    }

    const joined = fragments.subarray(0, length);
    reset();
    let source: string;
    try { source = utf8.decode(joined).trim(); }
    catch { source = cp1251.decode(joined).trim(); }
    const kind = textMenus.get(source);
    const duration = (payload[2] << 24) >> 24;
    if (kind) return { kind, slots, duration, format: 'text' };
    source = localize?.(source) ?? source;
    return parseTextMenu(source, slots, duration) ?? { kind: 'native' };
  }

  return { decode, reset };
}

export function teamMenuCommand(menu: ServerMenu, slot: number): string | undefined {
  if (!Number.isInteger(slot) || slot < 1 || slot > 10 || !(menu.slots & (1 << (slot - 1)))) return undefined;
  if (menu.format === 'text' || slot === 10) return `menuselect ${slot}`;
  return `${menu.kind === 'team' ? 'jointeam' : 'joinclass'} ${slot}`;
}

export function randomClassCommand(menu: ServerMenu): string | undefined {
  if (menu.kind !== 'ct' && menu.kind !== 't') return undefined;
  // Condition Zero adds one class and moves the game's random choice from 5 to 6.
  const randomChoice = teamMenuCommand(menu, 6) ?? teamMenuCommand(menu, 5);
  if (randomChoice) return randomChoice;
  const available = [1, 2, 3, 4].filter(slot => menu.slots & (1 << (slot - 1)));
  if (!available.length) return undefined;
  return teamMenuCommand(menu, available[Math.floor(Math.random() * available.length)]);
}
