import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import catalog from '../../runtime/mod-catalog.json';
import { desired, dir, modeName, readJson, saveDesired } from './storage';

type Link = { label: string; url: string };
type Definition = {
  id: string;
  name: string;
  description: string;
  protectedReason?: string;
  infoLink?: Link;
};
type Plugin = Definition & {
  file: string;
  sourceLink?: Link;
  defaultInstalled?: boolean;
  defaultEnabled?: boolean;
};
type Action = 'install' | 'enable' | 'disable' | 'uninstall';
const gameplay: Definition[] = catalog.modes;
const plugins: Plugin[] = catalog.plugins.map(({ package: archive, ...entry }) => ({
  ...entry,
  sourceLink: archive === 'base' || archive === 'cstrike' ? catalog.packages[archive] : undefined,
}));
const actions = new Set<Action>(['install', 'enable', 'disable', 'uninstall']);
const maxUpload = 1024 * 1024;
const maxUploads = 16;
const uploadName = /^[a-z0-9][a-z0-9_-]{0,31}\.amxx$/i;
const storedName = /^u([a-f0-9]{32})_([A-Za-z0-9][A-Za-z0-9_-]{0,31}\.amxx)$/;

const fail = (status: number, message: string): never => {
  throw new Response(message, { status });
};

export function initialModState(mode: string, legacy = false, roundHud = false) {
  const entries: Record<string, boolean> = {};
  for (const plugin of plugins)
    if (plugin.defaultInstalled) entries[plugin.id] = plugin.defaultEnabled === true;
  if (legacy) {
    entries.roundHud = roundHud;
    for (const entry of gameplay)
      if (!entry.protectedReason) entries[entry.id] = true;
  } else if (mode !== 'Classic') {
    entries[mode] = true;
  }
  return { version: 1, entries };
}

function modState(d: any) {
  if (d.modState === undefined)
    return initialModState(modeName(d.mode) ?? 'Classic', true, d.mods?.roundHud === true);
  if (d.modState?.version !== 1 || !d.modState.entries ||
      typeof d.modState.entries !== 'object' || Array.isArray(d.modState.entries))
    return fail(409, 'Формат настроек модов комнаты не поддерживается.');
  return d.modState as ReturnType<typeof initialModState>;
}

function saveMods(id: string, d: any, mode: string, entries: Record<string, boolean>) {
  saveDesired(id, {
    ...d,
    mode: mode.toLowerCase(),
    mods: { ...d.mods, roundHud: entries.roundHud === true },
    modState: { version: 1, entries },
  });
}

const packageDir = (id: string) => join(dir(id), 'mod-packages');

function uploadedPlugin(file: string): Plugin | undefined {
  const match = storedName.exec(file);
  if (!match) return;
  return {
    id: 'upload-' + match[1],
    name: match[2],
    description: 'Пользовательский AMXX-плагин этой комнаты.',
    file,
  };
}

