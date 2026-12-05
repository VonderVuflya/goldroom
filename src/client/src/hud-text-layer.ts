import type { CrosshairSettings } from './crosshair';
import { CROSSHAIR_COLORS, crosshairPreview } from './crosshair';
import type { XashClientRuntime } from './goldroom-user-messages';
import './hud-text-layer.css';

type Draw = (...args: number[]) => number;

// Handled sprites are discovered from the installed game's atlas list, including
// the 320/640 variants. Other sprites (radar, crosshair, weapon wheel) stay in Xash.
function digitRects(list: string) {
  const sheets = new Map<string, Map<string, string>>();
  for (const match of list.matchAll(/^number_(\d)\s+\d+\s+(\w+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/gm)) {
    const [, digit, sheet, x, y, w, h] = match;
    let rects = sheets.get(sheet);
    if (!rects) sheets.set(sheet, rects = new Map());
    rects.set([+x, +x + +w, +y, +y + +h].join(','), digit);
  }
  return sheets;
}

export function createHudTextLayer(list: string, settings: () => CrosshairSettings) {
  const sheets = digitRects(list);
  const el = document.createElement('div');
  el.id = 'goldroom-game-labels';
  el.setAttribute('aria-hidden', 'true');
  el.hidden = true;
  document.body.append(el);
  const nodes: HTMLSpanElement[] = [];
  const metrics = document.createElement('canvas').getContext('2d');
  const font = getComputedStyle(el);
  const family = font.fontFamily;
  const weight = font.fontWeight;
  let active = false;
  function install(rt: XashClientRuntime, engine: number, redrawIndex: number) {
    const mem = () => new DataView(rt.heap().buffer);
    const get = (slot: number) => rt.tableEntry(mem().getUint32(engine + slot * 4, true));
    function hook(slot: number, sig: string, wrap: (original: Draw) => Draw) {
      const original = get(slot);
      if (original) mem().setUint32(engine + slot * 4, rt.addFunction(wrap(original), sig), true);
    }
    const redraw = rt.tableEntry(redrawIndex), screenInfo = get(12), measure = get(29);
    if (!redraw || !screenInfo || !measure) return;
    let frame = false, n = 0, width = 0, height = 0, line = 0;
    let layout = '', textColor = 'rgb(246,245,243)', spriteColor = textColor;
    const glyphWidths = new Int16Array(256);
    const sheetIds = new Map<number, Map<string, string>>();
    let current: Map<string, string> | undefined;
    const decoder = new TextDecoder('utf-8', { fatal: true }), legacy = new TextDecoder('windows-1251');
    function read(pointer: number) {
      const heap = rt.heap(), end = heap.subarray(pointer, pointer + 4096).indexOf(0);
      if (!pointer || end < 0) return '';
      try { return decoder.decode(heap.subarray(pointer, pointer + end)); }
      catch { return legacy.decode(heap.subarray(pointer, pointer + end)); }
    }
    const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
    function draw(text: string, x: number, y: number, height: number, advance: number, color: string) {
      if (!frame || n >= 512 || !text || height < 1 || advance <= 0 || !metrics) return false;
      let node = nodes[n++];
      if (!node) {
        node = document.createElement('span');
        nodes.push(node); el.append(node);
      }
      // Xash places the next character using its bitmap font's advance. Keep
      // the browser glyph inside that cell, including a small interletter gap.
      const size = height * 0.82;
      const key = `${height}/${advance}/${text}`;
      if (node.dataset.metrics !== key) {
        metrics.font = `${weight} ${size}px ${family}`;
        const tracking = size * 0.018;
        const width = metrics.measureText(text).width + tracking * text.length;
        const room = Math.max(advance * 0.8, advance - height * 0.055);
        const scale = width > room ? room / width : 1;
        node.style.fontSize = `${size}px`;
        node.style.transform = `scaleX(${scale})`;
        node.textContent = text;
        node.dataset.metrics = key;
      }
      const top = y + (height - size) / 2;
      const layout = `${x}/${top}/${color}`;
      if (node.dataset.layout !== layout) {
        node.style.left = `${x}px`;
        node.style.top = `${top}px`;
        node.style.color = color;
        node.dataset.layout = layout;
      }
      if (node.hidden) node.hidden = false;
      return true;
    }
    // Stock weapon HUD draws four centred arm rectangles using FillRGBA or
    // FillRGBABlend. Shape these in the same HUD coordinates as the stock cross.
    // Scope overlays and weapons without a crosshair never emit these arms.
    const colors = new Map(Object.entries(CROSSHAIR_COLORS).map(([key, value]) => [key, value.split(' ').map(Number)]));
    for (const slot of [11, 130]) {
      hook(slot, 'viiiiiiii', original => (x, y, w, h, r, g, b, a) => {
        const style = settings();
        if (frame && style.crosshairShape !== 'cross') {
          const cx = Math.floor(width / 2), cy = Math.floor(height / 2);
          const horizontal = y === cy && h === 1 && x !== cx && w > 0;
          const vertical = x === cx && w === 1 && y !== cy && h > 0;
          const color = colors.get(style.crosshairColor)!;
          const reticleColor = (r === color[0] && g === color[1] && b === color[2]) ||
            (r === 250 && g === 50 && b === 50); // Night vision uses a red reticle.
          if ((horizontal || vertical) && reticleColor) {
            if (style.crosshairShape === 'dot') {
              if (!horizontal || x > cx) return 0;
              const size = crosshairPreview(style).thickness;
              return original(cx - Math.floor(size / 2), cy - Math.floor(size / 2), size, size, r, g, b, a);
            }
            if (vertical && y < cy) return 0;
          }
        }
        return original(x, y, w, h, r, g, b, a);
      });
    }
    hook(0, 'ii', original => pointer => {
      const handle = original(pointer);
      const name = /(?:^|\/)(\w+)\.spr$/i.exec(read(pointer))?.[1];
      if (name && sheets.has(name)) sheetIds.set(handle, sheets.get(name)!);
      return handle;
    });
    hook(4, 'viiii', original => (id, r, g, b) => {
      current = sheetIds.get(id); spriteColor = `rgb(${r},${g},${b})`;
      return original(id, r, g, b);
    });
    hook(7, 'viiii', original => (index, x, y, rect) => {
      if (frame && current && rect && index === 0) {
        const d = mem(), left = d.getInt32(rect, true), right = d.getInt32(rect + 4, true);
        const top = d.getInt32(rect + 8, true), bottom = d.getInt32(rect + 12, true);
        const digit = current.get([left, right, top, bottom].join(','));
        if (digit && draw(digit, x, y, bottom - top, right - left, spriteColor)) return 0;
      }
      return original(index, x, y, rect);
    });
    hook(28, 'vfff', original => (r, g, b) => {
      textColor = `rgb(${Math.round(r*255)},${Math.round(g*255)},${Math.round(b*255)})`;
      return original(r, g, b);
    });
    hook(27, 'iiii', original => (x, y, str) => {
      if (!frame) return original(x, y, str);
      const text = read(str);
      // Leave embedded engine formatting and special control glyphs intact.
      if (!text || /[\x00-\x1f]|\^[0-9]/.test(text)) return original(x, y, str);
      const save = rt.stackSave();
      try {
        const ptr = rt.stackAlloc(8);
        measure(str, ptr, ptr + 4);
        const d = mem(), advance = d.getInt32(ptr, true);
        if (draw(text, x, y, d.getInt32(ptr + 4, true) || line, advance, textColor)) return x + advance;
      } finally { rt.stackRestore(save); }
      return original(x, y, str);
    });
    hook(26, 'iiiiiii', original => (x, y, ch, r, g, b) => {
      if (frame && ch >= 32 && ch < 127 && glyphWidths[ch] > 0 &&
          draw(String.fromCharCode(ch), x, y, line, glyphWidths[ch], `rgb(${r},${g},${b})`)) return glyphWidths[ch];
      return original(x, y, ch, r, g, b);
    });
    rt.replaceFunction(redrawIndex, (time, intermission) => {
      if (!active) return redraw(time, intermission);
      const save = rt.stackSave();
      try {
        const p = rt.stackAlloc(532);
        mem().setInt32(p, 532, true);
        if (!screenInfo(p)) return redraw(time, intermission);
        const d = mem();
        width = d.getInt32(p + 4, true); height = d.getInt32(p + 8, true);
        line = d.getInt32(p + 16, true);
        if (width <= 0 || height <= 0) return redraw(time, intermission);
        glyphWidths.set(new Int16Array(rt.heap().buffer, p + 20, 256));
      } finally { rt.stackRestore(save); }
      const rect = canvas.getBoundingClientRect();
      const next = `width:${width}px;height:${height}px;left:${rect.left}px;top:${rect.top}px;transform:scale(${rect.width/width},${rect.height/height})`;
      if (layout !== next) { el.style.cssText = next; layout = next; }
      frame = true; n = 0;
      try { return redraw(time, intermission); }
      finally {
        frame = false;
        for (let i = n; i < nodes.length && !nodes[i].hidden; i++) nodes[i].hidden = true;
      }
    }, 'ifi');
  }
  return { install, setActive(value: boolean) { active = value; el.hidden = !value; } };
}
