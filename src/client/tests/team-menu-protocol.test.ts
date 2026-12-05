import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTeamMenuDecoder, randomClassCommand, teamMenuCommand } from '../src/team-menu-protocol.ts';

const textMenu = (slots: number, more: boolean, text: string, time = -1) => Uint8Array.of(
  slots & 255, slots >>> 8, time & 255, Number(more), ...new TextEncoder().encode(text), 0,
);

test('initial and in-game ShowMenu packets expose only the server-enabled keys', () => {
  const { decode } = createTeamMenuDecoder();
  const initial = decode('ShowMenu', textMenu(0x33, false, '#Team_Select_Spect'));
  assert.deepEqual(initial, { kind: 'team', slots: 0x33, duration: -1, format: 'text' });
  if (!initial || initial.kind !== 'team') assert.fail('Expected a team menu');
  assert.equal(teamMenuCommand(initial, 6), 'menuselect 6');
  assert.equal(teamMenuCommand(initial, 10), undefined);

  const inGame = decode('ShowMenu', textMenu(0x213, false, '#IG_Team_Select', 8));
  assert.deepEqual(inGame, { kind: 'team', slots: 0x213, duration: 8, format: 'text' });
  if (!inGame || inGame.kind !== 'team') assert.fail('Expected a team menu');
  assert.equal(teamMenuCommand(inGame, 10), 'menuselect 10');
  assert.equal(teamMenuCommand(inGame, 6), undefined);
});

test('a split ShowMenu localization key is captured only when its final chunk matches', () => {
  const { decode } = createTeamMenuDecoder();
  assert.deepEqual(decode('ShowMenu', textMenu(0x1f, true, '#Terro')), { kind: 'pending' });
  assert.equal(decode('TeamScore', Uint8Array.of(0)), undefined);
  assert.deepEqual(decode('ShowMenu', textMenu(0x1f, false, 'rist_Select')), {
    kind: 't', slots: 0x1f, duration: -1, format: 'text',
  });
  assert.deepEqual(decode('ShowMenu', textMenu(0x1f, true, '#C')), { kind: 'pending' });
  assert.deepEqual(decode('ShowMenu', textMenu(0x1f, false, 'T_BuyRifle')), { kind: 'native' });
});

test('a known-looking continuation in an unrelated AMX menu stays in the native client', () => {
  const { decode } = createTeamMenuDecoder();
  assert.deepEqual(decode('ShowMenu', textMenu(0x1f, true, 'AMX Menu')), { kind: 'pending' });
  assert.deepEqual(decode('ShowMenu', textMenu(0x1f, false, '#CT_Select')), { kind: 'native' });
  assert.deepEqual(decode('ShowMenu', textMenu(0, false, '')), { kind: 'close' });
  assert.deepEqual(decode('ShowMenu', textMenu(0x1f, false, '#CT_Select')), {
    kind: 'ct', slots: 0x1f, duration: -1, format: 'text',
  });
});

test('a chunked AMX menu preserves option order, disabled rows and non-option text', () => {
  const { decode } = createTeamMenuDecoder();
  assert.deepEqual(decode('ShowMenu', textMenu(0x201, true, '\\yМеню сервера\n\\r1.\\w Под')), { kind: 'pending' });
  const menu = decode('ShowMenu', textMenu(0x201, false, 'ключиться\n\\d2. Недоступно\nВойдите в профиль\n0. Выход'));
  assert.deepEqual(menu, {
    kind: 'generic', slots: 0x201, duration: -1, format: 'text', title: 'Меню сервера', rows: [
      { text: 'Подключиться', slot: 1 }, { text: 'Недоступно', slot: 2 },
      { text: 'Войдите в профиль' }, { text: 'Выход', slot: 10 },
    ],
  });
  if (!menu || menu.kind !== 'generic') assert.fail('Expected a browser text menu');
  assert.equal(teamMenuCommand(menu, 1), 'menuselect 1');
  assert.equal(teamMenuCommand(menu, 2), undefined);
});

test('localized radio menus use the stock title and keep incomplete menus native', () => {
  const { decode } = createTeamMenuDecoder(key => key === '#RadioA' ? 'Radio\n1. Cover me\n0. Exit' : undefined);
  assert.deepEqual(decode('ShowMenu', textMenu(0x201, false, '#RadioA')), {
    kind: 'generic', slots: 0x201, duration: -1, format: 'text', title: 'Radio',
    rows: [{ text: 'Cover me', slot: 1 }, { text: 'Exit', slot: 10 }],
  });
  assert.deepEqual(decode('ShowMenu', textMenu(0x203, false, '#RadioA')), { kind: 'native' });
  assert.deepEqual(decode('ShowMenu', textMenu(0x201, false, '#UnknownMenu')), { kind: 'native' });
});

test('VGUI menus use jointeam or joinclass and retain the server mask', () => {
  const { decode } = createTeamMenuDecoder();
  const team = decode('VGUIMenu', Uint8Array.of(2, 0x13, 2, 255, 0, 32, 0));
  const appearance = decode('VGUIMenu', Uint8Array.of(27, 0x1f, 0, 255, 0, 32, 0));
  if (!team || team.kind !== 'team' || !appearance || appearance.kind !== 'ct') assert.fail('Expected VGUI selectors');
  assert.equal(teamMenuCommand(team, 2), 'jointeam 2');
  assert.equal(teamMenuCommand(team, 10), 'menuselect 10');
  assert.equal(teamMenuCommand(appearance, 5), 'joinclass 5');
  assert.equal(teamMenuCommand(appearance, 6), undefined);
  assert.deepEqual(decode('VGUIMenu', Uint8Array.of(28, 255, 0, 255, 0, 32, 0)), { kind: 'native' });
});

test('appearance menus use the game’s random slot in both menu formats', () => {
  const { decode } = createTeamMenuDecoder();
  const text = decode('ShowMenu', textMenu(0x1f, false, '#CT_Select'));
  const vgui = decode('VGUIMenu', Uint8Array.of(26, 0x3f, 0));
  if (!text || text.kind !== 'ct' || !vgui || vgui.kind !== 't') assert.fail('Expected class menus');
  assert.equal(randomClassCommand(text), 'menuselect 5');
  assert.equal(randomClassCommand(vgui), 'joinclass 6');
});

test('automatic class selection falls back to the enabled class slots only', () => {
  const { decode } = createTeamMenuDecoder();
  const menu = decode('ShowMenu', textMenu(0x208, false, '#Terrorist_Select'));
  if (!menu || menu.kind !== 't') assert.fail('Expected a class menu');
  assert.equal(randomClassCommand(menu), 'menuselect 4');
  assert.equal(randomClassCommand({ ...menu, slots: 0x200 }), undefined);
  assert.equal(randomClassCommand({ ...menu, kind: 'team' }), undefined);
});
