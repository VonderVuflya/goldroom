export type MatchSide = 'ct' | 't';
type PlayerTeam = MatchSide | 'spectator';

export interface MatchPlayerInfo {
  name: string;
  local: boolean;
  spectator?: boolean;
}

export interface MatchRoster {
  scores: Readonly<Record<MatchSide, number | null>>;
  players: ReadonlyArray<{
    slot: number;
    name: string;
    team: PlayerTeam;
    alive: boolean | null;
    local: boolean;
  }>;
}

export interface MatchHudStateOptions {
  getPlayerInfo?: (slot: number) => MatchPlayerInfo | undefined;
  localize?: (key: string) => string | undefined;
}

export interface MatchHudMessage {
  at: number;
  text: string;
  name?: string;
  team?: PlayerTeam;
  channel?: string;
  notice?: boolean;
}

interface MatchHudName {
  name: string;
  team?: PlayerTeam;
}

export interface MatchHudKill {
  at: number;
  killer: MatchHudName | null;
  victim: MatchHudName;
  weapon: string;
  headshot: boolean;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const windows1251 = new TextDecoder('windows-1251');

function readString(bytes: Uint8Array, start: number): { value: string; next: number } | null {
  const end = bytes.indexOf(0, start);
  if (end === -1) return null;
  const encoded = bytes.subarray(start, end);
  let value: string;
  try { value = utf8.decode(encoded); }
  catch { value = windows1251.decode(encoded); }
  return { value, next: end + 1 };
}

function readStrings(bytes: Uint8Array, offset: number): string[] | null {
  const strings: string[] = [];
  while (offset < bytes.length) {
    const field = readString(bytes, offset);
    if (!field) return null;
    strings.push(field.value);
    offset = field.next;
  }
  return strings;
}

function cleanText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\r\n\t]+/g, ' ').trim();
}

function slotIsPlayer(slot: number): boolean {
  return slot >= 1 && slot <= 32;
}

function readTeam(team: string): PlayerTeam | undefined {
  switch (team.toUpperCase()) {
    case 'CT': return 'ct';
    case 'TERRORIST': return 't';
    case 'SPECTATOR': return 'spectator';
  }
}

const roundResults = new Set([
  '#CTs_Win', '#Terrorists_Win', '#Round_Draw', '#Target_Bombed', '#Bomb_Defused', '#Target_Saved',
  '#All_Hostages_Rescued', '#Hostages_Not_Rescued', '#VIP_Escaped', '#VIP_Assassinated', '#VIP_Not_Escaped',
  '#Terrorists_Escaped', '#CTs_PreventEscape', '#Escaping_Terrorists_Neutralized',
  '#Game_Commencing', '#Game_will_restart_in',
]);

const textLabels: Readonly<Record<string, string>> = {
  '#Game_Commencing': 'Матч начинается',
  '#Game_will_restart_in': 'Перезапуск через %s1 %s2',
  '#Game_second': 'сек.',
  '#Game_seconds': 'сек.',
  '#Game_connected': '%s1 подключается',
  '#Game_disconnected': '%s1 отключился',
  '#Game_join_ct': '%s1 присоединяется к CT',
  '#Game_join_terrorist': '%s1 присоединяется к T',
  '#Game_join_spectator': '%s1 переходит в наблюдатели',
  '#Game_unknown_command': 'Неизвестная команда',
  '#Name_change_at_respawn': 'Имя изменится после возрождения',
  '#Bomb_Planted': 'Бомба установлена',
  '#Bomb_Defused': 'Бомба обезврежена',
  '#Target_Bombed': 'Бомба взорвалась',
  '#Target_Saved': 'Время раунда истекло',
  '#CTs_Win': 'CT побеждают в раунде',
  '#Terrorists_Win': 'T побеждают в раунде',
  '#Round_Draw': 'Раунд завершён вничью',
  '#All_Hostages_Rescued': 'Заложники спасены',
  '#Hostages_Not_Rescued': 'Заложники не спасены',
  '#VIP_Escaped': 'VIP эвакуирован',
  '#VIP_Assassinated': 'VIP устранён',
  '#VIP_Not_Escaped': 'VIP не эвакуирован',
  '#Terrorists_Escaped': 'T покинули зону',
  '#CTs_PreventEscape': 'CT предотвратили побег',
  '#Escaping_Terrorists_Neutralized': 'Побег остановлен',
  '#Got_bomb': 'У вас бомба',
  '#Game_bomb_pickup': '%s1 подбирает бомбу',
  '#Game_bomb_drop': '%s1 роняет бомбу',
  '#Cstrike_Name_Change': '%s1 меняет имя на %s2',
  '#Follow_me': 'За мной',
};

