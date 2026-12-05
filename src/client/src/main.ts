import { getRoomUrls, readLiveRoom, roomChanged, type LiveRoom } from './assets';
import { readRoomPassword, sanitizePlayerName } from './commands';
import { createEngine } from './engine';
import { gameAuth } from './game-auth';
import { installGameMenu } from './game-menu';
import { getGameFiles } from './gamefiles';
import { removeDesktop, updateProgress, updateStatus } from './desktop';
import { cachePlayerName, getPlayerName, setPlayerName } from './player';
import type { Xash3DWebRTC } from './webrtc';

const playButton = document.getElementById('play-button') as HTMLButtonElement;
const cacheWarning = document.getElementById('cache-warning')!;
const href = new URL(window.location.href);
const fragment = href.hash;
const flags = new URLSearchParams(fragment.slice(1));
const autoJoin = flags.get('rejoin') === '1';
const account = gameAuth(href, flags.get('auth'));
if (flags.has('password') || flags.has('auth') || autoJoin) {
  href.hash = '';
  window.history.replaceState(window.history.state, '', href);
}
const room = getRoomUrls(href.href);
let mounted: { engine: Xash3DWebRTC; map: string } | undefined;
let enginePromise: Promise<Xash3DWebRTC> | undefined;

async function initApp() {
  playButton.disabled = true;
  playButton.textContent = 'Play';
  let loadingHeartbeat: number | undefined;
  try {
    const password = readRoomPassword(fragment);
    const nickname = await account.activate();
    if (nickname) setPlayerName(nickname);
    const loadingStatus = () => getLiveRoom({ password });
    loadingHeartbeat = window.setInterval(() => void loadingStatus(), 25_000);
    const live = await loadingStatus();
    const requested = live?.map ?? room.map;
    if (!mounted || requested && mounted.map !== requested.toLowerCase()) {
      mounted = await initEngine(requested);
    }
    const { engine, map } = mounted;
    const current = await loadingStatus();
    if (current && current.map !== map) {
      rejoin(current.map, password, autoJoin);
      return;
    }
    if (live && room.map !== map) {
      href.searchParams.set('map', map);
      window.history.replaceState(window.history.state, '', href);
    }
    updateStatus('Connecting to game room…');
    await engine.connect(room.websocket);
    updateStatus('Game loaded successfully!');
    const state = current ?? live;
    playButton.onclick = () => void startWithAccount(engine, state, password);
    playButton.disabled = false;
    if (autoJoin) void startWithAccount(engine, state, password);
  } catch (error) {
    console.error('Failed to load game:', error);
    updateStatus(error instanceof Error ? error.message : 'Failed to load the game.');
    playButton.textContent = 'Retry';
    playButton.onclick = () => void initApp();
    playButton.disabled = false;
  } finally {
    window.clearInterval(loadingHeartbeat);
  }
}

async function initEngine(requested: string | null): Promise<{ engine: Xash3DWebRTC; map: string }> {
  enginePromise ??= (async () => {
    const engine = createEngine();
    await engine.init();
    return engine;
  })().catch((error: unknown) => {
    enginePromise = undefined;
    throw error;
  });
  const engine = await enginePromise;
  updateStatus('Reading game asset manifest…');
  cacheWarning.hidden = true;
  let frame: number | undefined;
  let map: string;
  const formatMiB = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
  try {
    map = await getGameFiles(room.assets, requested, (asset, bytes) => {
      const path = `/rodir/${asset.path}`;
      engine.em.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
      engine.em.FS.writeFile(path, bytes);
    }, (progress) => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        updateProgress(progress.bytes, Math.max(progress.totalBytes, 1));
        updateStatus(`Loading ${progress.map}… ${formatMiB(progress.bytes)} / ${formatMiB(progress.totalBytes)} MiB · ${progress.files} / ${progress.totalFiles} files`);
      });
    }, () => { cacheWarning.hidden = false; });
  } finally {
    if (frame !== undefined) cancelAnimationFrame(frame);
  }
  updateProgress(1, 1);
  engine.em.FS.chdir('/rodir');
  return { engine, map };
}

async function getLiveRoom(loading?: { password: string | null }): Promise<LiveRoom | null> {
  try {
    const headers = new Headers();
    if (loading) {
      headers.set('X-CS16-Loading', '1');
      if (loading.password) headers.set('X-CS16-Room-Key', loading.password);
    }
    const response = await fetch(room.state, {
      cache: 'no-store',
      mode: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
      headers,
    });
    return response.ok ? readLiveRoom(await response.json()) : null;
  } catch {
    return null;
  }
}

function promptOnLeave(event: BeforeUnloadEvent): void {
  event.preventDefault();
  event.returnValue = '';
}

function rejoin(map: string | null, password: string | null, autoStart: boolean): void {
  window.removeEventListener('beforeunload', promptOnLeave);
  const destination = new URL(window.location.href);
  if (map !== null) destination.searchParams.set('map', map);
  const fragment = new URLSearchParams();
  if (password) fragment.set('password', password);
  if (autoStart) fragment.set('rejoin', '1');
  destination.hash = fragment.toString();
  window.history.replaceState(window.history.state, '', destination);
  window.location.reload();
}

async function watchRoom(previous: LiveRoom, password: string | null): Promise<void> {
  const current = await getLiveRoom();
  if (current && roomChanged(previous, current)) {
    rejoin(current.map, password, true);
    return;
  }
  const baseline = current?.instanceId ? current : previous;
  window.setTimeout(() => void watchRoom(baseline, password), 2_000);
}

async function startWithAccount(engine: Xash3DWebRTC, state: LiveRoom | null, password: string | null) {
  playButton.disabled = true;
  try {
    const ticket = await account.ticket();
    start(engine, state, password, ticket);
  } catch (error) {
    updateStatus(error instanceof Error ? error.message : 'Could not sign in to the game.');
    playButton.disabled = false;
  }
}

function start(engine: Xash3DWebRTC, state: LiveRoom | null, password: string | null, ticket: string | null): void {
  const playerName = sanitizePlayerName(getPlayerName());
  cachePlayerName(playerName);
  const enableGameMenu = installGameMenu((command) => engine.Cmd_ExecuteString(command), () => {
    engine.Cmd_ExecuteString('disconnect');
    rejoin(mounted?.map ?? room.map, password, false);
  });

  // The Emscripten entry point can defer main until its runtime dependencies finish.
  Object.assign(engine.em!.Module, { postRun: [() => {
    enableGameMenu();
    engine.Cmd_ExecuteString('_vgui_menus 0');
    if (!window.matchMedia('(hover: hover)').matches) {
      engine.Cmd_ExecuteString('touch_enable 1');
    }
    engine.Cmd_ExecuteString(`name "${playerName}"`);
    if (password) engine.Cmd_ExecuteString(`password "${password}"`);
    if (ticket) {
      engine.Cmd_ExecuteString(`setinfo _cs16 "${ticket}"`);
      // The room consumes the ticket once at sign-on. Clear the client copy
      // after its short validity window, including on an unsuccessful join.
      window.setTimeout(() => engine.Cmd_ExecuteString('setinfo _cs16 ""'), 60_000);
    }
    engine.Cmd_ExecuteString('connect 127.0.0.1:8080');
  }] });
  engine.main();
  removeDesktop();

  window.addEventListener('beforeunload', promptOnLeave);
  if (state) void watchRoom(state, password);
}

void initApp();
