import font0 from './client-libs/font0_cp1251.fnt?url';
import font1 from './client-libs/font1_cp1251.fnt?url';
import font2 from './client-libs/font2_cp1251.fnt?url';
import { getRoomUrls, readLiveRoom, type LiveRoom } from './assets';
import { readRoomPassword } from './commands';
import { createEngine, type GoldroomUI } from './engine';
import { gameAuth } from './game-auth';
import { installGameMenu } from './game-menu';
import { readSettings, SETTINGS_KEY } from './game-settings';
import { installKeybindings } from './keybindings';
import { getGameFiles } from './gamefiles';
import { showDesktop, updateProgress, updateStatus } from './desktop';
import { installMatchHud } from './match-hud';
import { createMatchRoomState } from './match-room-state';
import { installTeamPicker } from './team-picker';
import { createHudTextLayer } from './hud-text-layer';
import { loadHudArt } from './hud-art';
import { loadGameText } from './game-text';
import { createPlayerName } from './player';
import { GameVoice } from './voice';
import type { Xash3DWebRTC } from './webrtc';

const playButton = document.getElementById('play-button') as HTMLButtonElement;
const cacheWarning = document.getElementById('cache-warning')!;
const playerName = createPlayerName(document.getElementById('player-name-input') as HTMLInputElement);
const voice = new GameVoice(document.getElementById('game-voice-status')!);
try { voice.setPreferences(readSettings(localStorage.getItem(SETTINGS_KEY))); }
catch { /* The game can run with storage disabled. */ }
const href = new URL(window.location.href);
const fragment = href.hash;
const flags = new URLSearchParams(fragment.slice(1));
const autoJoin = flags.get('rejoin') === '1';
const managedId = /^\/game\/([a-f0-9-]{36})\/$/.exec(href.pathname)?.[1];
let account: ReturnType<typeof gameAuth>;
let loadedPlayerProfile = false;
if (flags.has('password') || flags.has('auth') || autoJoin) {
  href.hash = '';
  window.history.replaceState(window.history.state, '', href);
}
let room = getRoomUrls(href.href);
let mounted: { engine: Xash3DWebRTC; map: string } | undefined;
let enginePromise: Promise<Xash3DWebRTC> | undefined;

async function initApp() {
  playButton.disabled = true;
  playButton.textContent = 'Play';
  let loadingHeartbeat: number | undefined;
  try {
    if (managedId) {
      const response = await fetch('/public/rooms/' + managedId + '/endpoint', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!response.ok) throw new Error('Не удалось открыть комнату.');
      const { port } = await response.json();
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Некорректный адрес игровой комнаты.');
      room = getRoomUrls(new URL('/game/' + port + '/', href).href);
    }
    account ??= gameAuth(new URL('./', room.state), flags.get('auth'));
    const password = readRoomPassword(fragment);
    if (!loadedPlayerProfile) {
      const profile = await account.activate();
      if (profile) playerName.load(profile);
      loadedPlayerProfile = true;
    }
    const loadingStatus = () => getLiveRoom({ password });
    loadingHeartbeat = window.setInterval(() => void loadingStatus(), 25_000);
    let live = await loadingStatus();
    if (managedId) {
      // A bookmarked public room may still be waking after an idle shutdown.
      for (let attempt = 0; !live && attempt < 12; attempt++) {
        updateStatus('Ожидание запуска комнаты…');
        await new Promise(resolve => setTimeout(resolve, 1500));
        live = await loadingStatus();
      }
      if (!live) throw new Error('Комната сейчас недоступна. Попробуйте ещё раз.');
    }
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
    updateStatus('Connecting to game room…');
    await engine.connect(room.websocket);
    updateStatus('Game loaded successfully!');
    const state = current ?? live;
    playButton.onclick = () => {
      if (account.hasRoom) voice.unlockPlayback();
      void startWithAccount(engine, map, state, password);
    };
    playButton.disabled = false;
    if (autoJoin) void startWithAccount(engine, map, state, password);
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
  await Promise.all([font0, font1, font2].map(async (url, size) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Не удалось загрузить игровой шрифт.');
    engine.em.FS.writeFile(`/rodir/cstrike/font${size}_cp1251.fnt`, new Uint8Array(await response.arrayBuffer()));
  }));
  engine.em.FS.chdir('/rodir');
  return { engine, map };
}

