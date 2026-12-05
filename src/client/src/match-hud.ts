import './match-hud.css';
import { createMatchHudState } from './match-hud-state.ts';
import type { MatchHudKill, MatchHudMessage, MatchHudStateOptions, MatchRoster } from './match-hud-state.ts';

export type { MatchPlayerInfo, MatchRoster } from './match-hud-state.ts';

interface MatchHudOptions extends MatchHudStateOptions {
  onRoster?: (roster: MatchRoster) => void;
  weaponIcon?: (weapon: string) => string | undefined;
}

const weaponNames: Readonly<Record<string, string>> = {
  ak47: 'AK-47', aug: 'AUG', awp: 'AWP', deagle: 'Desert Eagle', elite: 'Dual Elites',
  famas: 'FAMAS', fiveseven: 'Five-SeveN', g3sg1: 'G3SG1', galil: 'Galil',
  glock18: 'Glock 18', hegrenade: 'Граната', knife: 'Нож', m249: 'M249', m3: 'M3',
  m4a1: 'M4A1', mac10: 'MAC-10', mp5navy: 'MP5', p228: 'P228', p90: 'P90',
  scout: 'Scout', sg550: 'SG 550', sg552: 'SG 552', tmp: 'TMP', ump45: 'UMP45',
  usp: 'USP', xm1014: 'XM1014', c4: 'C4', world: 'Окружение', worldspawn: 'Окружение',
  teammate: 'Огонь по своим',
};

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, value?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function replaceText(element: HTMLElement, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

function labeledList(className: string, label: string): HTMLOListElement {
  const list = node('ol', className);
  list.setAttribute('aria-label', label);
  list.hidden = true;
  return list;
}

function makeTeam(side: 'ct' | 't') {
  const container = node('div', 'match-hud-team');
  container.dataset.team = side;
  const score = node('span', 'match-hud-score', '—');
  score.setAttribute('role', 'group');
  score.setAttribute('aria-label', side === 'ct' ? 'Счёт спецназа' : 'Счёт террористов');
  const markers = node('span', 'match-hud-markers');
  markers.setAttribute('role', 'img');
  container.append(...(side === 'ct' ? [markers, score] : [score, markers]));

  let markerKey: string | undefined;
  function updatePlayers(players: MatchRoster['players']): void {
    const states = [...players].sort((a, b) => a.slot - b.slot).map(player =>
      player.alive === null ? 'unknown' : player.alive ? 'alive' : 'dead');
    const key = states.join(',');
    if (markerKey === key) return;
    markerKey = key;
    const alive = states.filter(life => life === 'alive').length;
    const dead = states.filter(life => life === 'dead').length;
    const unknown = states.length - alive - dead;
    const name = side === 'ct' ? 'Спецназ' : 'Террористы';
    markers.setAttribute('aria-label', `${name}. В живых: ${alive}, погибли: ${dead}${unknown ? `, состояние неизвестно: ${unknown}` : ''}`);
    markers.replaceChildren(...states.map(life => {
      const marker = node('span', 'match-hud-marker');
      marker.dataset.life = life;
      return marker;
    }));
  }

  return { container, score, updatePlayers };
}

function killRow(kill: MatchHudKill, weaponIcon?: MatchHudOptions['weaponIcon']): HTMLLIElement {
  const row = node('li', 'match-hud-kill');
  if (kill.killer) {
    const killer = node('bdi', 'match-hud-name', kill.killer.name);
    killer.dataset.team = kill.killer.team ?? '';
    row.append(killer);
  }
  const weapon = node('span', 'match-hud-weapon');
  const label = (Object.hasOwn(weaponNames, kill.weapon) ? weaponNames[kill.weapon] : kill.weapon) || '—';
  const icon = weaponIcon?.(kill.weapon);
  if (icon) {
    const image = node('img', 'match-hud-weapon-icon');
    image.alt = label;
    image.title = label;
    image.addEventListener('error', () => { weapon.textContent = label; }, { once: true });
    image.src = icon;
    weapon.append(image);
  } else {
    weapon.textContent = label;
  }
  row.append(weapon);
  if (kill.headshot) {
    const mark = node('span', 'match-hud-headshot', '⊙');
    mark.title = 'Попадание в голову';
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', mark.title);
    row.append(mark);
  }
  const victim = node('bdi', 'match-hud-name', kill.victim.name);
  victim.dataset.team = kill.victim.team ?? '';
  row.append(victim);
  return row;
}

function messageRow(message: MatchHudMessage): HTMLLIElement {
  const row = node('li', 'match-hud-message');
  if (message.channel) row.append(node('span', 'match-hud-channel', message.channel));
  if (message.name) {
    const name = node('bdi', 'match-hud-name', message.name);
    name.dataset.team = message.team ?? '';
    row.append(name, ': ');
  }
  row.append(node('bdi', 'match-hud-message-text', message.text));
  return row;
}

function renderList<T>(list: HTMLOListElement, makeRow: (item: T) => HTMLLIElement) {
  let previous: readonly T[] = [];
  return (items: readonly T[]) => {
    if (previous.length === items.length && previous.every((item, index) => item === items[index])) return;
    const tail = list.lastElementChild;
    const atBottom = !tail || list.scrollTop + list.clientHeight >= list.scrollHeight - 8;
    const index = previous.length ? items.indexOf(previous[0]) : -1;
    if (index === 0 && previous.every((item, i) => item === items[i])) {
      list.append(...items.slice(previous.length).map(makeRow));
    } else {
      list.replaceChildren(...items.map(makeRow));
    }
    list.hidden = items.length === 0;
    if (atBottom) list.scrollTop = list.scrollHeight;
    previous = items;
  };
}

function timeText(seconds: number | null): string {
  if (seconds === null) return '—:—';
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function installMatchHud(options: MatchHudOptions = {}) {
  const state = createMatchHudState(options);
  const root = node('div', 'match-hud');
  root.lang = 'ru';
  root.hidden = true;
  const board = node('section', 'match-hud-board');
  board.setAttribute('aria-label', 'Счёт и время матча');
  const ct = makeTeam('ct');
  const t = makeTeam('t');
  const clock = node('div', 'match-hud-clock');
  clock.setAttribute('role', 'group');
  clock.setAttribute('aria-label', 'Время раунда');
  const timer = node('strong', 'match-hud-time', '—:—');
  clock.append(timer);
  board.append(ct.container, clock, t.container);

  const feed = labeledList('match-hud-feed', 'Устранения');
  const chat = labeledList('match-hud-chat', 'Последние сообщения');
  const notice = node('p', 'match-hud-notice');
  notice.hidden = true;
  notice.setAttribute('role', 'status');
  root.append(board, feed, notice, chat);
  document.body.append(root);

  const history = labeledList('match-hud-history', 'История чата');
  history.setAttribute('role', 'log');
  history.tabIndex = 0;
  const dialog = document.querySelector<HTMLDialogElement>('#game-chat');
  dialog?.prepend(history);

  const renderFeed = renderList<MatchHudKill>(feed, kill => killRow(kill, options.weaponIcon));
  const renderChat = renderList(chat, messageRow);
  const renderHistory = renderList(history, messageRow);
  let rosterKey = '';
  let active = false;
  let chatOpen = false;
  let showChat = true;
  let queued = false;
  let tick: number | undefined;

  function render(): void {
    const roster = state.roster();
    if (options.onRoster) {
      const key = JSON.stringify(roster);
      if (key !== rosterKey) {
        rosterKey = key;
        options.onRoster(roster);
      }
    }
    root.hidden = !active;
    if (!active) {
      renderFeed([]);
      renderChat([]);
      renderHistory([]);
      notice.hidden = true;
      return;
    }
    for (const [side, team] of [['ct', ct], ['t', t]] as const) {
      const players = roster.players.filter(player => player.team === side);
      replaceText(team.score, String(roster.scores[side] ?? '—'));
      team.updatePlayers(players);
    }

    const now = performance.now();
    const { clock: mode, seconds, kills, messages } = state.view(now);
    if (clock.dataset.clock !== mode) {
      clock.dataset.clock = mode;
      clock.setAttribute('aria-label', mode === 'bomb' ? 'Время до взрыва' : 'Время раунда');
    }
    replaceText(timer, timeText(seconds));
    renderFeed(kills);

    const latestNotice = messages.filter(message => message.notice && now - message.at < 4400).at(-1);
    replaceText(notice, latestNotice?.text ?? '');
    notice.hidden = !latestNotice;
    const chatMessages = messages.filter(message => !message.notice);
    renderChat(showChat && !chatOpen ? chatMessages.filter(message => now - message.at < 12000).slice(-4) : []);
    renderHistory(chatOpen ? messages : []);
  }

  function scheduleRender(): void {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      render();
    });
  }

  return {
    setActive(value: boolean): void {
      if (value !== active) {
        active = value;
        if (active) tick = window.setInterval(render, 250);
        else {
          window.clearInterval(tick);
          tick = undefined;
        }
      }
      if (!active) {
        state.reset();
        chatOpen = false;
      }
      scheduleRender();
    },
    setShowChat(show: boolean): void {
      showChat = show;
      scheduleRender();
    },
    setChatOpen(open: boolean): void {
      chatOpen = open;
      scheduleRender();
    },
    reset(): void {
      state.reset();
      scheduleRender();
    },
    onUserMessage(name: string, payload: Uint8Array): boolean {
      const handled = state.accept(name, payload, performance.now());
      scheduleRender();
      return handled;
    },
  };
}
