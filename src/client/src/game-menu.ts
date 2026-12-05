import { DEFAULT_SETTINGS, HUD_MIN_WIDTH, SETTINGS_KEY, hudVirtualWidth, readSettings, settingsCommands } from './game-settings';

type MenuPage = 'home' | 'settings' | 'leave';

const pageText: Record<MenuPage, [string, string]> = {
  home: ['Меню матча', 'Матч продолжается, пока меню открыто.'],
  settings: ['Настройки игры', 'Настройки сохраняются в этом браузере.'],
  leave: ['Покинуть матч?', 'Вы отключитесь от сервера и вернётесь на экран входа.'],
};

export function installGameMenu(runCommand: (command: string) => void, leave: () => void): () => void {
  const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const dialog = document.querySelector<HTMLDialogElement>('#game-menu')!;
  const trigger = document.querySelector<HTMLButtonElement>('#game-menu-trigger')!;
  const form = document.querySelector<HTMLFormElement>('#game-settings-form')!;
  const title = document.querySelector('#game-menu-title')!;
  const note = document.querySelector('#game-menu-note')!;
  const resume = document.querySelector<HTMLButtonElement>('#game-resume')!;
  const openSettings = document.querySelector<HTMLButtonElement>('#game-open-settings')!;
  const askLeave = document.querySelector<HTMLButtonElement>('#game-ask-leave')!;
  const stay = document.querySelector<HTMLButtonElement>('#game-leave-cancel')!;
  const fields = {
    hud: form.querySelector<HTMLSelectElement>('[name="hud"]')!,
    crosshairSize: form.querySelector<HTMLSelectElement>('[name="crosshairSize"]')!,
    crosshairColor: form.querySelector<HTMLSelectElement>('[name="crosshairColor"]')!,
    crosshairDynamic: form.querySelector<HTMLInputElement>('[name="crosshairDynamic"]')!,
    volume: form.querySelector<HTMLInputElement>('[name="volume"]')!,
    sensitivity: form.querySelector<HTMLInputElement>('[name="sensitivity"]')!,
  };
  const volumeValue = form.querySelector('[data-value-for="volume"]')!;
  const sensitivityValue = form.querySelector('[data-value-for="sensitivity"]')!;
  const numberFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });
  const heldKeys = new Map<string, KeyboardEvent>();
  const heldButtons = new Map<number, MouseEvent>();
  let settings = { ...DEFAULT_SETTINGS };
  let active = false;
  let page: MenuPage = 'home';
  let locked = false;
  let restorePointer = false;
  let consoleShortcut = -Infinity;
  let lastHudWidth = 0;

  try {
    settings = readSettings(localStorage.getItem(SETTINGS_KEY));
  } catch { /* The game can run with storage disabled. */ }
  // The client DLL reads the HUD dimensions during video initialization.
  const activeHudSize = settings.hud;

  function showPage(next: MenuPage, focus: HTMLElement): void {
    page = next;
    for (const section of ['home', 'settings', 'leave'] as const) {
      document.getElementById(`game-menu-${section}`)!.hidden = next !== section;
    }
    [title.textContent, note.textContent] = pageText[next];
    if (dialog.open) focus.focus();
  }

  function releaseInput(): void {
    const keys = [...heldKeys.values()];
    const buttons = [...heldButtons.values()];
    heldKeys.clear();
    heldButtons.clear();
    for (const event of keys) {
      const release = {
        bubbles: true, cancelable: true, key: event.key, code: event.code, location: event.location,
        keyCode: event.keyCode, which: event.which,
      };
      event.target?.dispatchEvent(new KeyboardEvent('keyup', release));
    }
    for (const event of buttons) {
      event.target?.dispatchEvent(new MouseEvent('mouseup', {
        bubbles: true, cancelable: true, button: event.button, clientX: event.clientX, clientY: event.clientY,
      }));
    }
  }

  function openMenu(relock: boolean): void {
    if (!active || dialog.open) return;
    releaseInput();
    restorePointer = relock;
    showPage('home', resume);
    dialog.showModal();
    trigger.hidden = true;
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }

  function closeMenu(relock = true): void {
    dialog.close();
    canvas.focus({ preventScroll: true });
    trigger.hidden = !active || document.pointerLockElement === canvas;
    if (restorePointer && relock && document.pointerLockElement !== canvas) {
      // Some browsers require a fresh click after the user releases the pointer with Esc.
      // If this request is declined, the next click on the engine canvas can re-lock.
      try {
        void canvas.requestPointerLock()?.catch(() => undefined);
      } catch { /* Pointer Lock can be unavailable in the embedding browser. */ }
    }
    restorePointer = false;
  }

  function back(): void {
    if (page === 'home') closeMenu();
    else showPage('home', page === 'settings' ? openSettings : askLeave);
  }

  window.addEventListener('keydown', (event) => {
    if (!active) return;
    if (event.key === 'Escape' || event.code === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) {
        if (dialog.open) back();
        else openMenu(document.pointerLockElement === canvas);
      }
    } else if (dialog.open) {
      // Native controls keep their default keyboard behavior. SDL must not see the keys.
      event.stopImmediatePropagation();
    } else {
      if (event.code === 'Backquote' || event.key === '~') consoleShortcut = performance.now();
      if (!event.repeat && event.code) heldKeys.set(event.code, event);
    }
  }, true);
  window.addEventListener('keyup', (event) => {
    heldKeys.delete(event.code);
    if (dialog.open || (active && (event.key === 'Escape' || event.code === 'Escape'))) {
      event.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener('keypress', (event) => {
    if (dialog.open) event.stopImmediatePropagation();
  }, true);
  window.addEventListener('mousedown', (event) => {
    if (active && !dialog.open && event.target === canvas) heldButtons.set(event.button, event);
  }, true);
  window.addEventListener('mouseup', (event) => heldButtons.delete(event.button), true);
  window.addEventListener('blur', () => {
    heldKeys.clear();
    heldButtons.clear();
  });
  document.addEventListener('pointerlockchange', () => {
    const wasLocked = locked;
    locked = document.pointerLockElement === canvas;
    trigger.hidden = !active || locked || dialog.open;
    if (wasLocked && !locked && document.hasFocus() && performance.now() - consoleShortcut > 500) {
      // A browser can consume Esc and notify us only through the lost pointer lock.
      openMenu(true);
    }
  });
  for (const surface of [dialog, trigger]) {
    for (const event of ['mousedown', 'mouseup', 'mousemove', 'wheel', 'touchstart', 'touchmove', 'touchend']) {
      surface.addEventListener(event, (input) => input.stopPropagation());
    }
  }

  function updateHud(): void {
    if (!active || !canvas.clientWidth || !canvas.width || !canvas.height) return;
    const width = hudVirtualWidth(canvas.clientWidth, canvas.width, canvas.height, activeHudSize);
    if (width === lastHudWidth) return;
    lastHudWidth = width;
    runCommand(`hud_scale ${width}`);
  }

  function displaySettings(): void {
    fields.hud.value = String(settings.hud);
    fields.crosshairSize.value = settings.crosshairSize;
    fields.crosshairColor.value = settings.crosshairColor;
    fields.crosshairDynamic.checked = settings.crosshairDynamic;
    fields.volume.value = String(settings.volume);
    fields.sensitivity.value = String(settings.sensitivity);
    displayRanges();
  }

  function displayRanges(): void {
    volumeValue.textContent = `${Math.round(fields.volume.valueAsNumber * 100)}%`;
    sensitivityValue.textContent = numberFormat.format(fields.sensitivity.valueAsNumber);
  }

  function applySettings(next: typeof settings): void {
    const previousCommands = settingsCommands(settings);
    settings = next;
    settingsCommands(settings).forEach((command, index) => {
      if (command !== previousCommands[index]) runCommand(command);
    });
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch { /* Settings still apply for the running game. */ }
  }

  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('input', displayRanges);
  form.addEventListener('change', () => {
    applySettings(readSettings(JSON.stringify({
      hud: Number(fields.hud.value),
      crosshairSize: fields.crosshairSize.value,
      crosshairColor: fields.crosshairColor.value,
      crosshairDynamic: fields.crosshairDynamic.checked,
      volume: fields.volume.valueAsNumber,
      sensitivity: fields.sensitivity.valueAsNumber,
    })));
  });

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    back();
  });
  trigger.onclick = () => openMenu(false);
  resume.onclick = () => closeMenu();
  document.getElementById('game-menu-close')!.onclick = back;
  openSettings.onclick = () => showPage('settings', fields.hud);
  document.getElementById('game-settings-back')!.onclick = back;
  document.getElementById('game-reset-settings')!.onclick = () => {
    applySettings({ ...DEFAULT_SETTINGS });
    displaySettings();
  };
  document.getElementById('game-team')!.onclick = () => {
    closeMenu();
    runCommand('chooseteam');
  };
  document.getElementById('game-admin')!.onclick = () => {
    closeMenu();
    runCommand('amxmodmenu');
  };
  askLeave.onclick = () => showPage('leave', stay);
  stay.onclick = back;
  document.getElementById('game-leave-confirm')!.onclick = () => {
    active = false;
    trigger.hidden = true;
    closeMenu(false);
    leave();
  };

  return () => {
    active = true;
    locked = document.pointerLockElement === canvas;
    trigger.hidden = locked;
    displaySettings();
    runCommand(`hud_scale_minimal_width ${HUD_MIN_WIDTH}`);
    updateHud();
    settingsCommands(settings).forEach(runCommand);
    new ResizeObserver(updateHud).observe(canvas);
    new MutationObserver(updateHud).observe(canvas, { attributeFilter: ['width', 'height'] });
  };
}
