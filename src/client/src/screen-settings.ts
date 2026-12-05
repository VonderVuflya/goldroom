import type { GameSettings } from './game-settings';

type ScreenSettings = Pick<GameSettings, 'screenWidth' | 'widescreen' | 'richColors'>;

export function applyScreenSettings(settings: ScreenSettings): void {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  // Scale the presented frame uniformly so players and the reticle keep their proportions.
  const scale = settings.screenWidth / 100;
  canvas.style.transform = scale === 1 ? '' : `scale(${scale})`;
  document.documentElement.style.setProperty('--game-screen-inset', `${(100 - settings.screenWidth) / 2}`);
  canvas.style.filter = settings.richColors ? 'saturate(1.35)' : '';
  // A 4:3 frame crops the edges of a widescreen view without stretching the image.
  canvas.style.clipPath = settings.widescreen ? '' : 'inset(0 max(0px, calc((100% - 133.33333vh) / 2)))';
}
