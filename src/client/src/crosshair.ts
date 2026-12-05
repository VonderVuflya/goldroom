export const CROSSHAIR_SIZES = ['auto', 'small', 'medium', 'large'] as const;
export const CROSSHAIR_SHAPES = ['cross', 't', 'dot'] as const;
export const CROSSHAIR_COLORS = {
  green: '50 250 50',
  cyan: '50 250 250',
  yellow: '250 250 50',
  white: '250 250 250',
} as const;

export interface CrosshairSettings {
  crosshairSize: typeof CROSSHAIR_SIZES[number];
  crosshairColor: keyof typeof CROSSHAIR_COLORS;
  crosshairShape: typeof CROSSHAIR_SHAPES[number];
  crosshairDynamic: boolean;
  crosshairTranslucent: boolean;
}

export const CROSSHAIR_PRESETS = {
  classic: {
    label: 'Классический',
    crosshairSize: 'auto',
    crosshairColor: 'green',
    crosshairShape: 'cross',
    crosshairDynamic: true,
    crosshairTranslucent: true,
  },
  precision: {
    label: 'Точка',
    crosshairSize: 'medium',
    crosshairColor: 'cyan',
    crosshairShape: 'dot',
    crosshairDynamic: false,
    crosshairTranslucent: false,
  },
  contrast: {
    label: 'Т-образный',
    crosshairSize: 'large',
    crosshairColor: 'yellow',
    crosshairShape: 't',
    crosshairDynamic: true,
    crosshairTranslucent: false,
  },
  compact: {
    label: 'Компактный',
    crosshairSize: 'small',
    crosshairColor: 'white',
    crosshairShape: 'cross',
    crosshairDynamic: false,
    crosshairTranslucent: false,
  },
} as const satisfies Record<string, CrosshairSettings & { label: string }>;

export type CrosshairPreset = keyof typeof CROSSHAIR_PRESETS;

export function detectCrosshairPreset(settings: CrosshairSettings): CrosshairPreset | 'custom' {
  return (Object.keys(CROSSHAIR_PRESETS) as CrosshairPreset[]).find((key) => {
    const preset = CROSSHAIR_PRESETS[key];
    return settings.crosshairSize === preset.crosshairSize &&
      settings.crosshairColor === preset.crosshairColor &&
      settings.crosshairShape === preset.crosshairShape &&
      settings.crosshairDynamic === preset.crosshairDynamic &&
      settings.crosshairTranslucent === preset.crosshairTranslucent;
  }) ?? 'custom';
}

const dimensions = {
  auto: { length: 5, gap: 3, dot: 3 },
  small: { length: 4, gap: 2, dot: 2 },
  medium: { length: 6, gap: 3, dot: 3 },
  large: { length: 8, gap: 4, dot: 4 },
} as const;

export function crosshairPreview(settings: CrosshairSettings) {
  const { crosshairShape: shape, crosshairSize, crosshairColor, crosshairTranslucent } = settings;
  const { length, gap, dot } = dimensions[crosshairSize];
  return {
    shape,
    color: `rgb(${CROSSHAIR_COLORS[crosshairColor]})`,
    length: shape === 'dot' ? 0 : length,
    gap: shape === 'dot' ? 0 : gap,
    thickness: shape === 'dot' ? dot : 1,
    opacity: crosshairTranslucent ? 0.7 : 1,
    dynamic: shape !== 'dot' && settings.crosshairDynamic,
  };
}

export function crosshairCommands(settings: CrosshairSettings): string[] {
  return [
    `cl_crosshair_size ${settings.crosshairSize}`,
    `cl_crosshair_color "${CROSSHAIR_COLORS[settings.crosshairColor]}"`,
    `cl_dynamiccrosshair ${Number(settings.crosshairDynamic)}`,
    `cl_crosshair_translucent ${Number(settings.crosshairTranslucent)}`,
    'xhair_enable 0',
  ];
}
