import { join } from 'node:path';
import { desired, dir, modes, readJson, saveDesired } from './storage';

const descriptions: Record<(typeof modes)[number], string> = {
  Classic: 'Стандартные правила матча.',
  Deathmatch: 'Возрождение и готовое оружие.',
  GunGame: 'Смена оружия за убийства и возрождение.',
  Zombie: 'Один игрок заражает остальных ножом.',
};
const visual = {
  id: 'roundHud',
  name: 'Старт раунда на HUD',
  description: 'Показывает игрокам уведомление после окончания заморозки.',
};

export function roomModCatalog(id: string) {
  const d = desired(id);
  const live = readJson(join(dir(id), 'state.json'));
  const active = live?.online === true && typeof live.roundHud === 'boolean'
    ? live.roundHud : null;
  return {
    gameplay: modes.map((name) => ({ name, description: descriptions[name] })),
    visuals: [{ ...visual, enabled: d.mods?.roundHud === true, active }],
  };
}

export function setRoomMod(id: string, mod: unknown, enabled: unknown) {
  if (mod !== visual.id || typeof enabled !== 'boolean')
    throw new Response('Выбери мод из каталога и укажи его состояние.', { status: 400 });
  const d = desired(id);
  saveDesired(id, { ...d, mods: { ...d.mods, roundHud: enabled } });
  return { mod, enabled };
}
