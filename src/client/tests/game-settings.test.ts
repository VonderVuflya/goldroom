import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SETTINGS, hudVirtualWidth, readSettings, settingsCommands } from '../src/game-settings.ts';

test('uses CSS size for the HUD while keeping room for native menus', () => {
  assert.equal(hudVirtualWidth(1400, 2800, 1800, 125), 1120);
  assert.equal(hudVirtualWidth(1400, 1400, 900, 125), 1120);
  assert.equal(hudVirtualWidth(390, 780, 1700, 175), 480);
  assert.equal(hudVirtualWidth(1280, 2560, 620, 150), 1322);
});

test('recovers valid local preferences and never sends untrusted console text', () => {
  const saved = readSettings(JSON.stringify({
    hud: 150,
    crosshairSize: 'large;quit',
    crosshairColor: 'cyan',
    crosshairDynamic: false,
    volume: 0,
    sensitivity: 999,
  }));
  assert.deepEqual(saved, {
    ...DEFAULT_SETTINGS,
    hud: 150,
    crosshairColor: 'cyan',
    crosshairDynamic: false,
    volume: 0,
  });
  assert.deepEqual(settingsCommands(saved), [
    'cl_crosshair_size auto',
    'cl_crosshair_color "50 250 250"',
    'cl_dynamiccrosshair 0',
    'volume 0',
    'sensitivity 3',
  ]);
  assert.deepEqual(readSettings('{bad json'), DEFAULT_SETTINGS);
});
