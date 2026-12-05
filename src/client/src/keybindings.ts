const keyStorage = 'goldroom-keybindings';
const actions = [
  ['Вперёд', '+forward', 'w'],
  ['Назад', '+back', 's'],
  ['Влево', '+moveleft', 'a'],
  ['Вправо', '+moveright', 'd'],
  ['Прыжок', '+jump', 'SPACE'],
  ['Присесть', '+duck', 'CTRL'],
  ['Шаг', '+speed', 'SHIFT'],
  ['Перезарядить', '+reload', 'r'],
  ['Использовать', '+use', 'e'],
] as const;
const defaults: string[] = actions.map(([, , key]) => key);

export function readKeybindings(raw: string | null): string[] {
  try {
    const keys: unknown = JSON.parse(raw ?? 'null');
    if (Array.isArray(keys) && keys.length === defaults.length &&
        new Set(keys).size === defaults.length && keys.every(key => defaults.includes(key))) return keys;
  } catch { /* An invalid local layout falls back to the original controls. */ }
  return [...defaults];
}

let resetLayout: (() => void) | undefined;

export function resetKeybindings(): void {
  resetLayout?.();
}

export function installKeybindings(command: (text: string) => void): void {
  const panel = document.querySelector<HTMLElement>('#game-keybindings')!;
  let keys = [...defaults];
  try { keys = readKeybindings(localStorage.getItem(keyStorage)); } catch { /* Storage is optional. */ }

  const fieldset = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = 'Клавиши движения и действий';
  fieldset.append(legend);
  const selects = actions.map(([name, action], index) => {
    const label = document.createElement('label');
    label.className = 'game-setting';
    label.append(name);
    const select = document.createElement('select');
    select.name = 'bind-' + action.slice(1);
    for (const key of defaults) select.add(new Option(key.toUpperCase(), key));
    select.value = keys[index];
    select.onchange = () => {
      const other = keys.indexOf(select.value);
      if (other < 0 || other === index) return;
      [keys[index], keys[other]] = [keys[other], keys[index]];
      selects[other].value = keys[other];
      for (const i of [index, other]) command(`bind ${keys[i]} ${actions[i][1]}`);
      try { localStorage.setItem(keyStorage, JSON.stringify(keys)); } catch { /* Applies for this match. */ }
    };
    if (keys[index] !== defaults[index]) command(`bind ${keys[index]} ${action}`);
    label.append(select);
    fieldset.append(label);
    return select;
  });

  const hint = document.createElement('p');
  hint.textContent = 'При выборе занятой клавиши два действия поменяются клавишами.';
  fieldset.append(hint);
  panel.replaceChildren(fieldset);

  resetLayout = () => {
    actions.forEach(([, action, key], index) => {
      if (keys[index] !== key) command(`bind ${key} ${action}`);
      selects[index].value = key;
    });
    keys = [...defaults];
    try { localStorage.removeItem(keyStorage); } catch { /* Applies for this match. */ }
  };
}
