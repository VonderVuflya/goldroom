import assert from 'node:assert/strict';
import test from 'node:test';
import { createMatchHudState } from '../src/match-hud-state.ts';

const encode = new TextEncoder();
const packet = (...fields: (number | string)[]) => Uint8Array.from(fields.flatMap(field =>
  typeof field === 'number' ? [field] : [...encode.encode(field), 0]));

test('keeps team scores, assigned players and confirmed survivors across respawn', () => {
  const info = new Map([[1, { name: 'Лис', local: true }], [2, { name: 'Rook', local: false }]]);
  const hud = createMatchHudState({ getPlayerInfo: slot => info.get(slot) });
  hud.accept('TeamScore', packet('CT', 14, 0), 0);
  hud.accept('TeamScore', packet('TERRORIST', 8, 0), 0);
  hud.accept('ScoreAttrib', packet(1, 0), 0);
  hud.accept('TeamInfo', packet(1, 'CT'), 0);
  hud.accept('TeamInfo', packet(2, 'TERRORIST'), 0);
  assert.deepEqual(hud.roster().scores, { ct: 14, t: 8 });
  assert.equal(hud.roster().players[1].alive, null);
  hud.accept('ScoreAttrib', packet(2, 2), 0);
  assert.equal(hud.roster().players[1].alive, true);
  assert.equal(hud.accept('DeathMsg', packet(1, 2, 1, 'ak47'), 12), true);
  assert.equal(hud.roster().players[1].alive, false);
  info.set(1, { name: 'Лисица', local: true });
  assert.deepEqual(hud.view(12).kills[0], {
    at: 12, killer: { name: 'Лис', team: 'ct' }, victim: { name: 'Rook', team: 't' },
    weapon: 'ak47', headshot: true,
  });
  hud.accept('ResetHUD', packet(), 12);
  assert.equal(hud.roster().players[0].name, 'Лисица');
  assert.equal(hud.roster().players[1].alive, false);
  hud.accept('ScoreAttrib', packet(2, 0), 12);
  assert.equal(hud.roster().players[1].alive, true);
  hud.accept('TeamInfo', packet(2, 'UNASSIGNED'), 18);
  assert.deepEqual(hud.roster().players.map(player => player.slot), [1]);
  hud.accept('InitHUD', packet(), 20);
  assert.deepEqual(hud.roster(), { scores: { ct: null, t: null }, players: [] });
  assert.deepEqual(hud.view(20).kills, []);
});

test('uses server updates for the planted clock and clears it on a round result', () => {
  const hud = createMatchHudState();
  hud.accept('RoundTime', packet(0x09, 0x01), 100);
  assert.equal(hud.view(1100).seconds, 264);
  hud.accept('BombDrop', packet(0, 0, 0, 0, 0, 0, 0), 1200);
  assert.equal(hud.view(1200).clock, 'round');
  hud.accept('BombDrop', packet(0, 0, 0, 0, 0, 0, 1), 1300);
  assert.equal(hud.view(1300).clock, 'bomb');
  assert.equal(hud.view(1300).seconds, null);
  assert.equal(hud.accept('TextMsg', packet(1, '#Goldroom_BombClock', '27'), 1400), true);
  hud.accept('TextMsg', packet(4, '#Bomb_Planted'), 1450);
  assert.equal(hud.view(2700).seconds, 26);
  hud.accept('TextMsg', packet(1, '#Goldroom_BombClock', '23'), 3000);
  assert.equal(hud.view(3000).seconds, 23);
  hud.accept('TextMsg', packet(4, '#Bomb_Defused'), 3300);
  assert.equal(hud.view(3300).clock, 'round');
  assert.equal(hud.view(3300).seconds, null);
  assert.equal(hud.view(3300).messages.at(-1)?.text, 'Бомба обезврежена');
});

test('formats chat, locale tokens and plain engine notices and leaves unknown tokens native', () => {
  const hud = createMatchHudState({ getPlayerInfo: slot => slot === 2 ? { name: 'Лис', local: true } : undefined });
  hud.accept('TeamInfo', packet(2, 'CT'), 0);
  hud.accept('ScoreAttrib', packet(2, 0), 0);
  assert.equal(hud.accept('SayText', packet(2, '#Cstrike_Chat_All', '', '<тест> %s1\n'), 1), true);
  assert.equal(hud.accept('SayText', packet(3, '#Cstrike_Chat_AllDead', 'Rook', 'dead'), 2), false);
  assert.equal(hud.accept('SayText', packet(2, '#Cstrike_Name_Change', 'Лис', 'Рысь'), 3), true);
  assert.equal(hud.accept('TextMsg', packet(4, '#Game_will_restart_in', '3', '#Game_seconds'), 4), true);
  assert.equal(hud.accept('TextMsg', packet(3, '\u0004Добро пожаловать'), 5), true);
  assert.equal(hud.accept('TextMsg', packet(5, '2', '#Game_radio', 'Лис', '#Follow_me'), 5), true);
  assert.equal(hud.accept('TextMsg', packet(4, '#Unknown_Internal_Format'), 6), false);
  assert.equal(hud.accept('TextMsg', packet(2, 'console only'), 6), false);
  assert.equal(hud.accept('SayText', Uint8Array.of(2, 97), 6), false);
  assert.equal(hud.accept('RoundTime', Uint8Array.of(2), 6), false);
  assert.deepEqual(hud.view(6).messages.map(({ text, name, team }) => [text, name, team]), [
    ['<тест> %s1', 'Лис', 'ct'],
    ['Лис меняет имя на Рысь', undefined, undefined],
    ['Перезапуск через 3 сек.', undefined, undefined],
    ['Добро пожаловать', undefined, undefined],
    ['За мной', 'Лис', 'ct'],
  ]);
});

test('clears a previously synced timer on sign-out and expires transient kill entries', () => {
  const hud = createMatchHudState();
  hud.accept('RoundTime', packet(20, 0), 0);
  hud.accept('DeathMsg', packet(0, 1, 0, 'world'), 0);
  assert.equal(hud.view(10_000).seconds, 10);
  assert.deepEqual(hud.view(10_000).kills, []);
  hud.accept('TextMsg', packet(1, '#Goldroom_BombClock', '18'), 12_000);
  hud.accept('TextMsg', packet(1, '#Goldroom_BombClock', '0'), 13_000);
  assert.equal(hud.view(13_000).clock, 'round');
  assert.equal(hud.view(13_000).seconds, null);
  hud.reset();
  assert.deepEqual(hud.view(14_000), { clock: 'round', seconds: null, kills: [], messages: [] });
});
