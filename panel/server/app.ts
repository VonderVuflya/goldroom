import {
  fstatSync,
  constants,
  openSync,
  closeSync,
  writeSync,
  readFileSync,
  mkdirSync,
  rmSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  db,
  root,
  dir,
  desired,
  ingest,
  modeName,
  readJson,
  saveDesired,
  logBatch,
} from './storage';
import {
  indexed,
  installCatalogMap,
  requireIndexedMap,
  roomMapCatalog,
  roomMaps,
  stock,
  uploadRoomMap,
} from './room-maps';
import {
  changeRoomMod, initialModState, restartRoomMods, roomModCatalog, setLegacyRoomMod,
  setLegacyRoomMode, uploadRoomMod,
} from './room-mods';
import {
  account, accounts, accountSession, activate, newLaunch, sha, token, tokenPattern, validGameSession,
} from './accounts';
import {
  changeGameRole, clientGameAdmin, gameAdminAtRound, gameRoleStatus, isGameRound, listenForGameAuth,
  newConnectionTicket, roleRevisionPattern,
  voiceIdentity, voicePermission,
} from './game-connections';
import {
  closeVoiceRoom, queueVoiceMute, reconcileVoiceRoom, voiceMutePending, voiceProtocol, voiceWebSocket,
  type VoiceSocketData,
} from './voice';

const port = Number(process.env.PORT || 8080);
const first = Number(process.env.CS16_FIRST_PORT || 27018);
const limit = Number(process.env.CS16_ROOM_LIMIT || 4);
if (
  !Number.isInteger(first) ||
  !Number.isInteger(limit) ||
  first < 1024 ||
  limit < 1 ||
  limit > 64 ||
  first + limit > 65536
)
  throw Error('Invalid room port range');
const template =
  process.env.CS16_PLAY_URL || 'http://localhost:38080/game/{id}/';
const origin = new URL(process.env.CS16_ORIGIN || 'http://localhost:' + port)
  .origin;
const gameOrigin = new URL(template).origin;
const dist = resolve(
  process.env.CS16_WEB_DIR || join(import.meta.dir, '../web/dist'),
);
const defaults = {
  startMoney: 800,
  freezeTime: 6,
  gravity: 800,
  friendlyFire: false,
  private: false,
};
const botDifficulties = ['noob', 'easy', 'normal', 'hard', 'expert'];
const matchSettings = ['startMoney', 'freezeTime', 'gravity', 'friendlyFire'] as const;
const fail = (code: number, message: string): never => {
  throw new Response(message, { status: code });
};
const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  });
const userName = (name: unknown) =>
  typeof name === 'string' && /^[\p{L}\p{N}_ -]{2,32}$/u.test(name.trim())
    ? name.trim()
    : fail(
        400,
        'Имя должно содержать от 2 до 32 букв, цифр, пробелов или дефисов.',
      );
