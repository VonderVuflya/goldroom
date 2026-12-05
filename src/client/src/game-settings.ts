const hudSizes = [100, 125, 150, 175] as const;
const crosshairSizes = ['auto', 'small', 'medium', 'large'] as const;
const crosshairColors = {
  green: '50 250 50',
  cyan: '50 250 250',
  yellow: '250 250 50',
  white: '250 250 250',
} as const;

export const SETTINGS_KEY = 'goldroom-game-settings';
export const HUD_MIN_WIDTH = 480;
const HUD_MIN_HEIGHT = 320;

export interface GameSettings {
  hud: typeof hudSizes[number];
  crosshairSize: typeof crosshairSizes[number];
  crosshairColor: keyof typeof crosshairColors;
  crosshairDynamic: boolean;
  volume: number;
  sensitivity: number;
}

export const DEFAULT_SETTINGS: Readonly<GameSettings> = {
  hud: 125,
  crosshairSize: 'auto',
  crosshairColor: 'green',
  crosshairDynamic: true,
  volume: 0.8,
  sensitivity: 3,
};

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value : fallback;
}

export function readSettings(raw: string | null): GameSettings {
  const defaults = DEFAULT_SETTINGS;
  try {
    const saved = JSON.parse(raw ?? 'null') as Partial<GameSettings> | null;
    return {
      hud: hudSizes.find((size) => size === saved?.hud) ?? defaults.hud,
      crosshairSize: crosshairSizes.find((size) => size === saved?.crosshairSize) ?? defaults.crosshairSize,
      crosshairColor: saved?.crosshairColor && Object.hasOwn(crosshairColors, saved.crosshairColor)
        ? saved.crosshairColor : defaults.crosshairColor,
      crosshairDynamic: typeof saved?.crosshairDynamic === 'boolean' ? saved.crosshairDynamic : defaults.crosshairDynamic,
      volume: bounded(saved?.volume, 0, 1, defaults.volume),
      sensitivity: bounded(saved?.sensitivity, 0.5, 15, defaults.sensitivity),
    };
  } catch {
    return { ...defaults };
  }
}

export function settingsCommands(settings: GameSettings): string[] {
  return [
    `cl_crosshair_size ${settings.crosshairSize}`,
    `cl_crosshair_color "${crosshairColors[settings.crosshairColor]}"`,
    `cl_dynamiccrosshair ${Number(settings.crosshairDynamic)}`,
    `volume ${settings.volume}`,
    `sensitivity ${settings.sensitivity}`,
  ];
}

export function hudVirtualWidth(cssWidth: number, width: number, height: number, percent: number): number {
  // Xash treats hud_scale >= 320 as a virtual width. Scale from CSS pixels
  // so a Retina framebuffer does not make the game UI look half as large.
  return Math.max(HUD_MIN_WIDTH, Math.round(cssWidth * 100 / percent), Math.ceil(width * HUD_MIN_HEIGHT / height));
}
