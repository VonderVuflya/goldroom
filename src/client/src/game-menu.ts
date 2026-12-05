import { DEFAULT_SETTINGS, HUD_MIN_WIDTH, SETTINGS_KEY, hudVirtualWidth, readSettings, settingsCommands } from './game-settings';
import { chatCommand } from './commands';
import type { GoldroomUI } from './engine';
import type { GameVoice } from './voice';

type MenuPage = 'home' | 'settings' | 'leave';

const pageText: Record<MenuPage, [string, string]> = {
  home: ['Меню матча', 'Матч продолжается, пока меню открыто.'],
  settings: ['Настройки игры', 'Настройки сохраняются в этом браузере.'],
  leave: ['Покинуть матч?', 'Вы отключитесь от сервера и вернётесь на экран входа.'],
};

export function installGameMenu(
  runCommand: (command: string) => void, nativeUI: GoldroomUI, voice: GameVoice | undefined, leave: () => void,
) {
  const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const dialog = document.querySelector<HTMLDialogElement>('#game-menu')!;
  const trigger = document.querySelector<HTMLButtonElement>('#game-menu-trigger')!;
  const form = document.querySelector<HTMLFormElement>('#game-settings-form')!;
  const title = document.querySelector('#game-menu-title')!;
  const note = document.querySelector('#game-menu-note')!;
  const resume = document.querySelector<HTMLButtonElement>('#game-resume')!;
  const openSettings = document.querySelector<HTMLButtonElement>('#game-open-settings')!;
  const adminButton = document.querySelector<HTMLButtonElement>('#game-admin')!;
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
  let admin = false;
  let page: MenuPage = 'home';
  let locked = false;
  let restorePointer = false;
  let consoleShortcut = -Infinity;
  let consoleOpen = false;
  let voiceKeyHandled = false;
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
    voice?.release();
    voiceKeyHandled = false;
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

  const chat = document.querySelector<HTMLDialogElement>('#game-chat')!;
  const message = chat.querySelector('input')!;
  let chatLocked = false;
  nativeUI.onGoldroomChat = () => {
    if (!active || dialog.open || chat.open) return;
    releaseInput();
    chatLocked = document.pointerLockElement === canvas;
    message.value = '';
    chat.showModal();
    message.focus();
    if (chatLocked) document.exitPointerLock();
  };
  chat.querySelector('form')!.onsubmit = (event) => {
    event.preventDefault();
    const command = chatCommand(message.value);
    chat.close();
    if (command) runCommand(command);
  };
  chat.onclose = () => {
    canvas.focus({ preventScroll: true });
    if (chatLocked && active) {
      try { void canvas.requestPointerLock()?.catch(() => undefined); } catch { /* Optional capture. */ }
    }
    chatLocked = false;
  };
  function openMenu(relock: boolean): void {
    if (!active || dialog.open) return;
    releaseInput();
    nativeUI.closeGoldroomConsole?.();
    consoleOpen = false;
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

  function isConsoleKey(event: KeyboardEvent): boolean {
    return event.code === 'Backquote' || ['`', '~', 'ё', 'Ё'].includes(event.key);
  }

  function blockConsoleEvent(event: KeyboardEvent): boolean {
    if (!active || dialog.open || !isConsoleKey(event)) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }

  window.addEventListener('keydown', (event) => {
    if (chat.open || !active) {
      event.stopImmediatePropagation();
      return;
    }
    if (event.key === 'Escape' || event.code === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) {
        if (dialog.open) back();
        else if (nativeUI.closeGoldroomConsole?.()) {
          consoleShortcut = performance.now();
          consoleOpen = false;
        } else openMenu(document.pointerLockElement === canvas);
      }
    } else if (blockConsoleEvent(event)) {
      if (admin && !event.repeat) {
        consoleShortcut = performance.now();
        releaseInput();
        if (nativeUI.toggleGoldroomConsole) {
          nativeUI.toggleGoldroomConsole();
          consoleOpen = !consoleOpen;
        }
      }
    } else if (dialog.open) {
      // Native controls keep their default keyboard behavior. SDL must not see the keys.
      event.stopImmediatePropagation();
    } else {
      if (event.isTrusted && !event.repeat) voice?.unlockPlayback();
      if (voice?.enabled && !consoleOpen && event.isTrusted && event.code === 'KeyV' &&
          (!event.repeat || voiceKeyHandled) &&
          !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing &&
          !(event.target instanceof Element && event.target.closest('input, textarea, select, button, [contenteditable]'))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        voiceKeyHandled = true;
        if (!event.repeat) voice.press();
        return;
      }
      if (!event.repeat && event.code) heldKeys.set(event.code, event);
    }
  }, true);
  window.addEventListener('keyup', (event) => {
    if (event.code === 'KeyV') {
      voice?.release();
      if (voiceKeyHandled) {
        voiceKeyHandled = false;
        event.stopImmediatePropagation();
        return;
      }
    }
    heldKeys.delete(event.code);
    if (chat.open) { event.stopImmediatePropagation(); return; }
    if (blockConsoleEvent(event)) return;
    if (!active || dialog.open || event.key === 'Escape' || event.code === 'Escape') {
      event.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener('keypress', (event) => {
    if (chat.open) { event.stopImmediatePropagation(); return; }
    if (voiceKeyHandled && event.code === 'KeyV') { event.stopImmediatePropagation(); return; }
    if (blockConsoleEvent(event)) return;
    if (!active || dialog.open) event.stopImmediatePropagation();
  }, true);
  window.addEventListener('mousedown', (event) => {
    if (active && !dialog.open && event.target === canvas) {
      if (event.isTrusted) voice?.unlockPlayback();
      heldButtons.set(event.button, event);
    }
  }, true);
  window.addEventListener('mouseup', (event) => heldButtons.delete(event.button), true);
  window.addEventListener('blur', releaseInput);
  window.addEventListener('pagehide', () => voice?.release());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) voice?.release();
  });
  document.addEventListener('pointerlockchange', () => {
    const wasLocked = locked;
    locked = document.pointerLockElement === canvas;
    if (wasLocked && !locked) voice?.release();
    trigger.hidden = !active || locked || dialog.open;
    if (wasLocked && !locked && !chat.open && document.hasFocus() && performance.now() - consoleShortcut > 500) {
      // A browser can consume Esc and notify us only through the lost pointer lock.
      openMenu(true);
    }
  });
  for (const surface of [dialog, trigger, chat]) {
    for (const event of ['mousedown', 'mouseup', 'mousemove', 'wheel', 'touchstart', 'touchmove', 'touchend']) {
      surface.addEventListener(event, (input) => input.stopPropagation());
    }
  }

  function updateHud(): void {
    if (!canvas.clientWidth || !canvas.width || !canvas.height) return;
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
  adminButton.onclick = () => {
    if (!admin) return;
    closeMenu();
    runCommand('amxmodmenu');
  };
  askLeave.onclick = () => showPage('leave', stay);
  stay.onclick = back;
  document.getElementById('game-leave-confirm')!.onclick = () => {
    leave();
  };

  function setAdmin(allowed: boolean): void {
    if (admin === allowed) return;
    admin = allowed;
    if (!allowed) consoleOpen = false;
    nativeUI.setGoldroomConsoleAllowed?.(allowed);
    if (!allowed && document.activeElement === adminButton) resume.focus();
    adminButton.hidden = !allowed;
  }

  function setActive(next: boolean): void {
    if (!next) {
      setAdmin(false);
      releaseInput();
    }
    active = next;
    if (!active) {
      if (dialog.open) closeMenu(false);
      if (chat.open) chat.close();
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    }
    locked = document.pointerLockElement === canvas;
    trigger.hidden = !active || locked;
    if (active) updateHud();
  }

  function init(): void {
    displaySettings();
    runCommand('bind t goldroom_chat');
    runCommand('hud_saytext 1');
    runCommand(`hud_scale_minimal_width ${HUD_MIN_WIDTH}`);
    updateHud();
    settingsCommands(settings).forEach(runCommand);
    new ResizeObserver(updateHud).observe(canvas);
    new MutationObserver(updateHud).observe(canvas, { attributeFilter: ['width', 'height'] });
  }

  return { init, setActive, setAdmin };
}