function password(value: unknown, min: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > 256)
    fail(400, `Пароль должен содержать от ${min} до 256 символов.`);
  return value as string;
}
function nickname(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() ||
      /[";\\\u0000-\u001f\u007f]/.test(value) || Buffer.byteLength(value.trim()) > 31)
    fail(400, 'Ник должен занимать до 31 байта и не содержать кавычек, обратной косой черты или точки с запятой.');
  return (value as string).trim();
}
const integer = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
    ? v
    : fail(400, 'Значение вне допустимого диапазона.');
function createRoom(owner: string, name: string, map: string, mode: string) {
  const ports = new Set(
    db
      .query('SELECT port FROM rooms')
      .all()
      .map((row) => row.port),
  );
  let p = first;
  while (ports.has(p)) p++;
  if (p >= first + limit) fail(409, 'Все игровые слоты заняты.');
  const id = randomUUID();
  mkdirSync(join(dir(id), 'maps'), { recursive: true, mode: 0o700 });
  try {
    db.transaction(() => {
      db.query('INSERT INTO rooms(id,ownerId,name,port) VALUES(?,?,?,?)').run(
        id,
        owner,
        name,
        p,
      );
      saveDesired(id, {
        id,
        name,
        map,
        mode: mode.toLowerCase(),
        port: p,
        maxPlayers: 14,
        running: true,
        modState: initialModState(mode),
        wakeAt: randomUUID(),
        settings: { ...defaults },
        password: '',
      });
    })();
  } catch (e) {
    rmSync(dir(id), { recursive: true, force: true });
    throw e;
  }
  return { id, name, ownerId: owner, map, mode };
}
const ownerFile = process.env.CS16_OWNER_PASSWORD_FILE;
let owner = db.query<{ user: string }, []>('SELECT user FROM platform_owner WHERE id=1').get()?.user;
if (ownerFile && !owner) {
  const ownerName = userName(process.env.CS16_OWNER_NAME || 'admin');
  const existing = db.query<{ id: string; hash: string }, [string]>(
    'SELECT id,hash FROM users WHERE name=?',
  ).get(ownerName);
  if (existing) {
    const secret = readFileSync(ownerFile, 'utf8').trim();
    if (!await Bun.password.verify(secret, existing.hash))
      throw Error('The configured owner password does not match the existing owner account');
    db.query('INSERT INTO platform_owner VALUES(1,?)').run(existing.id);
    owner = existing.id;
  } else {
    // Older versions allowed the owner to rename the login from the profile.
    const primary = db.query<{ id: string; hash: string }, []>(
      'SELECT users.id,hash FROM users JOIN rooms ON rooms.ownerId=users.id ORDER BY rooms.port LIMIT 1',
    ).get();
    const secret = readFileSync(ownerFile, 'utf8').trim();
    if (primary) {
      if (!await Bun.password.verify(secret, primary.hash))
        throw Error('The configured owner password does not match the existing room owner');
      db.query('INSERT INTO platform_owner VALUES(1,?)').run(primary.id);
      owner = primary.id;
    } else {
      if (secret.length < 12) throw Error('Owner password too short');
      const id = randomUUID();
      const hash = await Bun.password.hash(secret);
      db.transaction(() => {
        db.query('INSERT INTO users VALUES(?,?,?)').run(id, ownerName, hash);
        db.query('INSERT INTO platform_owner VALUES(1,?)').run(id);
      })();
      owner = id;
    }
  }
}
if (owner && !db.query('SELECT 1 FROM rooms LIMIT 1').get())
  createRoom(owner, 'Counter-Strike 1.6', 'de_dust2', 'Classic');
await listenForGameAuth(resolve(root, '.game-auth.sock'), reconcileVoiceRoom);
function send(id: string, lines: string[]) {
  let fd;
  try {
    fd = openSync(
      join(dir(id), 'commands'),
      constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    if (!fstatSync(fd).isFIFO()) fail(503, 'Канал команд недоступен.');
    const buffer = Buffer.from(lines.join('\n') + '\n');
    if (writeSync(fd, buffer) !== buffer.length) throw Error();
  } catch {
    fail(503, 'Сервер пока не принимает команды.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
const roomState = (id: string) => readJson(join(dir(id), 'state.json'), {});

function roomAccess(d: any, s: any): { private: boolean; password: string | null } {
  if (s.online === true && s.accessPassword !== undefined) {
    return { private: s.settings?.private === true, password: s.accessPassword };
  }
  const isPrivate = d.settings?.private === true;
  return { private: isPrivate, password: isPrivate ? d.password : '' };
}

function snapshot(id: string, d: any, s = roomState(id)) {
  const online = s.online === true;
  const desiredMaxPlayers = Math.max(4, d.maxPlayers ?? 16);
  const botStatus = s.bots?.status;
  const desiredSettings = { ...defaults, ...d.settings, password: undefined };
  const access = roomAccess(d, s);
  const settings = { ...desiredSettings, ...(online ? s.settings : undefined), private: access.private, password: undefined };
  const voiceEnabled = (online ? s.voiceEnabled : d.voiceEnabled) === true;
  const desiredVoiceEnabled = d.voiceEnabled === true;
  return {
    online,
    instanceId: typeof s.instanceId === 'string' ? s.instanceId : null,
    voiceEnabled,
    desiredVoiceEnabled,
    voicePending: online && voiceEnabled !== desiredVoiceEnabled,
    nextMap: online && d.map !== s.map && d.mapChangeAt !== undefined && d.mapChangeAt !== s.appliedMapChangeAt ? d.map : null,
    pendingActions: online && Array.isArray(s.pendingActions) ? s.pendingActions : [],
    map: s.map || d.map,
    mode: modeName(s.mode) || modeName(d.mode),
    maxPlayers: online ? s.maxPlayers || desiredMaxPlayers : desiredMaxPlayers,
    desiredMaxPlayers,
    players: online && Array.isArray(s.players) ? s.players : [],
    bots: {
      desiredAuto: d.autoBots === true,
      auto: online && typeof s.bots?.auto === 'boolean' ? s.bots.auto : null,
      desiredDifficulty: d.botDifficulty ?? 'easy',
      difficulty: online && botDifficulties.includes(s.bots?.difficulty) ? s.bots.difficulty : null,
      status: !online ? 'offline' : ['ready', 'missing_graph'].includes(botStatus) ? botStatus : 'unavailable',
      heldSlots: online ? s.bots?.heldSlots ?? 0 : 0,
    },
    settings,
    desiredSettings,
    matchSettingsPending: online && (matchSettings.some((key) => settings[key] !== desiredSettings[key]) ||
      access.private !== desiredSettings.private || access.password !== (desiredSettings.private ? d.password : '')),
  };
}
function publicRoomState({ online, map, mode, instanceId }: ReturnType<typeof snapshot>) {
  return { online, map, mode, instanceId };
}
const readCookie = (req: Request, name: string) =>
  req.headers
    .get('cookie')
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + '='))
    ?.slice(name.length + 1) || '';
const cookie = (s: string, age: number) =>
  'cs_session=' +
  s +
  '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
  age +
  (origin.startsWith('https:') ? '; Secure' : '');
const limits = new Map<string, { count: number; until: number }>();
function throttle(key: string, n: number) {
  const now = Date.now();
  const rec = limits.get(key);
  if (!rec || rec.until < now) {
    limits.set(key, { count: 1, until: now + 60_000 });
    return;
  }
  if (++rec.count > n)
    fail(429, 'Слишком много попыток. Попробуй через минуту.');
}
setInterval(() => {
  for (const [k, v] of limits) if (v.until < Date.now()) limits.delete(k);
  db.query('DELETE FROM sessions WHERE expires<?').run(Date.now());
  db.query('DELETE FROM game_launches WHERE expires<?').run(Date.now());
}, 60_000).unref();
async function body(req: Request) {
  if (!req.headers.get('content-type')?.includes('application/json'))
    fail(415, 'Требуется JSON.');
  let v;
  try {
    const s = await req.text();
    if (s.length > 8192) fail(413, 'Запрос слишком большой.');
    v = JSON.parse(s);
  } catch (e) {
    if (e instanceof Response) throw e;
    fail(400, 'Некорректный JSON.');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v))
    fail(400, 'Требуется объект.');
  return v;
}
function play(r: any, d: any, s: any, access: ReturnType<typeof roomAccess>, auth?: { session: string; expires: number }) {
  if (!d.running || !s.online) {
    if (
      !d.running ||
      !d.wakeAt ||
      Date.now() - Number(d.requestedAt || 0) > 60_000
    ) {
      saveDesired(r.id, {
        ...d,
        running: true,
        wakeAt: randomUUID(),
        requestedAt: Date.now(),
      });
    }
    return new Response(
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="refresh" content="3"><title>Запуск комнаты</title><p>Комната запускается. Игра откроется автоматически.</p></html>',
      {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      },
    );
  }
  if (!indexed(r.port, s.map))
    return new Response('Готовятся файлы карты…', {
      headers: {
        Refresh: '3',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  const url = new URL('/game/' + r.id + '/', gameOrigin);
  const fragment = new URLSearchParams();
  if (access.private) {
    if (!access.password) fail(503, 'Пароль комнаты ещё не подтверждён сервером.');
    fragment.set('password', access.password!);
  }
  if (auth) {
    throttle('launch:' + auth.session, 20);
    fragment.set('auth', newLaunch(r.id, auth.session, auth.expires));
  }
  if (fragment.size) url.hash = fragment.toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.href,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
function roomInfo(r: any, state = snapshot(r.id, desired(r.id))) {
  return {
    id: r.id,
    name: r.name,
    ownerId: r.ownerId,
    map: state.map,
    mode: state.mode,
    online: state.online,
    humans: state.players.filter((player: { bot: boolean }) => !player.bot).length,
    bots: state.players.filter((player: { bot: boolean }) => player.bot).length,
    maxPlayers: state.maxPlayers,
  };
}
function streamLog(id: string, req: Request) {
  let timer: ReturnType<typeof setInterval>;
  const stop = () => clearInterval(timer);
  const stream = new ReadableStream({
    start(c) {
      const push = (s: string) => c.enqueue(new TextEncoder().encode(s));
      let cursor = req.headers.get('Last-Event-ID') || '',
        beat = 0;
      function tick() {
        try {
          if ((c.desiredSize ?? 0) <= 0) return;
          const batch = logBatch(join(dir(id), 'console.log'), cursor);
          cursor = batch.cursor;
          for (const { line, id: eventId } of batch.lines) {
            if (
              line &&
              !/passw|setinfo|_pw|rcon|protec|authenticat|privilege|connect.*(?:\d+\.){3}/i.test(
                line,
              )
            )
              push(
                'id: ' +
                  eventId +
                  '\ndata: ' +
                  line.replace(/[\x00-\x09\x0b-\x1f]/g, '') +
                  '\n\n',
              );
          }
          if (++beat % 10 === 0) push(': ping\n\n');
        } catch {
          stop();
          c.close();
        }
      }
      timer = setInterval(tick, 1000);
      tick();
      req.signal.addEventListener(
        'abort',
        () => {
          stop();
          try {
            c.close();
          } catch {}
        },
        { once: true },
      );
    },
    cancel: stop,
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}
const dummy = await Bun.password.hash(randomUUID());
const server = Bun.serve<VoiceSocketData>({
  port,
  hostname: process.env.CS16_BIND || '0.0.0.0',
  maxRequestBodySize: 34 * 1024 * 1024,
  idleTimeout: 120,
  websocket: voiceWebSocket,
  async fetch(req, server) {
    try {
      const path = new URL(req.url).pathname,
        method = req.method,
        get = method === 'GET';
      if (get && path === '/health') return new Response(null, { status: 204 });
      const entry = get && /^\/game\/([0-9a-f-]{36}|\d{4,5})(?:\/(?:index\.html)?)?$/.exec(path);
      if (entry) {
        const key = entry[1];
        const room = key.length <= 5
          ? db.query<{ id: string }, [number]>('SELECT id FROM rooms WHERE port=?').get(Number(key))
          : db.query<{ id: string }, [string]>('SELECT id FROM rooms WHERE id=?').get(key);
        if (!room) return fail(404, 'Комната не найдена.');
        const canonical = '/game/' + room.id + '/';
        if (path !== canonical || new URL(req.url).search)
          return new Response(null, { status: 302, headers: { Location: canonical, 'Cache-Control': 'no-store' } });
        return new Response(null, { headers: { 'X-Accel-Redirect': '/_goldroom/index.html' } });
      }
      const endpoint = get && /^\/public\/rooms\/([0-9a-f-]{36})\/endpoint$/.exec(path);
      if (endpoint) {
        const room = db.query<{ port: number }, [string]>('SELECT port FROM rooms WHERE id=?').get(endpoint[1]);
        if (!room) return fail(404, 'Комната не найдена.');
        return json({ port: room.port }, 200, { 'Cache-Control': 'no-store' });
      }
      const game = /^\/public\/game\/(\d{4,5})\/(activate|ticket|role|round-state|voice)$/.exec(path);
      if (game) {
        if (method !== (game[2] === 'voice' ? 'GET' : 'POST')) fail(405, 'Метод недоступен.');
        if (req.headers.get('origin') !== gameOrigin)
          fail(403, 'Недопустимый источник запроса.');
        const room = db.query<{ id: string }, [number]>('SELECT id FROM rooms WHERE port=?')
          .get(Number(game[1]));
        if (!room) return fail(404, 'Комната не найдена.');
        const path = '/public/game/' + game[1] + '/';
        if (game[2] === 'activate') {
          const { code } = await body(req);
          if (typeof code !== 'string' || !tokenPattern.test(code))
            return fail(400, 'Некорректный код входа в игру.');
          const activated = activate.immediate(code, room.id);
          if (!activated) return fail(401, 'Ссылка входа истекла. Открой игру из панели снова.');
          const age = Math.max(0, Math.ceil((activated.expires - Date.now()) / 1000));
          return json({ id: activated.user.id, nickname: activated.user.nickname }, 200, {
            'Set-Cookie': 'cs_game=' + activated.secret + '; Path=' + path +
              '; HttpOnly; SameSite=Strict; Max-Age=' + age +
              (gameOrigin.startsWith('https:') ? '; Secure' : ''),
          });
        }
        if (game[2] === 'voice') {
          const protocols = req.headers.get('sec-websocket-protocol')?.split(',').map(p => p.trim());
          if (protocols?.length !== 2 || protocols[0] !== voiceProtocol || !tokenPattern.test(protocols[1]))
            return fail(401, 'Требуется токен подключения.');
          const identity = voiceIdentity(room.id, protocols[1]);
          if (!identity) return fail(401, 'Подключение к игре не подтверждено.');
          const observed = roomState(room.id);
          if (!desired(room.id)?.running || observed.online !== true || observed.instanceId !== identity.instance)
            return fail(503, 'Игровой сервер ещё запускается.');
          if (server.upgrade(req, {
            headers: { 'Sec-WebSocket-Protocol': voiceProtocol },
            data: { room: room.id, ...identity },
          })) return;
          return fail(400, 'Требуется подключение WebSocket.');
        }
        if (game[2] === 'round-state') {
          const { token: secret, round } = await body(req);
          if (typeof secret !== 'string' || !tokenPattern.test(secret) || !isGameRound(round))
            return fail(400, 'Некорректный токен подключения или номер раунда.');
          const before = snapshot(room.id, desired(room.id));
          const admin = before.online && before.instanceId
            ? await gameAdminAtRound(room.id, before.instanceId, secret, round) : false;
          const state = snapshot(room.id, desired(room.id));
          if (!indexed(Number(game[1]), state.map))
            return json({ online: false, map: null }, 503, { 'Retry-After': '2' });
          if (admin === undefined && state.online && state.instanceId === before.instanceId)
            return fail(503, 'Сервер ещё подтверждает завершение раунда.');
          const gameAdmin = admin === true && state.online && state.instanceId === before.instanceId;
          return json({ ...publicRoomState(state), gameAdmin });
        }
        const state = snapshot(room.id, desired(room.id));
        if (!state.online || !state.instanceId) fail(503, 'Игровой сервер ещё запускается.');
        if (game[2] === 'role') {
          const { token: secret } = await body(req);
          if (typeof secret !== 'string' || !tokenPattern.test(secret))
            fail(400, 'Некорректный токен подключения.');
          return json({ gameAdmin: clientGameAdmin(room.id, state.instanceId!, secret) });
        }
        const { id } = await body(req);
        if (id !== null) {
          if (typeof id !== 'string') fail(400, 'Не удалось определить игровой аккаунт.');
          const gameCookie = readCookie(req, 'cs_game');
          if (!validGameSession(gameCookie, room.id, id))
            fail(401, 'Игровая сессия истекла. Открой игру из панели снова.');
        }
        const ticket = newConnectionTicket(room.id, state.instanceId!);
        if (!ticket) fail(429, 'Слишком много попыток подключения. Попробуй через минуту.');
        return json(ticket);
      }
      if (!get && req.headers.get('origin') !== origin)
        fail(403, 'Недопустимый источник запроса.');
      const session = sha(readCookie(req, 'cs_session'));
      const authenticated = accountSession(session);
      const user = authenticated ? account(authenticated.user) : null;
      if (path.startsWith('/join/') && get) {
        const t = path.slice(6);
        if (t.length !== 43) fail(404, 'Приглашение не найдено.');
        const r: any = db
          .query('SELECT * FROM rooms WHERE invite=?')
          .get(sha(t));
        if (!r) fail(404, 'Приглашение устарело.');
        const d = desired(r.id);
        const state = roomState(r.id);
        return play(r, d, snapshot(r.id, d, state), roomAccess(d, state),
          authenticated ? { session, expires: authenticated.expires } : undefined);
      }
      const publicState =
        get && /^\/public\/rooms\/(\d{4,5})\/state$/.exec(path);
      if (publicState) {
        const room = db
          .query('SELECT id FROM rooms WHERE port=?')
          .get(Number(publicState[1]));
        if (!room) fail(404, 'Комната не найдена.');
        const id = String(room!.id);
        const d = desired(id);
        const observed = roomState(id);
        const access = roomAccess(d, observed);
        if (
          d.running &&
          req.headers.get('X-CS16-Loading') === '1' &&
          (!access.private || (access.password &&
            sha(req.headers.get('X-CS16-Room-Key') || '') === sha(access.password))) &&
          Date.now() - Number(d.requestedAt || 0) > 30_000
        ) {
          saveDesired(id, {
            ...d,
            wakeAt: randomUUID(),
            requestedAt: Date.now(),
          });
        }
        const state = snapshot(id, d, observed);
        if (!indexed(Number(publicState[1]), state.map))
          return json({ online: false, map: null }, 503, {
            'Retry-After': '2',
          });
        return json(publicRoomState(state));
      }
      if (get && path === '/public/play') {
        const r: any = db
          .query('SELECT * FROM rooms ORDER BY port LIMIT 1')
          .get();
        if (!r) fail(404, 'Комната ещё не создана.');
        const d = desired(r.id);
        const state = roomState(r.id);
        const access = roomAccess(d, state);
        if (access.private)
          fail(403, 'Для этой комнаты нужно приглашение.');
        return play(r, d, snapshot(r.id, d, state), access);
      }
      if (path === '/api/me' && get) return json({ user });
      if (path === '/api/register') fail(404, 'Регистрация закрыта.');
      if (path === '/api/login' && method === 'POST') {
        throttle(server.requestIP(req)?.address || 'local', 40);
        const b = await body(req);
        const name = userName(b.name);
        const pw = password(b.password, 1);
        const u = db.query<{ id: string; hash: string }, [string]>(
          'SELECT id,hash FROM users WHERE name=?',
        ).get(name);
        if (!(await Bun.password.verify(pw, u?.hash || dummy)) || !u)
          return fail(401, 'Неверный логин или пароль.');
        const t = token(),
          age = 7 * 86400;
        db.query('INSERT INTO sessions VALUES(?,?,?)').run(
          sha(t),
          u.id,
          Date.now() + age * 1000,
        );
        return json({ user: account(u.id) }, 200, {
          'Set-Cookie': cookie(t, age),
        });
      }
      if (path === '/api/logout' && method === 'POST') {
        db.query('DELETE FROM sessions WHERE token=?').run(session);
        return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
      }
      if (path.startsWith('/api/')) {
        if (!user || !authenticated) return fail(401, 'Войди в профиль.');
        if (path === '/api/users') {
          if (!user.owner) fail(403, 'Пользователями управляет владелец сервера.');
          if (get) return json({ users: accounts() });
          if (method === 'POST') {
            const b = await body(req);
            const name = userName(b.name);
            const hash = await Bun.password.hash(password(b.password, 10));
            const id = randomUUID();
            if (!db.query('INSERT OR IGNORE INTO users VALUES(?,?,?)').run(id, name, hash).changes)
              fail(409, 'Логин уже занят.');
            return json({ user: account(id) }, 201);
          }
          return fail(405, 'Метод недоступен.');
        }
        if (path === '/api/me' && method === 'PATCH') {
          const b = await body(req);
          db.query('INSERT INTO profiles VALUES(?,?) ON CONFLICT(user) DO UPDATE SET nickname=excluded.nickname')
            .run(user.id, nickname(b.nickname ?? b.name));
          return json({ user: account(user.id) });
        }
        if (path === '/api/rooms' && get) {
          const rows = db.query('SELECT * FROM rooms ORDER BY port').all();
          return json({
            rooms: rows.flatMap(r => {
              const id = String(r.id);
              const state = snapshot(id, desired(id));
              return r.ownerId === user.id || !state.settings.private ? [roomInfo(r, state)] : [];
            }),
            canHost:
              !owner ||
              process.env.CS16_OPEN_HOSTING === '1' ||
              user.owner,
          });
        }
        if (path === '/api/rooms' && method === 'POST') {
          const b = await body(req);
          const name = userName(b.name);
          if (!stock.includes(b.map) || !modeName(b.mode))
            fail(400, 'Неизвестная карта или режим.');
          if (
            owner &&
            process.env.CS16_OPEN_HOSTING !== '1' &&
            !user.owner
          )
            fail(403, 'Создание серверов доступно владельцу платформы.');
          return json(
            { room: createRoom(user.id, name, b.map, modeName(b.mode)!) },
            201,
          );
        }
        const m = path.match(/^\/api\/rooms\/([a-f0-9-]{36})(?:\/(mods(?:\/(?:upload|restart))?|[a-z]+))?$/);
        if (!m) fail(404, 'Маршрут не найден.');
        const [, id, action] = m!;
        const r: any = db.query('SELECT * FROM rooms WHERE id=?').get(id);
        if (action === 'voice' || action === 'voicemute') {
          if (!r) return fail(404, 'Комната не найдена.');
          if (r.ownerId !== user.id && !user.owner) return fail(403, 'Голосом управляет владелец комнаты.');
          if (method !== 'PUT') return fail(405, 'Метод недоступен.');
          const b = await body(req);
          const d = desired(id);
          if (action === 'voice') {
            if (typeof b.enabled !== 'boolean') return fail(400, 'Укажи новое состояние голосового чата.');
            saveDesired(id, { ...d, voiceEnabled: b.enabled });
            return json({ enabled: b.enabled, pending: snapshot(id, { ...d, voiceEnabled: b.enabled }).voicePending });
          }
          const { connectionId, instanceId, muted } = b;
          if (typeof connectionId !== 'string' || !tokenPattern.test(connectionId) ||
              typeof instanceId !== 'string' || typeof muted !== 'boolean')
            return fail(400, 'Укажи подключение и новое состояние микрофона.');
          const state = snapshot(id, d);
          const permission = voicePermission(id, instanceId, connectionId);
          if (!d.running || !state.online || state.instanceId !== instanceId || !permission ||
              !state.players.some((player: any) => player.bot === false && player.connectionId === connectionId))
            return fail(409, 'Подключение игрока изменилось.');
          return json({ muted, pending: queueVoiceMute(id, instanceId, connectionId, muted, permission) });
        }
        if (action === 'gameadmin') {
          if (!r) return fail(404, 'Комната не найдена.');
          if (r.ownerId !== user.id && !user.owner) return fail(403, 'Правами управляет владелец комнаты.');
          if (method !== 'PUT') return fail(405, 'Метод недоступен.');
          const { connectionId, roleRevision, gameAdmin } = await body(req);
          if (typeof connectionId !== 'string' || !tokenPattern.test(connectionId) ||
              typeof roleRevision !== 'string' || !roleRevisionPattern.test(roleRevision) ||
              typeof gameAdmin !== 'boolean')
            return fail(400, 'Укажи подключение и новое состояние прав.');
          const state = snapshot(id, desired(id));
          if (!state.online || !state.instanceId ||
              !state.players.some((player: any) => player.bot === false && player.connectionId === connectionId) ||
              !changeGameRole(id, state.instanceId, connectionId, roleRevision, gameAdmin))
            return fail(409, 'Подключение или права игрока изменились.');
          return json({ ok: true }, 202);
        }
        if (action === 'mods' || action === 'mods/upload' || action === 'mods/restart') {
          if (!r) return fail(404, 'Комната не найдена.');
          const manage = r.ownerId === user.id || user.owner;
          const rights = { manage, upload: user.owner };
          if (get && action === 'mods') {
            if (!manage && roomAccess(desired(id), roomState(id)).private) return fail(404, 'Комната не найдена.');
            return json(roomModCatalog(id, rights));
          }
          if (method !== 'POST') return fail(405, 'Метод недоступен.');
          if (action === 'mods/upload') return json(await uploadRoomMod(id, req, rights), 201);
          if (!manage) return fail(403, 'Модами управляет владелец комнаты.');
          if (action === 'mods/restart') return json(restartRoomMods(id, rights));
          const { mod, action: operation, enabled } = await body(req);
          return json(operation === undefined ? setLegacyRoomMod(id, mod, enabled)
            : changeRoomMod(id, mod, operation, rights));
        }
        if (!r) fail(404, 'Комната не найдена.');
        let d = desired(id);
        const observed = roomState(id);
        const access = roomAccess(d, observed);
        if (r.ownerId !== user.id && (!get || action === 'console' || access.private))
          fail(404, 'Комната не найдена.');
        const s = snapshot(id, d, observed);
        if (get && !action) {
          ingest(id);
          return json({
            room: roomInfo(r, s),
            state: {
              ...s,
              pendingActions: r.ownerId === user.id ? s.pendingActions : [],
              players: s.players.map(({ connectionId, ...player }: any) => {
                const role = s.online && s.instanceId && typeof connectionId === 'string'
                  ? gameRoleStatus(id, s.instanceId, connectionId) : null;
                return (r.ownerId === user.id || user.owner) && role
                  ? { ...player, connectionId, ...role,
                      voiceMutePending: role.voiceMuted !== undefined && voiceMutePending(id, s.instanceId!, connectionId) }
                  : { ...player, gameAdmin: role?.gameAdmin ?? false };
              }),
            },
            maps: roomMaps(id),
            content: r.ownerId === user.id ? {
              map: roomMapCatalog(id, r.port),
              mods: roomModCatalog(id, { manage: true, upload: user.owner }),
            } : undefined,
            playUrl: '/api/rooms/' + id + '/play',
            history: db
              .query(
                'SELECT map,mode,winner,at,type FROM results WHERE room=? ORDER BY rowid DESC LIMIT 100',
              )
              .all(id),
            leaders: db
              .query(
                'SELECT player,kills,deaths FROM scores WHERE room=? ORDER BY kills DESC,deaths ASC,player LIMIT 100',
              )
              .all(id),
          });
        }
        if (get && action === 'play') return play(r, d, s, access, { session, expires: authenticated.expires });
        if (get && action === 'console') {
          server.timeout(req, 0);
          return streamLog(id, req);
        }
        if (method !== 'POST') fail(405, 'Метод недоступен.');
        if (action === 'invite') {
          const t = token();
          db.query('UPDATE rooms SET invite=? WHERE id=?').run(sha(t), id);
          return json({ url: new URL('/join/' + t, gameOrigin).href });
        }
        if (action === 'maps') return json(await uploadRoomMap(id, req), 201);
        if (action === 'mapinstall') {
          const result = await installCatalogMap(id, (await body(req)).map);
          return json({ map: result.map }, result.created ? 201 : 200);
        }
        const b = req.headers.get('content-type')?.includes('application/json')
          ? await body(req)
          : {};
        // Read again after the asynchronous body read. Updates below are synchronous and cannot interleave.
        d = desired(id);
        const live = snapshot(id, d);
        if (action === 'start' || action === 'stop') {
          saveDesired(id, {
            ...d,
            running: action === 'start',
            wakeAt: randomUUID(),
            requestedAt: Date.now(),
          });
          if (action === 'stop') closeVoiceRoom(id);
        } else if (action === 'mode') {
          const mode = modeName(b.mode);
          if (!mode) fail(400, 'Неизвестный режим.');
          setLegacyRoomMode(id, mode!);
        } else if (action === 'map') {
          if (!roomMaps(id).includes(b.map)) fail(400, 'Карта не установлена.');
          requireIndexedMap(id, r.port, b.map);
          saveDesired(id, { ...d, map: b.map, mapChangeAt: randomUUID() });
        } else if (action === 'settings') {
          const startMoney = integer(b.startMoney, 800, 16000),
            freezeTime = integer(b.freezeTime, 0, 60),
            gravity = integer(b.gravity, 100, 1000);
          if (
            typeof b.friendlyFire !== 'boolean' ||
            typeof b.private !== 'boolean'
          )
            fail(400, 'Проверь переключатели настроек.');
          const pw = b.private ? b.password || d.password : '';
          if (
            b.private &&
            (typeof pw !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(pw))
          )
            fail(
              400,
              'Пароль комнаты должен содержать 6–64 латинских буквы, цифры, дефисы или подчёркивания.',
            );
          saveDesired(id, {
            ...d,
            settings: {
              startMoney,
              freezeTime,
              gravity,
              friendlyFire: b.friendlyFire,
              private: b.private,
            },
            password: pw,
          });
        } else if (action === 'slots') {
          const maxPlayers = integer(b.maxPlayers, 4, 32);
          if (typeof b.autoBots !== 'boolean') fail(400, 'Проверь переключатель автозаполнения.');
          if (b.botDifficulty !== undefined && !botDifficulties.includes(b.botDifficulty))
            fail(400, 'Неизвестный уровень сложности ботов.');
          saveDesired(id, {
            ...d,
            ...(maxPlayers !== live.desiredMaxPlayers ? { maxPlayers } : {}),
            autoBots: b.autoBots,
            ...(b.botDifficulty !== undefined ? { botDifficulty: b.botDifficulty } : {}),
          });
        } else if (action === 'kick' || action === 'botkick') {
          const pid = b.id;
          const isBot = action === 'botkick';
          if (
            !live.online ||
            !live.instanceId || b.instanceId !== live.instanceId ||
            b.map !== live.map ||
            !Number.isSafeInteger(pid) ||
            pid <= 0 ||
            !live.players.some((p: any) => p.id === pid && (p.bot === true) === isBot)
          )
            fail(409, isBot ? 'Бот уже покинул сервер.' : 'Игрок уже покинул сервер.');
          send(id, [`next_round ${live.instanceId} ${live.map} ${isBot ? 'bot_kick' : 'kick'} #${pid}`]);
          return json({ ok: true, pending: true }, 202);
        } else if (action === 'bots') {
          const team = String(b.team || 'auto').toLowerCase();
          if (!['ct', 't', 'auto'].includes(team))
            fail(400, 'Неизвестная команда.');
          if (live.bots.status === 'missing_graph')
            fail(409, 'Для текущей карты у YaPB отсутствует граф навигации.');
          if (live.bots.status !== 'ready') fail(409, 'YaPB сейчас недоступен.');
          if (live.bots.desiredAuto || live.bots.auto !== false)
            fail(409, 'Дождись выключения автозаполнения перед ручным добавлением бота.');
          if (live.maxPlayers !== live.desiredMaxPlayers) fail(409, 'Комната меняет лимит игроков.');
          if (live.players.length >= live.maxPlayers) fail(409, 'В комнате нет свободных мест.');
          if (!live.instanceId || b.instanceId !== live.instanceId || b.map !== live.map)
            fail(409, 'Комната или карта изменились.');
          send(id, [`next_round ${live.instanceId} ${live.map} bot_add ${team}`]);
          return json({ ok: true, pending: true }, 202);
        } else if (action === 'restart') send(id, ['sv_restart 1']);
        else fail(404, 'Действие не найдено.');
        return json({ ok: true });
      }
      if (!get) fail(405, 'Метод недоступен.');
      const target = resolve(dist, '.' + decodeURIComponent(path));
      if (target !== dist && !target.startsWith(dist + sep))
        fail(404, 'Файл не найден.');
      let file = Bun.file(target);
      if (!path.includes('.')) file = Bun.file(join(dist, 'index.html'));
      if (!(await file.exists())) fail(404, 'Файл не найден.');
      return new Response(file, {
        headers: {
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'same-origin',
          'Content-Security-Policy':
            "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
        },
      });
    } catch (e) {
      if (e instanceof Response)
        return json({ error: await e.text() }, e.status);
      console.error(
        'CS16 API:',
        e instanceof Error ? e.name : 'request failed',
      );
      return json({ error: 'Ошибка сервера.' }, 500);
    }
  },
});
console.log('CS16 panel listening on port', server.port);