const chatChannels: Readonly<Record<string, string>> = {
  '#Cstrike_Chat_All': '',
  '#Cstrike_Chat_AllDead': 'Погиб',
  '#Cstrike_Chat_AllSpec': 'Наблюдатель',
  '#Cstrike_Chat_Spec': 'Наблюдатели',
  '#Cstrike_Chat_CT': 'CT',
  '#Cstrike_Chat_T': 'T',
  '#Cstrike_Chat_CT_Dead': 'CT · Погиб',
  '#Cstrike_Chat_T_Dead': 'T · Погиб',
  '#Cstrike_Chat_CT_Loc': 'CT',
  '#Cstrike_Chat_T_Loc': 'T',
};

const restrictedChat = new Set([
  '#Cstrike_Chat_AllDead', '#Cstrike_Chat_AllSpec', '#Cstrike_Chat_Spec',
  '#Cstrike_Chat_CT_Dead', '#Cstrike_Chat_T_Dead',
]);

const BOMB_CLOCK = '#Goldroom_BombClock';
const KILL_LIFETIME = 8000;
const MAX_KILLS = 4;
const MAX_MESSAGES = 60;

function formatText(format: string, args: string[]): string {
  let next = 0;
  return format.replace(/%(?:s([1-4])?|d|%)/g, (token, index: string | undefined) => {
    if (token === '%%') return '%';
    return args[index ? Number(index) - 1 : next++] ?? '';
  });
}

