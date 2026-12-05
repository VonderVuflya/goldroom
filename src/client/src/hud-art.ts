// The installed CS client already includes the team portraits and the kill icons.
// Decode only the stock formats used by these optional UI resources.
type ReadBytes = (path: string) => Uint8Array;
function bitmap(width: number, height: number, paint: (rgba: Uint8ClampedArray) => void): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  const pixels = context.createImageData(width, height);
  paint(pixels.data);
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}

function portrait(bytes: Uint8Array): string | undefined {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 18 || bytes[1] !== 0 || bytes[2] !== 2 || bytes[16] !== 32) return;
  const width = d.getUint16(12, true), height = d.getUint16(14, true);
  const start = 18 + bytes[0];
  if (!width || !height || width > 1024 || height > 1024 || start + width * height * 4 > bytes.length) return;
  return bitmap(width, height, rgba => {
    for (let y = 0; y < height; y++) {
      const row = bytes[17] & 32 ? y : height - y - 1;
      for (let x = 0; x < width; x++) {
        const src = start + (row * width + x) * 4, dst = (y * width + x) * 4;
        rgba[dst] = bytes[src + 2];
        rgba[dst + 1] = bytes[src + 1];
        rgba[dst + 2] = bytes[src];
        rgba[dst + 3] = bytes[src + 3];
      }
    }
  });
}

export function loadHudArt(read: ReadBytes): (weapon: string) => string | undefined {
  for (const [side, model] of [['ct', 'gign'], ['t', 'leet']]) {
    try {
      const url = portrait(read('gfx/vgui/' + model + '.tga'));
      if (url) document.documentElement.style.setProperty('--goldroom-portrait-' + side, 'url(' + url + ')');
    } catch { /* Custom resource packs can omit a portrait. */ }
  }
  const icons = new Map<string, string>();
  const sheets = new Map<string, Uint8Array>();
  try {
    const list = new TextDecoder().decode(read('sprites/hud.txt'));
    for (const line of list.split(/\r?\n/)) {
      const fields = line.trim().split(/\s+/);
      const [id, resolution, name] = fields;
      if (!/^d_[\w]+$/.test(id) || resolution !== '640' || !/^\w+$/.test(name)) continue;
      const [x, y, w, h] = fields.slice(3, 7).map(Number);
      if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 || w > 256 || h > 128) continue;
      let sheet = sheets.get(name);
      if (!sheet) {
        try { sheet = read('sprites/' + name + '.spr'); } catch { continue; }
        sheets.set(name, sheet);
      }
      const d = new DataView(sheet.buffer, sheet.byteOffset, sheet.byteLength);
      if (sheet.length < 42 || d.getUint32(0, true) !== 0x50534449 || d.getUint32(4, true) !== 2) continue;
      const paletteSize = d.getUint16(40, true), frame = 42 + 3 * paletteSize;
      if (frame + 20 > sheet.length || d.getInt32(frame, true) !== 0) continue;
      const width = d.getUint32(frame + 12, true), height = d.getUint32(frame + 16, true);
      if (x + w > width || y + h > height || frame + 20 + width * height > sheet.length) continue;
      const pixels = sheet.subarray(frame + 20);
      icons.set(id.slice(2), bitmap(w, h, rgba => {
        for (let i = 0; i < w * h; i++) {
          const index = pixels[(y + Math.floor(i / w)) * width + x + i % w];
          rgba.fill(255, i * 4, i * 4 + 3);
          rgba[i * 4 + 3] = sheet![42 + 3 * index] || 0;
        }
      }));
    }
  } catch { /* A missing or unfamiliar sprite atlas falls back to weapon names. */ }
  return weapon => icons.get(weapon);
}
