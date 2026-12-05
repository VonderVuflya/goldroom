import {
  CROSSHAIR_COLORS, CROSSHAIR_PRESETS, CROSSHAIR_SHAPES, CROSSHAIR_SIZES,
  crosshairCommands, detectCrosshairPreset,
} from './crosshair.ts';
import type { CrosshairPreset, CrosshairSettings } from './crosshair.ts';

export { CROSSHAIR_PRESETS, crosshairPreview } from './crosshair.ts';

const hudSizes = [100, 125, 150, 175] as const;
const crosshairColors = Object.keys(CROSSHAIR_COLORS) as CrosshairSettings['crosshairColor'][];
const wheelCommands = {
  previousWeapon: 'invprev',
  nextWeapon: 'invnext',
  jump: '+jump',
  duck: '+duck',
  none: '',
} as const;
const wheelActions = Object.keys(wheelCommands) as (keyof typeof wheelCommands)[];

export const SETTINGS_KEY = 'goldroom-game-settings';
export const HUD_MIN_WIDTH = 480;
const HUD_MIN_HEIGHT = 320;

export interface GameSettings extends CrosshairSettings {
  hud: typeof hudSizes[number];
  crosshairPreset: CrosshairPreset | 'custom';
  volume: number;
  sensitivity: number;
  zoomSensitivity: number;
  invertMouse: boolean;
  wheelUp: keyof typeof wheelCommands;
  wheelDown: keyof typeof wheelCommands;
  autoSwitch: boolean;
  fastSwitch: boolean;
  brightness: number;
  decals: boolean;
  rightHand: boolean;
  showViewModel: boolean;
  showChat: boolean;
  centerNames: boolean;
  showFps: boolean;
  screenWidth: number;
  widescreen: boolean;
  richColors: boolean;
  voiceEnabled: boolean;
  voiceVolume: number;
  microphoneGain: number;
  microphoneDeviceId: string;
}

export const DEFAULT_SETTINGS: Readonly<GameSettings> = {
  hud: 125,
  crosshairPreset: 'classic',
  crosshairSize: 'auto',
  crosshairColor: 'green',
  crosshairShape: 'cross',
  crosshairDynamic: true,
  crosshairTranslucent: true,
  volume: 0.8,
  sensitivity: 3,
  zoomSensitivity: 1.2,
  invertMouse: false,
  wheelUp: 'previousWeapon',
  wheelDown: 'nextWeapon',
  autoSwitch: true,
  fastSwitch: false,
  brightness: 0,
  decals: true,
  rightHand: true,
  showViewModel: true,
  showChat: true,
  centerNames: false,
  showFps: false,
  screenWidth: 100,
  widescreen: true,
  richColors: false,
  voiceEnabled: true,
  voiceVolume: 1,
  microphoneGain: 1,
  microphoneDeviceId: '',
};

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value : fallback;
}