export function createMatchHudState(options: MatchHudStateOptions = {}) {
  const scores: Record<MatchSide, number | null> = { ct: null, t: null };
  const teams = new Map<number, PlayerTeam>();
  const life = new Map<number, boolean>();
  let roundDeadline: number | null = null;
  let bombPlanted = false;
  let bombDeadline: number | null = null;
  let kills: MatchHudKill[] = [];
  let messages: MatchHudMessage[] = [];

  function reset(): void {
    scores.ct = scores.t = null;
    teams.clear();
    life.clear();
    roundDeadline = bombDeadline = null;
    bombPlanted = false;
    kills = [];
    messages = [];
  }

  function playerName(slot: number): string {
    return cleanText(options.getPlayerInfo?.(slot)?.name ?? '') || `Игрок ${slot}`;
  }

  function namedPlayer(slot: number): MatchHudName {
    return { name: playerName(slot), team: teams.get(slot) };
  }

  function roster(): MatchRoster {
    return {
      scores: { ...scores },
      players: [...teams].map(([slot, team]) => {
        const info = options.getPlayerInfo?.(slot);
        return {
          slot,
          team,
          name: cleanText(info?.name ?? '') || `Игрок ${slot}`,
          alive: team === 'spectator' ? null : life.get(slot) ?? null,
          local: info?.local ?? false,
        };
      }),
    };
  }

  function addMessage(message: MatchHudMessage): boolean {
    if (!message.text) return false;
    messages = [...messages.slice(1 - MAX_MESSAGES), message];
    return true;
  }

  function lookup(key: string): string | undefined {
    return Object.hasOwn(textLabels, key) ? textLabels[key] : options.localize?.(key);
  }

  function radioMessage(sender: string, args: string[], now: number): boolean {
    const [format, ...radioArgs] = args;
    const slot = Number(sender);
    if (!/^\d{1,2}$/.test(sender) || !slotIsPlayer(slot) || !format || radioArgs.length < 2) return false;
    if (format === '#Game_radio' || format === '#Game_radio_location') {
      const location = format === '#Game_radio_location' ? radioArgs[1] : undefined;
      const message = location === undefined ? radioArgs[1] : radioArgs[2];
      if (!message) return false;
      const text = message.startsWith('#') ? lookup(message) : message;
      if (!text) return false;
      const name = cleanText(radioArgs[0]) || playerName(slot);
      const channel = location ? `Рация · ${cleanText(lookup(location) ?? location)}` : 'Рация';
      return addMessage({ at: now, text: cleanText(text), name, team: teams.get(slot), channel });
    }
    const template = format.startsWith('#') ? lookup(format) : format;
    if (!template) return false;
    const text = cleanText(formatText(template, radioArgs.map((arg, index) => index > 0 ? lookup(arg) ?? arg : arg)));
    return addMessage({ at: now, text, channel: 'Рация' });
  }

  function textMessage(payload: Uint8Array, now: number): boolean {
    const fields = readStrings(payload, 1);
    if (!fields?.length) return false;
    const [format, ...args] = fields;
    if (format === BOMB_CLOCK) {
      if (payload[0] !== 1 || !/^\d{1,5}$/.test(args[0] ?? '')) return false;
      const seconds = Number(args[0]);
      roundDeadline = null;
      bombPlanted = seconds > 0;
      bombDeadline = bombPlanted ? now + seconds * 1000 : null;
      return true;
    }
    if (format === '#Bomb_Planted') bombPlanted = true;
    if (roundResults.has(format)) {
      bombPlanted = false;
      bombDeadline = roundDeadline = null;
    }
    const destination = payload[0];
    if (destination === 5) return radioMessage(format, args, now);
    if (destination !== 1 && destination !== 3 && destination !== 4) return false;
    const template = format.startsWith('#') ? lookup(format) : format;
    if (!template) return false;
    const text = cleanText(args.length ? formatText(template, args.map(arg => arg.startsWith('#') ? lookup(arg) ?? arg : arg)) : template);
    return addMessage({ at: now, text, notice: destination === 4 });
  }

  function canReceiveRestrictedChat(): boolean {
    for (const [slot, team] of teams) {
      const info = options.getPlayerInfo?.(slot);
      if (info?.local) return info.spectator === true || team === 'spectator' || life.get(slot) === false;
    }
    return false;
  }

  function sayText(payload: Uint8Array, now: number): boolean {
    const fields = readStrings(payload, 1);
    if (!fields?.length) return false;
    const slot = payload[0];
    const [format, ...args] = fields;
    if (Object.hasOwn(chatChannels, format)) {
      if (!slotIsPlayer(slot) || args.length < 2) return false;
      if (restrictedChat.has(format) && !canReceiveRestrictedChat()) return false;
      const name = cleanText(args[0]) || playerName(slot);
      const place = args[2] && cleanText(lookup(args[2]) ?? args[2]);
      const channel = [chatChannels[format], place].filter(Boolean).join(' · ');
      return addMessage({ at: now, text: cleanText(args[1]), name, team: teams.get(slot), channel });
    }
    const template = format.startsWith('#') ? lookup(format) : format;
    if (!template) return false;
    const text = cleanText(args.length ? formatText(template, args) : template);
    return addMessage({ at: now, text });
  }

  function accept(name: string, payload: Uint8Array, now: number): boolean {
    switch (name) {
      case 'InitHUD':
        reset();
        break;
      case 'TeamInfo': {
        const slot = payload[0];
        const field = readString(payload, 1);
        if (!slotIsPlayer(slot) || !field || field.next !== payload.length) break;
        const team = readTeam(field.value);
        if (team) teams.set(slot, team);
        else if (field.value === 'UNASSIGNED' || field.value === '') teams.delete(slot);
        else break;
        if (!team || team === 'spectator') life.delete(slot);
        break;
      }
      case 'TeamScore': {
        const field = readString(payload, 0);
        if (!field || field.next + 2 !== payload.length) break;
        const team = readTeam(field.value);
        const score = new DataView(payload.buffer, payload.byteOffset + field.next, 2).getInt16(0, true);
        if ((team === 'ct' || team === 't') && score >= 0) scores[team] = score;
        break;
      }
      case 'ScoreAttrib':
        if (payload.length === 2 && slotIsPlayer(payload[0])) life.set(payload[0], (payload[1] & 1) === 0);
        break;
      case 'RoundTime':
        if (payload.length === 2) {
          const seconds = new DataView(payload.buffer, payload.byteOffset, 2).getInt16(0, true);
          roundDeadline = now + Math.max(0, seconds) * 1000;
        }
        break;
      case 'BombDrop':
        if ((payload.length === 7 || payload.length === 13) && payload.at(-1) === 1) bombPlanted = true;
        break;
      case 'DeathMsg': {
        const [killer, victim, headshot] = payload;
        const weapon = readString(payload, 3);
        if (!weapon || !slotIsPlayer(victim)) break;
        life.set(victim, false);
        kills = [...kills.slice(1 - MAX_KILLS), {
          at: now,
          killer: slotIsPlayer(killer) && killer !== victim ? namedPlayer(killer) : null,
          victim: namedPlayer(victim),
          weapon: cleanText(weapon.value).replace(/^weapon_/, ''),
          headshot: (headshot & 1) === 1,
        }];
        return true;
      }
      case 'TextMsg': return textMessage(payload, now);
      case 'SayText': return sayText(payload, now);
    }
    return false;
  }

  function view(now: number) {
    const deadline = bombPlanted ? bombDeadline : roundDeadline;
    return {
      clock: bombPlanted ? 'bomb' : 'round',
      seconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000)),
      kills: kills.filter(kill => now - kill.at < KILL_LIFETIME),
      messages,
    } as const;
  }

  return { reset, accept, view, roster };
}
