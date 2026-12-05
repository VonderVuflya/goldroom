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
  account, accounts, accountSession, activate, engineTicket, listenForGameAuth,
  newLaunch, sha, token, tokenPattern,
} from './accounts';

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
  process.env.CS16_PLAY_URL || 'http://localhost:38080/game/{port}/?map={map}';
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
await listenForGameAuth(resolve(root, '.game-auth.sock'));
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
function snapshot(id: string, d: any) {
  const s = readJson(join(dir(id), 'state.json'), {});
  return {
    online: s.online === true,
    instanceId: typeof s.instanceId === 'string' ? s.instanceId : null,
    map: s.map || d.map,
    mode: modeName(s.mode) || modeName(d.mode),
    maxPlayers: s.maxPlayers || d.maxPlayers,
    players: Array.isArray(s.players) ? s.players : [],
    settings: {
      ...defaults,
      ...d.settings,
      ...s.settings,
      password: undefined,
    },
  };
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
  db.query('DELETE FROM engine_tickets WHERE used=0 AND expires<?').run(Date.now());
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
function play(r: any, d: any, s: any, auth?: { session: string; expires: number }) {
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
  const url = new URL(
    template
      .replaceAll('{port}', String(r.port))
      .replaceAll('{id}', r.id)
      .replaceAll('{map}', encodeURIComponent(s.map)),
  );
  const fragment = new URLSearchParams();
  if (d.settings.private && d.password) fragment.set('password', d.password);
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
function roomInfo(r: any) {
  const d = desired(r.id);
  return {
    id: r.id,
    name: r.name,
    ownerId: r.ownerId,
    map: d.map,
    mode: modeName(d.mode),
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
const server = Bun.serve({
  port,
  hostname: process.env.CS16_BIND || '0.0.0.0',
  maxRequestBodySize: 34 * 1024 * 1024,
  idleTimeout: 120,
  async fetch(req, server) {
    try {
      const path = new URL(req.url).pathname,
        method = req.method,
        get = method === 'GET';
      if (get && path === '/health') return new Response(null, { status: 204 });
      const game = /^\/public\/game\/(\d{4,5})\/(activate|ticket)$/.exec(path);
      if (game) {
        if (method !== 'POST') fail(405, 'Метод недоступен.');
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
        const state = snapshot(room.id, desired(room.id));
        if (!state.online || !state.instanceId) fail(503, 'Игровой сервер ещё запускается.');
        const gameCookie = readCookie(req, 'cs_game');
        if (!tokenPattern.test(gameCookie)) return fail(401, 'Игровая сессия истекла. Открой игру из панели снова.');
        throttle('game:' + sha(gameCookie), 20);
        const { id } = await body(req);
        if (typeof id !== 'string') return fail(400, 'Не удалось определить игровой аккаунт.');
        const ticket = engineTicket(gameCookie, room.id, state.instanceId, id);
        if (!ticket) fail(401, 'Игровая сессия истекла. Открой игру из панели снова.');
        return json({ ticket });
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
        return play(r, d, snapshot(r.id, d),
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
        if (
          d.running &&
          req.headers.get('X-CS16-Loading') === '1' &&
          (!d.settings.private ||
            sha(req.headers.get('X-CS16-Room-Key') || '') ===
              sha(d.password)) &&
          Date.now() - Number(d.requestedAt || 0) > 30_000
        ) {
          saveDesired(id, {
            ...d,
            wakeAt: randomUUID(),
            requestedAt: Date.now(),
          });
        }
        const state = snapshot(id, d);
        if (!indexed(Number(publicState[1]), state.map))
          return json({ online: false, map: null }, 503, {
            'Retry-After': '2',
          });
        return json({
          online: state.online,
          map: state.map,
          mode: state.mode,
          instanceId: state.instanceId,
        });
      }
      if (get && path === '/public/play') {
        const r: any = db
          .query('SELECT * FROM rooms ORDER BY port LIMIT 1')
          .get();
        if (!r) fail(404, 'Комната ещё не создана.');
        const d = desired(r.id);
        if (d.settings.private)
          fail(403, 'Для этой комнаты нужно приглашение.');
        return play(r, d, snapshot(r.id, d));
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
        const permissions = /^\/api\/users\/([^/]+)\/game-admin$/.exec(path);
        if (path === '/api/users' || permissions) {
          if (!user.owner) fail(403, 'Пользователями управляет владелец сервера.');
          if (path === '/api/users' && get) return json({ users: accounts() });
          if (path === '/api/users' && method === 'POST') {
            const b = await body(req);
            const name = userName(b.name);
            const hash = await Bun.password.hash(password(b.password, 10));
            const id = randomUUID();
            if (!db.query('INSERT OR IGNORE INTO users VALUES(?,?,?)').run(id, name, hash).changes)
              fail(409, 'Логин уже занят.');
            return json({ user: account(id) }, 201);
          }
          if (permissions && method === 'PUT') {
            const id = permissions[1];
            const target = account(id);
            if (!target) return fail(404, 'Пользователь не найден.');
            if (target.owner) fail(409, 'Игровые права владельца действуют постоянно.');
            const { gameAdmin } = await body(req);
            if (typeof gameAdmin !== 'boolean') fail(400, 'Укажи новое состояние игровых прав.');
            if (gameAdmin) db.query('INSERT OR IGNORE INTO game_admins VALUES(?)').run(id);
            else db.query('DELETE FROM game_admins WHERE user=?').run(id);
            return json({ user: account(id) });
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
            rooms: rows
              .filter(
                (r) =>
                  r.ownerId === user.id ||
                  !desired(String(r.id)).settings.private,
              )
              .map(roomInfo),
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
        if (action === 'mods' || action === 'mods/upload' || action === 'mods/restart') {
          if (!r) return fail(404, 'Комната не найдена.');
          const manage = r.ownerId === user.id || user.owner;
          const rights = { manage, upload: user.owner };
          if (get && action === 'mods') {
            if (!manage && desired(id).settings.private) return fail(404, 'Комната не найдена.');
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
        if (
          !r ||
          (r.ownerId !== user.id &&
            (!get || action === 'console' || desired(id).settings.private))
        )
          fail(404, 'Комната не найдена.');
        let d = desired(id);
        const s = snapshot(id, d);
        if (get && !action) {
          ingest(id);
          return json({
            room: roomInfo(r),
            state: s,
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
        if (get && action === 'play') return play(r, d, s, { session, expires: authenticated.expires });
        if (get && action === 'console') {
          server.timeout(req, 0);
          return streamLog(id, req);
        }
        if (method !== 'POST') fail(405, 'Метод недоступен.');
        if (action === 'invite') {
          const t = token();
          db.query('UPDATE rooms SET invite=? WHERE id=?').run(sha(t), id);
          return json({ url: origin + '/join/' + t });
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
        } else if (action === 'mode') {
          const mode = modeName(b.mode);
          if (!mode) fail(400, 'Неизвестный режим.');
          setLegacyRoomMode(id, mode!);
        } else if (action === 'map') {
          if (!roomMaps(id).includes(b.map)) fail(400, 'Карта не установлена.');
          requireIndexedMap(id, r.port, b.map);
          if (live.online && d.map === b.map && live.map !== b.map)
            send(id, ['changelevel ' + b.map]);
          saveDesired(id, { ...d, map: b.map });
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
          if (
            live.online &&
            d.password === pw &&
            startMoney === d.settings.startMoney &&
            freezeTime === d.settings.freezeTime &&
            gravity === d.settings.gravity &&
            b.friendlyFire === d.settings.friendlyFire &&
            b.private === d.settings.private
          )
            send(id, [
              'mp_startmoney ' + startMoney,
              'mp_freezetime ' + freezeTime,
              'sv_gravity ' + gravity,
              'mp_friendlyfire ' + Number(b.friendlyFire),
              'sv_password "' + pw + '"',
            ]);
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
        } else if (action === 'kick') {
          const pid = Number(b.id);
          if (
            !Number.isSafeInteger(pid) ||
            pid <= 0 ||
            !live.players.some((p: any) => Number(p.id) === pid)
          )
            fail(409, 'Игрок уже покинул сервер.');
          send(id, ['kick #' + pid]);
        } else if (action === 'bots') {
          const team = String(b.team || 'auto').toLowerCase();
          if (!['ct', 't', 'auto'].includes(team))
            fail(400, 'Неизвестная команда.');
          send(id, [team === 'auto' ? 'bot_add' : 'bot_add ' + team]);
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