function httpSourceUrl(value: string) {
  if (!/^https?:\/\/[^/?#\\\s]+/i.test(value)) return;
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username || url.password) return;
  return url.href;
}

function readUploadedSource(path: string) {
  try {
    const url = httpSourceUrl(readFileSync(path, 'utf8'));
    if (url) return { label: 'Первоисточник файла', url };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function uploadedPlugins(id: string) {
  try {
    return readdirSync(packageDir(id), { withFileTypes: true }).flatMap((entry) => {
      const plugin = entry.isFile() && uploadedPlugin(entry.name);
      if (!plugin) return [];
      plugin.sourceLink = readUploadedSource(join(packageDir(id), plugin.file + '.url'));
      return [plugin];
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

type Rights = { manage: boolean; upload: boolean };
const noRights: Rights = { manage: false, upload: false };
function availableActions(installed: boolean, enabled: boolean, isUpload = false): Action[] {
  if (!installed) return isUpload ? [] : ['install'];
  return [enabled ? 'disable' : 'enable', 'uninstall'];
}

export function roomModCatalog(id: string, rights = noRights) {
  const d = desired(id);
  const { entries } = modState(d);
  const live = readJson(join(dir(id), 'state.json'));
  const online = live?.online === true;
  const telemetry = online ? live.modRuntime : null;
  const configured = new Set<string>(telemetry?.configured ?? []);
  const desiredMode = modeName(d.mode) ?? 'Classic';
  const activeMode = online ? modeName(live.mode) ?? null : null;
  const modes = gameplay.map((entry) => {
    const installed = Boolean(entry.protectedReason || Object.hasOwn(entries, entry.id));
    const enabled = desiredMode === entry.id;
    const active = activeMode === null ? null : activeMode === entry.id;
    const permitted = entry.protectedReason
      ? enabled ? [] : ['enable' as const]
      : availableActions(installed, enabled);
    return {
      ...entry, kind: 'mode' as const, source: entry.protectedReason ? 'system' : 'catalog',
      installed, enabled, active, protectedReason: entry.protectedReason ?? null,
      actions: rights.manage ? permitted : [],
      restartRequired: active !== null && active !== enabled,
      runtimeError: null,
    };
  });

  const uploaded = uploadedPlugins(id);
  const localFiles = new Set(uploaded.map((entry) => entry.file));
  const pendingRemovals = [...configured].flatMap((file) => {
    const plugin = !localFiles.has(file) && uploadedPlugin(file);
    return plugin ? [plugin] : [];
  });
  const pluginRows = [...plugins, ...uploaded, ...pendingRemovals].map((entry) => {
    const isUpload = entry.id.startsWith('upload-');
    const installed = isUpload ? localFiles.has(entry.file)
      : Boolean(entry.protectedReason || Object.hasOwn(entries, entry.id));
    const enabled = installed && (entry.protectedReason ? entry.defaultEnabled === true
      : entries[entry.id] === true);
    const status = telemetry?.active?.[entry.file];
    const active = telemetry ? status === 'running' || status === 'debug'
      : entry.id === 'roundHud' && online && typeof live.roundHud === 'boolean' ? live.roundHud : null;
    const wasConfigured = telemetry ? configured.has(entry.file) : null;
    const legacyEnabled = entry.id === 'roundHud' ? active === true : entry.defaultEnabled === true;
    return {
      id: entry.id, name: entry.name, description: entry.description, kind: 'plugin' as const,
      source: isUpload ? 'upload' : entry.protectedReason ? 'system' : 'catalog',
      sourceLink: entry.sourceLink, infoLink: entry.infoLink,
      installed, enabled, active, protectedReason: entry.protectedReason ?? null,
      actions: rights.manage && !entry.protectedReason && (!isUpload || rights.upload)
        ? availableActions(installed, enabled, isUpload) : [],
      restartRequired: wasConfigured !== null ? wasConfigured !== enabled
        : online && legacyEnabled !== enabled,
      runtimeError: wasConfigured && !active
        ? `AMXX: ${status || 'плагин не загрузился'}` : null,
    };
  });
  const mods = [...modes, ...pluginRows];
  const roundHud = pluginRows.find((entry) => entry.id === 'roundHud')!;
  return {
    mods, communityLinks: catalog.communityLinks, restartRequired: mods.some((entry) => entry.restartRequired),
    canUpload: rights.upload, canRestart: rights.manage, desiredMode, activeMode,
    gameplay: gameplay.map(({ name, description }) => ({ name, description })),
    visuals: [{ id: roundHud.id, name: roundHud.name, description: roundHud.description,
      enabled: roundHud.enabled, active: roundHud.active }],
  };
}

export function changeRoomMod(id: string, mod: unknown, action: unknown, rights: Rights) {
  if (typeof mod !== 'string' || !actions.has(action as Action))
    return fail(400, 'Выбери мод и допустимое действие.');
  const entry = roomModCatalog(id, rights).mods.find((item) => item.id === mod);
  if (!entry) return fail(404, 'Мод не найден.');
  if (entry.source === 'upload' && !rights.upload)
    return fail(403, 'Пользовательскими плагинами управляет владелец платформы.');
  if (!entry.actions.includes(action as Action)) return fail(409, 'Действие для этого мода недоступно.');
  const d = desired(id);
  const { entries } = modState(d);
  let mode = modeName(d.mode) ?? 'Classic';
  if (action === 'uninstall') delete entries[mod];
  else if (entry.kind === 'plugin') entries[mod] = action === 'enable';
  else if (action === 'install') entries[mod] = true;
  if (entry.kind === 'mode') {
    if (action === 'enable') mode = mod;
    else if (action !== 'install' && mode === mod) mode = 'Classic';
  }
  saveMods(id, d, mode, entries);
  if (entry.source === 'upload' && action === 'uninstall') {
    const file = uploadedPlugins(id).find((plugin) => plugin.id === mod)?.file;
    if (file) {
      const path = join(packageDir(id), file);
      rmSync(path, { force: true });
      rmSync(path + '.url', { force: true });
    }
  }
  return roomModCatalog(id, rights);
}

export function setLegacyRoomMod(id: string, mod: unknown, enabled: unknown) {
  if (mod !== 'roundHud' || typeof enabled !== 'boolean')
    return fail(400, 'Выбери мод из каталога и укажи его состояние.');
  const d = desired(id);
  const { entries } = modState(d);
  entries.roundHud = enabled;
  saveMods(id, d, modeName(d.mode) ?? 'Classic', entries);
  return { mod, enabled };
}

export function setLegacyRoomMode(id: string, mode: string) {
  const d = desired(id);
  const { entries } = modState(d);
  if (mode !== 'Classic') entries[mode] = true;
  saveMods(id, d, mode, entries);
}

export function restartRoomMods(id: string, rights: Rights) {
  const d = desired(id);
  const token = randomUUID();
  saveDesired(id, { ...d, modsRestartAt: token, wakeAt: token });
  return roomModCatalog(id, rights);
}

async function boundedMultipart(req: Request) {
  const contentType = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType) || !req.body)
    return fail(400, 'Отправь один файл .amxx в поле file.');
  const maxBody = maxUpload + 64 * 1024;
  if (Number(req.headers.get('content-length')) > maxBody)
    return fail(413, 'Максимальный размер плагина — 1 МиБ.');
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBody) return fail(413, 'Максимальный размер плагина — 1 МиБ.');
      chunks.push(value);
    }
    const form = await new Response(Buffer.concat(chunks, size), {
      headers: { 'Content-Type': contentType },
    }).formData();
    const parts = [...form];
    const file = form.get('file');
    if (form.getAll('file').length !== 1 || !(file instanceof File) ||
        !uploadName.test(file.name))
      return fail(400, 'Выбери один .amxx с именем до 32 латинских букв, цифр, дефисов или подчёркиваний.');
    if (file.size > maxUpload) return fail(413, 'Максимальный размер плагина — 1 МиБ.');
    const source = form.get('sourceUrl');
    if (form.getAll('sourceUrl').length > 1 || parts.some(([key]) => key !== 'file' && key !== 'sourceUrl') ||
        (source !== null && typeof source !== 'string'))
      return fail(400, 'Укажи одну ссылку на первоисточник.');
    const value = source?.trim();
    const sourceUrl = value ? httpSourceUrl(value) : undefined;
    if (value && !sourceUrl) return fail(400, 'Укажи HTTP(S)-ссылку без логина и пароля.');
    return { file, sourceUrl };
  } catch (error) {
    if (error instanceof Response) throw error;
    return fail(400, 'Не удалось прочитать файл .amxx.');
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function validateAmxx(bytes: Buffer) {
  const maxImage = 16 * maxUpload;
  const sections = bytes[6];
  const header = 7 + 17 * sections;
  if (!sections || sections > 3 || bytes.length < header ||
      bytes.readUInt32LE(0) !== 0x414d5858 || bytes.readUInt16LE(4) !== 0x0300)
    return fail(400, 'Нужен скомпилированный плагин AMX Mod X.');
  let has32Bit = false;
  let previousEnd = header;
  for (let offset = 7; offset < header; offset += 17) {
    const cell = bytes[offset];
    const packed = bytes.readUInt32LE(offset + 1);
    const image = bytes.readUInt32LE(offset + 5);
    const memory = bytes.readUInt32LE(offset + 9);
    const start = bytes.readUInt32LE(offset + 13);
    if (!packed || !image || !memory || Math.max(image, memory) > maxImage ||
        start < previousEnd || start + packed > bytes.length)
      return fail(400, 'Некорректный заголовок плагина AMX Mod X.');
    if (cell === 4) has32Bit = true;
    previousEnd = start + packed;
  }
  if (!has32Bit) return fail(400, 'В плагине нет 32-битного кода AMX Mod X.');
}

export async function uploadRoomMod(id: string, req: Request, rights: Rights) {
  if (!rights.upload) return fail(403, 'Загрузка плагинов доступна владельцу платформы.');
  const { file, sourceUrl } = await boundedMultipart(req);
  // Check only the package envelope. The room process is the only AMXX loader.
  const bytes = Buffer.from(await file.arrayBuffer());
  validateAmxx(bytes);
  const existing = uploadedPlugins(id);
  const name = file.name.replace(/\.amxx$/i, '.amxx');
  if (existing.some((plugin) => plugin.name.toLowerCase() === name.toLowerCase()))
    return fail(409, 'Плагин с таким именем уже установлен.');
  if (existing.length >= maxUploads)
    return fail(409, 'В комнате может быть до 16 пользовательских плагинов.');
  const folder = packageDir(id);
  mkdirSync(folder, { mode: 0o700, recursive: true });
  const prefix = 'u' + randomUUID().replaceAll('-', '');
  const temp = join(folder, '.' + prefix);
  const path = join(folder, prefix + '_' + name);
  try {
    writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
    if (sourceUrl) writeFileSync(path + '.url', sourceUrl, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    if (sourceUrl) rmSync(path + '.url', { force: true });
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
  return roomModCatalog(id, rights);
}
