const PLAYER_NAME_KEY = 'player-name';

const playerNameInput = document.getElementById(
  'player-name-input'
) as HTMLInputElement;

try {
  playerNameInput.value = localStorage.getItem(PLAYER_NAME_KEY) ?? '';
} catch { /* The player can enter a name when storage is disabled. */ }

export function getPlayerName(): string {
  return playerNameInput.value.trim();
}

export function setPlayerName(playerName: string): void {
  playerNameInput.value = playerName;
}

export function cachePlayerName(playerName: string): void {
  try {
    localStorage.setItem(PLAYER_NAME_KEY, playerName);
  } catch { /* Starting a match does not require saving the name. */ }
}