async function getLiveRoom(loading?: { password: string | null }, cancel?: AbortSignal): Promise<LiveRoom | null> {
  try {
    const headers = new Headers();
    if (loading) {
      headers.set('X-CS16-Loading', '1');
      if (loading.password) headers.set('X-CS16-Room-Key', loading.password);
    }
    const timeout = AbortSignal.timeout(3_000);
    const response = await fetch(room.state, {
      cache: 'no-store',
      mode: 'same-origin',
      redirect: 'error',
      signal: cancel ? AbortSignal.any([cancel, timeout]) : timeout,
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
  if (managedId) destination.search = '';
  else if (map !== null) destination.searchParams.set('map', map);
  const fragment = new URLSearchParams();
  if (password) fragment.set('password', password);
  if (autoStart) fragment.set('rejoin', '1');
  destination.hash = fragment.toString();
  window.history.replaceState(window.history.state, '', destination);
  window.location.reload();
}

async function startWithAccount(engine: Xash3DWebRTC, map: string, state: LiveRoom | null, password: string | null) {
  playButton.disabled = true;
  try {
    const current = account.hasRoom || state ? await getLiveRoom() : null;
    if (current && current.map !== map) {
      rejoin(current.map, password, true);
      return;
    }
    await engine.connect(room.websocket);
    const credentials = await account.ticket();
    start(engine, current ?? { map, instanceId: state?.instanceId ?? null }, password, credentials);
  } catch (error) {
    updateStatus(error instanceof Error ? error.message : 'Could not sign in to the game.');
    playButton.disabled = false;
  }
}

function start(
  engine: Xash3DWebRTC, state: LiveRoom, password: string | null,
  credentials: Awaited<ReturnType<typeof account.ticket>>,
): void {
  const initialName = playerName.save();
  const nativeUI = engine.em!.Module as GoldroomUI;
  const runCommand = (command: string) => engine.Cmd_ExecuteString(command);
  const readAsset = (path: string) => engine.em!.FS.readFile('/rodir/' + path);
  const localize = loadGameText(readAsset);
  let atlas = '';
  try { atlas = new TextDecoder().decode(readAsset('cstrike/sprites/hud.txt')); } catch { /* Optional sprite atlas. */ }
  const gameLabels = createHudTextLayer(atlas, () => menu.getSettings());
  nativeUI.installGoldroomHudText = gameLabels.install;
  const weaponIcon = loadHudArt(path => readAsset('cstrike/' + path));
  let menu: ReturnType<typeof installGameMenu>;
  const picker = installTeamPicker(runCommand, { beforeOpen: () => menu.suspend(), localize });
  const hud = installMatchHud({
    getPlayerInfo: slot => nativeUI.getGoldroomPlayerInfo?.(slot),
    onRoster: roster => picker.updateRoster(roster),
    localize, weaponIcon,
  });
  const roomState = createMatchRoomState(state, {
    readRoom: signal => getLiveRoom(undefined, signal),
    readRound: credentials ? round => account.roundState(credentials.roleToken, round) : undefined,
    setAdmin: allowed => menu.setAdmin(allowed),
    rejoin: map => rejoin(map, password, true),
  });
  nativeUI.onGoldroomUserMessage = (name, payload) => {
    if (roomState.onMessage(name, payload)) return true;
    const picked = picker.handleMessage(name, payload);
    return picked || hud.onUserMessage(name, payload);
  };
  menu = installGameMenu(runCommand, nativeUI, credentials ? voice : undefined, () => {
    finish('Вы вышли из матча.');
    engine.Cmd_ExecuteString('disconnect');
    rejoin(mounted?.map ?? room.map, password, false);
  }, {
    get: playerName.get,
    set: (value) => playerName.rename(value, runCommand),
  }, {
    teamOpen: () => picker.open,
    chatOpen: value => hud.setChatOpen(value),
    showChat: value => hud.setShowChat(value),
  });
  let finished = false;
  let matchActive = false;
  let joined = false;
  nativeUI.hideGoldroomNativeHud = part => part === 'timer' && matchActive;
  let joinTimer: number | undefined;

  function showRetry(message: string): void {
    updateStatus(message);
    playButton.textContent = 'Retry';
    playButton.onclick = () => {
      playerName.save();
      rejoin(mounted?.map ?? room.map, password, false);
    };
    playButton.disabled = false;
  }

  function finish(message: string): void {
    if (finished) return;
    finished = true;
    window.clearTimeout(joinTimer);
    joinTimer = undefined;
    updateMatchState(false);
    window.removeEventListener('beforeunload', promptOnLeave);
    showRetry(message);
  }

  function recoverConnection(message: string): void {
    if (finished) return;
    finish(message);
    void roomState.recover();
  }

  function updateMatchState(active: boolean): void {
    if (active && finished) return;
    const wasActive = matchActive;
    roomState.setActive(active);
    if (active && !wasActive && joined && credentials) {
      // Xash can finish a new sign-on before the room snapshot catches up.
      // The old ticket was consumed on the previous sign-on.
      rejoin(null, password, true);
      return;
    }
    matchActive = active;
    if (active !== wasActive) voice.setSession(active && credentials ? () => account.openVoice(credentials.roleToken) : undefined);
    gameLabels.setActive(active);
    hud.setActive(active);
    if (!active && (wasActive || finished)) picker.reset();
    menu.setActive(active);
    showDesktop(!active);
    if (active) {
      joined = true;
      window.clearTimeout(joinTimer);
      joinTimer = undefined;
      playButton.disabled = true;
      window.addEventListener('beforeunload', promptOnLeave);
    } else if (wasActive && !finished) {
      window.removeEventListener('beforeunload', promptOnLeave);
      showRetry('Вы отключены от матча.');
      void roomState.recover();
    }
  }

  nativeUI.onGoldroomMatchState = (active) => {
    const failedJoin = !active && joinTimer !== undefined;
    queueMicrotask(() => {
      if (failedJoin) recoverConnection('Не удалось войти в матч.');
      else updateMatchState(active);
    });
  };
  engine.onDisconnect = () => recoverConnection('Соединение с игровой комнатой потеряно.');
  if (!engine.connected) {
    recoverConnection('Соединение с игровой комнатой потеряно.');
    return;
  }
  updateStatus('Подключение к матчу…');

  // The Emscripten entry point can defer main until its runtime dependencies finish.
  Object.assign(nativeUI, { onAbort: () => finish('Игровой движок остановился.'), postRun: [() => {
    if (finished) return;
    menu.init();
    installKeybindings(command => engine.Cmd_ExecuteString(command));
    engine.Cmd_ExecuteString('_vgui_menus 0');
    // Keep console history available without drawing duplicate notices over the match HUD.
    engine.Cmd_ExecuteString('con_notifytime 0');
    engine.Cmd_ExecuteString('setinfo _grhud 1');
    if (!window.matchMedia('(hover: hover)').matches) {
      engine.Cmd_ExecuteString('touch_enable 1');
    }
    engine.Cmd_ExecuteString(`name "${initialName}"`);
    if (password) engine.Cmd_ExecuteString(`password "${password}"`);
    if (credentials) {
      engine.Cmd_ExecuteString(`setinfo _cs16 "${credentials.ticket}"`);
      // The room consumes the ticket once at sign-on. Clear the client copy
      // after its short validity window, including on an unsuccessful join.
      window.setTimeout(() => engine.Cmd_ExecuteString('setinfo _cs16 ""'), 60_000);
    }
    engine.Cmd_ExecuteString('connect 127.0.0.1:8080');
    joinTimer = window.setTimeout(() => recoverConnection('Не удалось войти в матч.'), 45_000);
  }] });
  try {
    engine.main();
  } catch (error) {
    console.error('Failed to start game:', error);
    finish('Не удалось запустить игровой движок.');
  }
}

void initApp();
