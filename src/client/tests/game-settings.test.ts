import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CROSSHAIR_PRESETS, DEFAULT_SETTINGS, crosshairPreview, hudVirtualWidth,
  readSettings, setCrosshairPreset, settingsCommands,
} from '../src/game-settings.ts';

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
    crosshairPreset: 'custom',
    crosshairColor: 'cyan',
    crosshairDynamic: false,
    volume: 0,
  });
  assert.deepEqual(settingsCommands(saved).filter((command) => /^(cl_crosshair_(size|color)|cl_dynamiccrosshair|volume|sensitivity) /.test(command)), [
    'cl_crosshair_size auto',
    'cl_crosshair_color "50 250 250"',
    'cl_dynamiccrosshair 0',
    'volume 0',
    'sensitivity 3',
  ]);
  assert.deepEqual(readSettings('{bad json'), DEFAULT_SETTINGS);
});

test('maps settings to engine commands and retains browser-only preferences', () => {
  const saved = readSettings(JSON.stringify({
    zoomSensitivity: 1.7,
    invertMouse: true,
    wheelUp: 'jump',
    wheelDown: 'none',
    autoSwitch: false,
    fastSwitch: true,
    brightness: 1.4,
    decals: false,
    rightHand: false,
    showViewModel: false,
    showChat: false,
    centerNames: true,
    showFps: true,
    screenWidth: 75,
    widescreen: false,
    richColors: true,
    voiceEnabled: false,
    voiceVolume: 0,
    microphoneGain: 1.6,
  }));
  const commands = settingsCommands(saved);
  for (const command of [
    'zoom_sensitivity_ratio 1.7', 'm_pitch -0.022', 'bind MWHEELUP "+jump"', 'unbind MWHEELDOWN',
    '_cl_autowepswitch 0', 'hud_fastswitch 1', 'brightness 1.4', 'r_decals 0',
    'cl_righthand 0', 'r_drawviewmodel 0', 'hud_saytext 0', 'hud_centerid 1', 'cl_showfps 1',
  ]) assert.ok(commands.includes(command), command);
  assert.equal(saved.screenWidth, 75);
  assert.equal(saved.widescreen, false);
  assert.equal(saved.richColors, true);
  assert.equal(saved.voiceEnabled, false);
  assert.equal(saved.voiceVolume, 0);
  assert.equal(saved.microphoneGain, 1.6);
  assert.ok(commands.every((command) => !/^(?:voice|mic|richColors|screenWidth|widescreen)/.test(command)));
});

test('rejects invalid new preferences independently', () => {
  const saved = readSettings(JSON.stringify({
    crosshairPreset: 'precision', crosshairShape: 'dot;quit', crosshairTranslucent: [],
    wheelUp: 'jump;quit', wheelDown: '__proto__', zoomSensitivity: Infinity,
    invertMouse: 1, autoSwitch: 'false', brightness: -1, decals: null, screenWidth: 101,
    centerNames: 1, voiceEnabled: 'yes', voiceVolume: -0.1, microphoneGain: 2.1,
  }));
  assert.deepEqual(saved, DEFAULT_SETTINGS);
  assert.deepEqual(readSettings('42'), DEFAULT_SETTINGS);
  assert.deepEqual(readSettings('[]'), DEFAULT_SETTINGS);
  assert.deepEqual(readSettings('{"crosshairColor":["cyan"]}'), DEFAULT_SETTINGS);
});

test('uses the native enhanced renderer for dot and T shapes', () => {
  const dot = settingsCommands(readSettings('{"crosshairShape":"dot","crosshairSize":"small"}'));
  for (const command of ['xhair_enable 1', 'xhair_dot 1', 'xhair_t 0', 'xhair_size 0', 'xhair_thick 2']) {
    assert.ok(dot.includes(command), command);
  }
  const tee = settingsCommands(readSettings('{"crosshairShape":"t","crosshairSize":"large","crosshairColor":"white","crosshairTranslucent":false}'));
  for (const command of ['xhair_enable 1', 'xhair_dot 0', 'xhair_t 1', 'xhair_size 8', 'xhair_color "250 250 250 255"']) {
    assert.ok(tee.includes(command), command);
  }
  assert.ok(settingsCommands(DEFAULT_SETTINGS).includes('xhair_enable 0'));
});

test('preserves selected crosshair presets and retains manual override values', () => {
  const saved = readSettings('{"hud":150,"volume":0.4}');
  const selected = setCrosshairPreset(saved, 'precision');
  assert.equal(selected.hud, 150);
  assert.equal(selected.volume, 0.4);
  assert.deepEqual(readSettings(JSON.stringify(selected)), selected);
  assert.deepEqual(crosshairPreview(selected), {
    shape: 'dot', color: 'rgb(50 250 250)', length: 0, gap: 0, thickness: 3, opacity: 1, dynamic: false,
  });
  const edited = readSettings(JSON.stringify({ ...selected, crosshairColor: 'white' }));
  assert.equal(edited.crosshairPreset, 'custom');
  assert.equal(edited.crosshairColor, 'white');
  assert.equal(crosshairPreview(CROSSHAIR_PRESETS.contrast).shape, 't');
});
