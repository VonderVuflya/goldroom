import { installMicrophoneSettings } from './game-microphone-ui';
import { CROSSHAIR_PRESETS, DEFAULT_SETTINGS, crosshairPreview, readSettings, setCrosshairPreset, type GameSettings } from './game-settings';

export interface PlayerNameSettings {
  get: () => string;
  set: (name: string) => string;
}

type SettingsField = HTMLInputElement | HTMLSelectElement;
type CrosshairPreset = keyof typeof CROSSHAIR_PRESETS;

const numberFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });
const ratios = new Set(['volume', 'voiceVolume', 'microphoneGain']);

function rangeText(field: HTMLInputElement): string {
  const value = field.valueAsNumber;
  if (ratios.has(field.name)) return `${Math.round(value * 100)}%`;
  if (field.name === 'screenWidth') return `${value}%`;
  return numberFormat.format(value);
}

function createReticle(container: HTMLElement): HTMLElement {
  const reticle = document.createElement('span');
  reticle.className = 'game-crosshair-reticle';
  for (const direction of ['top', 'right', 'bottom', 'left']) {
    const arm = document.createElement('span');
    arm.dataset.arm = direction;
    reticle.append(arm);
  }
  container.append(reticle);
  return reticle;
}

function updateReticle(reticle: HTMLElement, settings: Parameters<typeof crosshairPreview>[0]): void {
  const { color, length, gap, thickness, opacity, dynamic, shape } = crosshairPreview(settings);
  reticle.style.setProperty('--reticle-color', color);
  reticle.style.setProperty('--reticle-length', `${length}px`);
  reticle.style.setProperty('--reticle-gap', `${gap}px`);
  reticle.style.setProperty('--reticle-thickness', `${thickness}px`);
  reticle.style.setProperty('--reticle-opacity', String(opacity));
  reticle.dataset.dynamic = String(dynamic);
  reticle.dataset.shape = shape;
}

export function installGameSettingsUI(
  playerName: PlayerNameSettings, hasVoice: boolean, getSettings: () => GameSettings,
  applySettings: (next: GameSettings) => void,
) {
  const settingsPage = document.getElementById('game-menu-settings')!;
  const tabs = [...settingsPage.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls')!)!);
  const form = document.querySelector<HTMLFormElement>('#game-settings-form')!;
  const fields = [...form.querySelectorAll<SettingsField>('input[name], select[name]')];
  const ranges = fields.flatMap((field) => {
    if (!(field instanceof HTMLInputElement) || field.type !== 'range') return [];
    return [{ field, output: form.querySelector(`[data-value-for="${field.name}"]`)! }];
  });
  const profile = document.querySelector<HTMLFormElement>('#game-profile-form')!;
  const nameInput = profile.querySelector<HTMLInputElement>('#game-profile-name')!;
  const nameStatus = document.getElementById('game-profile-status')!;
  const presets = document.getElementById('game-crosshair-presets')!;
  const preview = createReticle(document.getElementById('game-crosshair-preview')!);
  const previewCaption = document.getElementById('game-crosshair-caption')!;
  const dynamicField = form.querySelector<HTMLInputElement>('[name="crosshairDynamic"]')!;
  const dynamicNote = document.getElementById('game-crosshair-dynamic-note')!;
  const presetInputs = new Map<CrosshairPreset, HTMLInputElement>();
  let selectedTab = 0;

  const voiceFields = document.querySelector<HTMLFieldSetElement>('#game-voice-settings')!;
  voiceFields.hidden = !hasVoice;
  document.getElementById('game-voice-unavailable')!.hidden = hasVoice;
  const microphone = hasVoice ? installMicrophoneSettings(voiceFields, getSettings) : undefined;

  for (const key of Object.keys(CROSSHAIR_PRESETS) as CrosshairPreset[]) {
    const preset = CROSSHAIR_PRESETS[key];
    const label = document.createElement('label');
    label.className = 'game-crosshair-option';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'preset';
    input.value = key;
    input.addEventListener('change', () => applySettings(setCrosshairPreset(getSettings(), key)));
    const sample = document.createElement('span');
    sample.className = 'game-crosshair-sample';
    sample.setAttribute('aria-hidden', 'true');
    updateReticle(createReticle(sample), preset);
    label.append(input, sample, document.createTextNode(preset.label));
    presetInputs.set(key, input);
    presets.append(label);
  }

  function displayRanges(): void {
    for (const { field, output } of ranges) {
      const text = rangeText(field);
      output.textContent = text;
      field.setAttribute('aria-valuetext', text);
    }
  }

  function display(): void {
    const settings = getSettings();
    microphone?.display();
    for (const field of fields) {
      const value = settings[field.name as keyof GameSettings];
      if (field instanceof HTMLInputElement && field.type === 'checkbox') {
        field.checked = Boolean(value);
      } else {
        field.value = String(value);
      }
    }
    for (const [key, input] of presetInputs) input.checked = settings.crosshairPreset === key;
    dynamicField.disabled = settings.crosshairShape === 'dot';
    dynamicNote.hidden = !dynamicField.disabled;
    updateReticle(preview, settings);
    previewCaption.textContent = settings.crosshairPreset === 'custom'
      ? 'Свой прицел' : CROSSHAIR_PRESETS[settings.crosshairPreset].label;
    displayRanges();
  }

  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('input', displayRanges);
  form.addEventListener('change', (event) => {
    const field = event.target as SettingsField;
    if (!fields.includes(field)) return;
    const key = field.name as keyof GameSettings;
    let value: string | number | boolean = field.value;
    if (field instanceof HTMLInputElement && field.type === 'checkbox') value = field.checked;
    else if (typeof DEFAULT_SETTINGS[key] === 'number') value = Number(field.value);
    applySettings(readSettings(JSON.stringify({ ...getSettings(), [key]: value })));
  });

  function selectTab(index: number): void {
    selectedTab = index;
    for (const [position, tab] of tabs.entries()) {
      const selected = position === index;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-selected', String(selected));
      panels[position].hidden = !selected;
    }
    if (panels[index].id === 'settings-sound') microphone?.open();
    else microphone?.close();
    tabs[index].focus();
  }

  tabs.forEach((tab, index) => tab.addEventListener('click', () => selectTab(index)));
  function handleKeydown(event: KeyboardEvent): void {
    if (event.target !== tabs[selectedTab]) return;
    const offsets = { ArrowRight: 1, ArrowLeft: -1 };
    if (event.key === 'Home') selectTab(0);
    else if (event.key === 'End') selectTab(tabs.length - 1);
    else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      selectTab((selectedTab + offsets[event.key] + tabs.length) % tabs.length);
    } else return;
    event.preventDefault();
  }

  profile.addEventListener('submit', (event) => {
    event.preventDefault();
    nameInput.value = playerName.set(nameInput.value);
    nameStatus.textContent = 'Имя сохранено.';
  });
  nameInput.addEventListener('input', () => { nameStatus.textContent = ''; });

  function open(): HTMLButtonElement {
    nameInput.value = playerName.get();
    nameStatus.textContent = '';
    if (panels[selectedTab].id === 'settings-sound') microphone?.open();
    return tabs[selectedTab];
  }

  return { display, handleKeydown, open, close: () => microphone?.close() };
}
