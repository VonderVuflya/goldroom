import { createHash, randomUUID } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { dir, readJson } from './storage';

const safeMap = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const maxBsp = 32 * 1024 * 1024;
const assetRoot = process.env.CS16_ROOM_ASSETS_DIR;
export const stock = process.env.CS16_STOCK_MAPS
  ? readFileSync(process.env.CS16_STOCK_MAPS, 'utf8')
      .trim()
      .split(/\s+/)
      .filter((name) => safeMap.test(name))
  : ['de_dust2'];

const dustMirrors = [
  'https://fastdl.cs2zone.ro/cstrike/maps/de_dust2x2.bsp',
  'https://pwrfactory.ru/cstrike/maps/de_dust2x2.bsp',
];
const dust = {
  id: 'de_dust2x2',
  name: 'Dust II 2×2',
  source: dustMirrors[0],
  size: 1055520,
  sha256: 'e57186338263df664480819f97730f1b2430f5c0ed73461c8dd2e265f7578c43',
};
const dustBsp = `cstrike/maps/${dust.id}.bsp`;
const dustDependencies = [
  'cstrike/cs_dust.wad',
  'valve/halflife.wad',
  'valve/models/mil_crategibs.mdl',
  ...['bk', 'dn', 'ft', 'lf', 'rt', 'up'].map((face) => `cstrike/gfx/env/des${face}.tga`),
];

const fail = (status: number, message: string): never => {
  throw new Response(message, { status });
};
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function roomMaps(id: string) {
  const uploaded = readdirSync(join(dir(id), 'maps'))
    .filter((file) => file.endsWith('.bsp'))
    .map((file) => file.slice(0, -4))
    .filter((map) => safeMap.test(map));
  return [...new Set([...stock, ...uploaded])].sort();
}

export function indexed(port: number, map: string) {
  return !assetRoot || stock.includes(map) ||
    Boolean(Object.hasOwn(roomManifest(port)?.maps ?? {}, map));
}

function roomManifest(port: number) {
  return assetRoot ? readJson(join(assetRoot, String(port), 'manifest.json')) : null;
}

function dustVersion(id: string) {
  const file = join(dir(id), 'maps', `${dust.id}.bsp`);
  try {
    const stat = lstatSync(file);
    return stat.isFile() && stat.size === dust.size && digest(readFileSync(file)) === dust.sha256
      ? 'verified' : 'different';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

export function roomMapCatalog(id: string, port: number) {
  const local = dustVersion(id);
  let status: 'available' | 'different' | 'preparing' | 'incomplete' | 'ready' = 'available';
  if (local === 'different' || stock.includes(dust.id)) status = 'different';
  if (local === 'verified') {
    const manifest = roomManifest(port);
    const assets: Array<{ path: string; sha256: string }> = manifest?.maps?.[dust.id] ?? [];
    const paths = new Set([...assets, ...(manifest?.shared ?? [])].map((asset) => asset.path.toLowerCase()));
    if (!assetRoot) status = 'ready';
    else if (!assets.some((asset) => asset.path === dustBsp && asset.sha256 === dust.sha256))
      status = 'preparing';
    else status = dustDependencies.every((path) => paths.has(path)) ? 'ready' : 'incomplete';
  }
  return { ...dust, status };
}

export function requireIndexedMap(id: string, port: number, map: string) {
  const status = map === dust.id ? roomMapCatalog(id, port).status : null;
  if (status === 'incomplete') fail(409, 'В игровых файлах сервера не хватает ресурсов карты.');
  if (status === 'preparing' || !indexed(port, map))
    fail(409, 'Файлы карты ещё готовятся. Повтори через несколько секунд.');
}

function validateBsp(bytes: Buffer) {
  const header = 4 + 15 * 8;
  if (bytes.length < header || bytes.readInt32LE(0) !== 30)
    fail(400, 'Нужна карта GoldSrc BSP версии 30.');
  for (let i = 0; i < 15; i++) {
    const start = bytes.readInt32LE(4 + i * 8),
      n = bytes.readInt32LE(8 + i * 8);
    if (start < 0 || n < 0 || start + n > bytes.length || (n && start < header))
      fail(400, 'Повреждён заголовок BSP.');
  }
  const off = bytes.readInt32LE(4), len = bytes.readInt32LE(8);
  if (!bytes.subarray(off, off + len).includes(Buffer.from('"worldspawn"')))
    fail(400, 'В карте отсутствует worldspawn.');
}

function publishMap(id: string, name: string, bytes: Buffer) {
  validateBsp(bytes);
  const maps = roomMaps(id);
  if (maps.includes(name)) fail(409, 'Карта уже установлена.');
  if (maps.length - new Set(stock).size >= 32)
    fail(409, 'Достигнут лимит пользовательских карт.');
  const folder = join(dir(id), 'maps');
  const installedSize = readdirSync(folder)
    .filter((file) => file.endsWith('.bsp'))
    .reduce((size, file) => size + statSync(join(folder, file)).size, 0);
  if (installedSize + bytes.length > 256 * 1024 * 1024)
    fail(409, 'Достигнут лимит объёма карт комнаты (256 МиБ).');
  const tmp = join(folder, '.' + randomUUID());
  try {
    writeFileSync(tmp, bytes, { mode: 0o644, flag: 'wx' });
    linkSync(tmp, join(folder, `${name}.bsp`));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      fail(409, 'Карта уже установлена.');
    throw error;
  } finally {
    rmSync(tmp, { force: true });
  }
}

export async function uploadRoomMap(id: string, req: Request) {
  const form = await req.formData();
  const file = form.get('file');
  if (!(file instanceof File) || !file.name.endsWith('.bsp') || !safeMap.test(file.name.slice(0, -4)))
    return fail(400, 'Выбери .bsp с именем из латинских букв, цифр, дефисов или подчёркиваний.');
  if (file.size > maxBsp) fail(413, 'Максимальный размер карты — 32 МиБ.');
  const map = file.name.slice(0, -4);
  publishMap(id, map, Buffer.from(await file.arrayBuffer()));
  return { map };
}

async function downloadDust() {
  for (const url of dustMirrors) {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8_000) });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        continue;
      }
      const reader = response.body.getReader();
      const bytes = Buffer.alloc(dust.size);
      let offset = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > bytes.length) {
          await reader.cancel();
          throw Error('Map exceeded the pinned size');
        }
        bytes.set(value, offset);
        offset += value.length;
      }
      if (offset === bytes.length && digest(bytes) === dust.sha256) {
        return bytes;
      }
    } catch {
      // Try the next pinned mirror after a network error or timeout.
    }
  }
  return fail(502, 'Не удалось скачать проверенную версию карты. Попробуй позже.');
}

export async function installCatalogMap(id: string, map: unknown) {
  if (map !== dust.id) fail(404, 'Карты нет в каталоге.');
  if (dustVersion(id) === 'verified') return { map: dust.id, created: false };
  if (roomMaps(id).includes(dust.id)) fail(409, 'В комнате уже есть другая версия карты.');
  const bytes = await downloadDust();
  // Another request may have installed the verified file during the download.
  if (dustVersion(id) === 'verified') return { map: dust.id, created: false };
  publishMap(id, dust.id, bytes);
  return { map: dust.id, created: true };
}
