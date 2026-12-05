export function readRoomPassword(fragment: string): string | null {
  const password = new URLSearchParams(fragment.slice(1)).get('password');
  if (password !== null && !/^[A-Za-z0-9_-]{6,64}$/.test(password)) {
    throw new Error('Invalid room password in the play link');
  }
  return password;
}

export function sanitizePlayerName(value: string): string {
  const name = value.replace(/[";\\\u0000-\u001f\u007f]/g, '').trim();
  const encoder = new TextEncoder();
  let result = '';
  let size = 0;
  for (const char of name) {
    size += encoder.encode(char).length;
    if (size > 31) break;
    result += char;
  }
  return result.trimEnd() || 'Player';
}

// GoldSrc accepts a quoted console argument and a byte-limited UTF-8 chat line.
export function chatCommand(text: string): string | null {
  const clean = text.replace(/[";\\\u0000-\u001f\u007f]/g, ' ').trim();
  const encoder = new TextEncoder();
  let bytes = 0, message = '';
  for (const char of clean) {
    bytes += encoder.encode(char).length;
    if (bytes > 124) break;
    message += char;
  }
  return message ? `say "${message}"` : null;
}
