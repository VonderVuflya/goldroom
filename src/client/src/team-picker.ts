import './team-picker.css';
import { createTeamMenuDecoder, teamMenuCommand, type ServerMenu } from './team-menu-protocol';

type Side = 'ct' | 't';

interface TeamRoster {
  scores: Readonly<Record<Side, number | null>>;
  players: readonly { name: string; team: Side | 'spectator'; local: boolean }[];
}

interface PickerOptions {
  beforeOpen?(): boolean | void;
  localize?(key: string): string | undefined;
}

const sides = {
  ct: { name: 'Спецназ', short: 'CT', slot: 2, classes: ['SEAL Team 6', 'GSG 9', 'SAS', 'GIGN', 'Спецназ'] },
  t: { name: 'Террористы', short: 'T', slot: 1, classes: ['Phoenix', 'Elite Crew', 'Arctic Avengers', 'Guerrilla Warfare', 'Militia'] },
};

function shortcut(slot: number): HTMLElement {
  const key = document.createElement('kbd');
  key.textContent = String(slot % 10);
  key.setAttribute('aria-hidden', 'true');
  return key;
}

function createChoice(label: string, slot: number, choose: (slot: number) => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-keyshortcuts', String(slot % 10));
  button.append(shortcut(slot), document.createTextNode(label));
  button.addEventListener('click', () => choose(slot));
  return button;
}

function createSide(side: Side, choose: (slot: number) => void) {
  const { name, short, slot } = sides[side];
  const card = document.createElement('section');
  card.className = 'team-picker-card';
  card.dataset.side = side;
  card.setAttribute('aria-label', name);
  // Only game or application constants are interpolated into the markup.
  card.innerHTML = `
    <div class="team-picker-banner">
      <div class="team-picker-score" aria-label="Выигранные раунды"></div>
      <div class="team-picker-side"><span>${short}</span><h2>${name}</h2></div>
    </div>
    <div class="team-picker-roster">
      <p class="team-picker-roster-label">Состав <span></span></p>
      <ul aria-label="Игроки команды"></ul>
      <p class="team-picker-roster-empty">Пока нет игроков</p>
    </div>`;
  const button = createChoice(`Играть за команду ${short}`, slot, choose);
  button.className = 'team-picker-join';
  card.append(button);
  return {
    card, button,
    score: card.querySelector<HTMLElement>('.team-picker-score')!,
    count: card.querySelector<HTMLElement>('.team-picker-roster-label span')!,
    names: card.querySelector('ul')!,
    empty: card.querySelector<HTMLElement>('.team-picker-roster-empty')!,
  };
}