export function readSettings(raw: string | null): GameSettings {
  const defaults = DEFAULT_SETTINGS;
  try {
    const saved: unknown = JSON.parse(raw ?? 'null');
    if (typeof saved !== 'object' || !saved || Array.isArray(saved)) return { ...defaults };
    const values = saved as Record<string, unknown>;
    function option<T>(key: string, choices: readonly T[], fallback: T): T {
      return choices.find((choice) => choice === values[key]) ?? fallback;
    }
    function flag(key: keyof GameSettings, fallback: boolean): boolean {
      const value = values[key];
      return typeof value === 'boolean' ? value : fallback;
    }
    const crosshair: CrosshairSettings = {
      crosshairSize: option('crosshairSize', CROSSHAIR_SIZES, defaults.crosshairSize),
      crosshairColor: option('crosshairColor', crosshairColors, defaults.crosshairColor),
      crosshairShape: option('crosshairShape', CROSSHAIR_SHAPES, defaults.crosshairShape),
      crosshairDynamic: flag('crosshairDynamic', defaults.crosshairDynamic),
      crosshairTranslucent: flag('crosshairTranslucent', defaults.crosshairTranslucent),
    };
    return {
      ...crosshair,
      crosshairPreset: detectCrosshairPreset(crosshair),
      hud: option('hud', hudSizes, defaults.hud),
      volume: bounded(values.volume, 0, 1, defaults.volume),
      sensitivity: bounded(values.sensitivity, 0.5, 15, defaults.sensitivity),
      zoomSensitivity: bounded(values.zoomSensitivity, 0.1, 3, defaults.zoomSensitivity),
      invertMouse: flag('invertMouse', defaults.invertMouse),
      wheelUp: option('wheelUp', wheelActions, defaults.wheelUp),
      wheelDown: option('wheelDown', wheelActions, defaults.wheelDown),
      autoSwitch: flag('autoSwitch', defaults.autoSwitch),
      fastSwitch: flag('fastSwitch', defaults.fastSwitch),
      brightness: bounded(values.brightness, 0, 2, defaults.brightness),
      decals: flag('decals', defaults.decals),
      rightHand: flag('rightHand', defaults.rightHand),
      showViewModel: flag('showViewModel', defaults.showViewModel),
      showChat: flag('showChat', defaults.showChat),
      centerNames: flag('centerNames', defaults.centerNames),
      showFps: flag('showFps', defaults.showFps),
      screenWidth: bounded(values.screenWidth, 60, 100, defaults.screenWidth),
      widescreen: flag('widescreen', defaults.widescreen),
      richColors: flag('richColors', defaults.richColors),
      voiceEnabled: flag('voiceEnabled', defaults.voiceEnabled),
      voiceVolume: bounded(values.voiceVolume, 0, 1, defaults.voiceVolume),
      microphoneGain: bounded(values.microphoneGain, 0, 2, defaults.microphoneGain),
      microphoneDeviceId: typeof values.microphoneDeviceId === 'string' && values.microphoneDeviceId !== 'default'
        ? values.microphoneDeviceId : defaults.microphoneDeviceId,
    };
  } catch {
    return { ...defaults };
  }
}

export function setCrosshairPreset(settings: GameSettings, preset: CrosshairPreset): GameSettings {
  const { label, ...style } = CROSSHAIR_PRESETS[preset];
  return { ...settings, ...style, crosshairPreset: preset };
}

function wheelCommand(key: 'MWHEELUP' | 'MWHEELDOWN', action: keyof typeof wheelCommands): string {
  return action === 'none' ? `unbind ${key}` : `bind ${key} "${wheelCommands[action]}"`;
}

export function settingsCommands(settings: GameSettings): string[] {
  return [
    ...crosshairCommands(settings),
    `volume ${settings.volume}`,
    `sensitivity ${settings.sensitivity}`,
    `zoom_sensitivity_ratio ${settings.zoomSensitivity}`,
    `m_pitch ${settings.invertMouse ? -0.022 : 0.022}`,
    wheelCommand('MWHEELUP', settings.wheelUp),
    wheelCommand('MWHEELDOWN', settings.wheelDown),
    `_cl_autowepswitch ${Number(settings.autoSwitch)}`,
    `hud_fastswitch ${Number(settings.fastSwitch)}`,
    `brightness ${settings.brightness}`,
    `r_decals ${settings.decals ? 300 : 0}`,
    `cl_righthand ${Number(settings.rightHand)}`,
    `r_drawviewmodel ${Number(settings.showViewModel)}`,
    `hud_saytext ${Number(settings.showChat)}`,
    `hud_centerid ${Number(settings.centerNames)}`,
    `cl_showfps ${Number(settings.showFps)}`,
  ];
}

export function hudVirtualWidth(cssWidth: number, width: number, height: number, percent: number): number {
  // Xash treats hud_scale >= 320 as a virtual width. Scale from CSS pixels
  // so a Retina framebuffer does not make the game UI look half as large.
  return Math.max(HUD_MIN_WIDTH, Math.round(cssWidth * 100 / percent), Math.ceil(width * HUD_MIN_HEIGHT / height));
}
