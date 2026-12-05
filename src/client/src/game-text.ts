export function loadGameText(read: (path: string) => Uint8Array) {
  const values = new Map<string, string>();
  for (const path of ['valve/titles.txt', 'cstrike/resource/cstrike_english.txt', 'cstrike/titles.txt']) {
    try {
      const bytes = read(path);
      const text = new TextDecoder(bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : 'utf-8').decode(bytes);
      if (path.endsWith('titles.txt')) {
        for (const match of text.matchAll(/^([\w.-]+)[ \t]*\r?\n\s*\{\r?\n([^}]*?)\r?\n\}/gm)) {
          values.set(match[1], match[2].replace(/\r/g, ''));
        }
      } else {
        for (const match of text.matchAll(/^\s*"([^"]+)"\s+"([^"\r\n]*)"/gm)) {
          values.set(match[1], match[2]);
        }
      }
    } catch { /* Optional dictionaries vary between resource packs. */ }
  }
  return (key: string) => values.get(key.replace(/^#/, ''));
}