export function installTeamPicker(runCommand: (command: string) => void, options: PickerOptions = {}) {
  const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const dialog = document.createElement('dialog');
  dialog.id = 'team-picker';
  dialog.lang = 'ru';
  dialog.setAttribute('aria-labelledby', 'team-picker-title');
  dialog.innerHTML = `
    <header class="team-picker-header">
      <h1 id="team-picker-title" tabindex="-1"></h1>
      <button class="team-picker-close" type="button" aria-label="Закрыть выбор" aria-keyshortcuts="Escape 0">Esc</button>
    </header>
    <div class="team-picker-teams"></div>
    <footer class="team-picker-alternatives"></footer>
    <div class="team-picker-classes" hidden></div>
    <div class="team-picker-generic" hidden></div>`;
  document.body.append(dialog);

  const title = dialog.querySelector<HTMLElement>('#team-picker-title')!;
  const closeButton = dialog.querySelector<HTMLButtonElement>('.team-picker-close')!;
  const teams = dialog.querySelector<HTMLElement>('.team-picker-teams')!;
  const alternatives = dialog.querySelector<HTMLElement>('.team-picker-alternatives')!;
  const classes = dialog.querySelector<HTMLElement>('.team-picker-classes')!;
  const generic = dialog.querySelector<HTMLElement>('.team-picker-generic')!;
  const cards = { ct: createSide('ct', choose), t: createSide('t', choose) };
  const auto = createChoice('Автовыбор', 5, choose);
  const spectator = createChoice('Наблюдать', 6, choose);
  const vip = createChoice('Играть за VIP', 3, choose);
  teams.append(cards.ct.card, cards.t.card);
  alternatives.append(auto, spectator, vip);
  const decoder = createTeamMenuDecoder(options.localize);
  const consumedKeys = new Set<string>();
  let current: ServerMenu | undefined;
  let expiry: number | undefined;
  let restorePointer = false;

  function close(relock: boolean, continuing = false): void {
    window.clearTimeout(expiry);
    current = undefined;
    const shouldRelock = restorePointer && relock;
    if (!continuing) restorePointer = false;
    if (!dialog.open) return;
    dialog.close();
    canvas.focus({ preventScroll: true });
    if (shouldRelock && document.pointerLockElement !== canvas) {
      try { void canvas.requestPointerLock()?.catch(() => undefined); } catch { /* The browser may require a canvas click. */ }
    }
  }

  function choose(slot: number): void {
    if (!current) return;
    const command = teamMenuCommand(current, slot);
    if (!command) return;
    // The following class menu must be authorized by the server, including for automatic team selection.
    const awaitingClass = current.kind === 'team' && (slot === 1 || slot === 2 || slot === 5);
    close(!awaitingClass, awaitingClass);
    runCommand(command);
  }

  function show(menu: ServerMenu): void {
    window.clearTimeout(expiry);
    current = menu;
    dialog.dataset.kind = menu.kind;
    const isTeam = menu.kind === 'team';
    closeButton.setAttribute('aria-label', isTeam ? 'Закрыть выбор команды' : 'Закрыть меню');
    closeButton.hidden = menu.kind === 'generic' || !teamMenuCommand(menu, 10);
    teams.hidden = !isTeam;
    alternatives.hidden = !isTeam;
    classes.hidden = menu.kind !== 'ct' && menu.kind !== 't';
    generic.hidden = menu.kind !== 'generic';
    if (menu.kind === 'team') {
      title.textContent = 'Выберите команду';
      cards.ct.button.disabled = !teamMenuCommand(menu, 2);
      cards.t.button.disabled = !teamMenuCommand(menu, 1);
      auto.hidden = !teamMenuCommand(menu, 5);
      spectator.disabled = !teamMenuCommand(menu, 6);
      vip.hidden = !teamMenuCommand(menu, 3);
    } else if (menu.kind === 'generic') {
      title.textContent = menu.title;
      generic.replaceChildren(...menu.rows.map(row => {
        if (row.slot) {
          const button = createChoice(row.text, row.slot, choose);
          button.disabled = !teamMenuCommand(menu, row.slot);
          if (row.slot === 10) button.setAttribute('aria-keyshortcuts', 'Escape 0');
          return button;
        }
        const paragraph = document.createElement('p');
        paragraph.textContent = row.text;
        return paragraph;
      }));
    } else {
      const { name, classes: choices } = sides[menu.kind];
      const cz = Boolean(teamMenuCommand(menu, 6));
      title.textContent = `Выберите класс — ${name}`;
      classes.dataset.side = menu.kind;
      classes.replaceChildren();
      for (let slot = 1; slot <= (cz ? 6 : 5); slot++) {
        if (!teamMenuCommand(menu, slot)) continue;
        const label = slot === (cz ? 6 : 5) ? 'Случайный класс' : choices[slot - 1];
        classes.append(createChoice(label, slot, choose));
      }
    }

    if (!dialog.open) {
      const wasLocked = document.pointerLockElement === canvas;
      const suspendedLock = options.beforeOpen?.();
      restorePointer ||= wasLocked || suspendedLock === true;
      dialog.showModal();
      if (wasLocked) document.exitPointerLock();
    }
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
    if (menu.duration > 0) expiry = window.setTimeout(() => close(false), menu.duration * 1000);
  }

  function updateRoster(roster: TeamRoster): void {
    for (const side of ['ct', 't'] as const) {
      const { score, count, names, empty } = cards[side];
      const players = roster.players.filter(player => player.team === side);
      const rounds = roster.scores[side];
      score.textContent = rounds?.toString() ?? '—';
      score.setAttribute('aria-label', rounds === null ? 'Счёт пока недоступен' : `Выигранные раунды: ${rounds}`);
      count.textContent = String(players.length);
      empty.hidden = players.length > 0;
      names.hidden = players.length === 0;
      names.replaceChildren(...players.map(player => {
        const item = document.createElement('li');
        const name = document.createElement('bdi');
        name.textContent = player.name;
        item.append(name);
        if (player.local) {
          const you = document.createElement('span');
          you.textContent = 'Вы';
          item.append(you);
        }
        return item;
      }));
    }
  }

  window.addEventListener('keydown', (event) => {
    const key = event.code || event.key;
    if (!dialog.open && !consumedKeys.has(key)) return;
    event.stopImmediatePropagation();
    if (!dialog.open || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const escape = event.key === 'Escape';
    const digit = /^[0-9]$/.test(event.key);
    if (!escape && !digit) return;
    event.preventDefault();
    consumedKeys.add(key);
    if (!event.repeat) choose(escape || event.key === '0' ? 10 : Number(event.key));
  }, true);
  window.addEventListener('keyup', (event) => {
    if (consumedKeys.delete(event.code || event.key) || dialog.open) event.stopImmediatePropagation();
  }, true);
  window.addEventListener('keypress', (event) => {
    if (dialog.open || consumedKeys.has(event.code || event.key)) event.stopImmediatePropagation();
  }, true);
  window.addEventListener('blur', () => consumedKeys.clear());

  document.addEventListener('pointerlockchange', () => {
    if (dialog.open && document.pointerLockElement === canvas) {
      restorePointer = true;
      document.exitPointerLock();
    }
  });

  closeButton.addEventListener('click', () => choose(10));
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    choose(10);
  });
  for (const event of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove',
    'wheel', 'touchstart', 'touchmove', 'touchend', 'click', 'contextmenu']) {
    dialog.addEventListener(event, (input) => input.stopPropagation());
  }

  const emptyRoster: TeamRoster = { scores: { ct: null, t: null }, players: [] };
  updateRoster(emptyRoster);

  return {
    get open() { return dialog.open; },
    updateRoster,
    reset() {
      decoder.reset();
      close(false);
      consumedKeys.clear();
      updateRoster(emptyRoster);
    },
    handleMessage(name: string, payload: Uint8Array): boolean | -1 {
      const menu = decoder.decode(name, payload);
      if (!menu) return false;
      if (menu.kind === 'pending') return -1;
      if (menu.kind === 'native' || menu.kind === 'close') {
        close(false);
        return false;
      }
      show(menu);
      return true;
    },
  };
}
