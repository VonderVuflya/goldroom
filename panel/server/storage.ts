import { Database } from 'bun:sqlite';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  openSync,
  readSync,
  fstatSync,
  closeSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import modCatalog from '../../runtime/mod-catalog.json';

export const data = process.env.CS16_DATA_DIR || './var/platform';
export const root = process.env.CS16_ROOMS_DIR || './var/rooms';
for (const d of [data, root]) mkdirSync(d, { recursive: true, mode: 0o700 });
export const db = new Database(join(data, 'platform.sqlite'), {
  create: true,
  strict: true,
});
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE NOT NULL,hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user TEXT REFERENCES users(id),expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,ownerId TEXT REFERENCES users(id),name TEXT NOT NULL,port INTEGER UNIQUE NOT NULL,invite TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS platform_owner(id INTEGER PRIMARY KEY CHECK(id=1),user TEXT NOT NULL REFERENCES users(id));
CREATE TABLE IF NOT EXISTS profiles(user TEXT PRIMARY KEY REFERENCES users(id),nickname TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_admins(user TEXT PRIMARY KEY REFERENCES users(id));
CREATE TABLE IF NOT EXISTS game_launches(digest TEXT PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id),session TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS game_sessions(digest TEXT PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id),session TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS engine_tickets(digest TEXT PRIMARY KEY,game TEXT NOT NULL REFERENCES game_sessions(digest) ON DELETE CASCADE,instance TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS game_launches_session ON game_launches(session);
CREATE INDEX IF NOT EXISTS game_sessions_session ON game_sessions(session);
CREATE INDEX IF NOT EXISTS engine_tickets_game ON engine_tickets(game);
CREATE TABLE IF NOT EXISTS cursors(room TEXT PRIMARY KEY,inode TEXT,pos INTEGER);
CREATE TABLE IF NOT EXISTS results(room TEXT,map TEXT,mode TEXT,winner TEXT,at TEXT,type TEXT);
CREATE TABLE IF NOT EXISTS scores(room TEXT,player TEXT,kills INTEGER DEFAULT 0,deaths INTEGER DEFAULT 0,PRIMARY KEY(room,player));`);
export const modes = modCatalog.modes.map(({ id }) => id);
export function modeName(s: unknown) {
  return modes.find((x) => x.toLowerCase() === String(s).toLowerCase());
}
export function readJson(path: string, fallback: any = null) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e: any) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}
export const dir = (id: string) => join(root, id);
export const desired = (id: string) => readJson(join(dir(id), 'desired.json'));
export function saveDesired(id: string, next: any) {
  const path = join(dir(id), 'desired.json');
  const tmp = path + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
  renameSync(tmp, path);
}
// Keep a byte cursor so identical log lines and rotations are handled correctly.
export function logBatch(path: string, lastId: string, maxBytes = 32768) {
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch (e: any) {
    if (e.code === 'ENOENT') return { lines: [], cursor: '' };
    throw e;
  }
  try {
    const { size, ino } = fstatSync(fd);
    const [inode, offset] = lastId.split(':');
    const saved = Number(offset);
    const resume =
      inode === String(ino) &&
      Number.isSafeInteger(saved) &&
      saved >= 0 &&
      saved <= size;
    const start = resume ? saved : Math.max(0, size - maxBytes);
    const bytes = Buffer.alloc(Math.min(maxBytes, size - start));
    readSync(fd, bytes, 0, bytes.length, start);
    const lines: { line: string; id: string }[] = [];
    let pos = start && !resume ? bytes.indexOf(10) + 1 : 0;
    for (let end; (end = bytes.indexOf(10, pos)) >= 0; pos = end + 1) {
      lines.push({
        line: bytes.toString('utf8', pos, end).replace(/\r$/, ''),
        id: ino + ':' + (start + end + 1),
      });
    }
    const next =
      !pos && bytes.length === maxBytes ? start + bytes.length : start + pos;
    return { lines, cursor: ino + ':' + next };
  } finally {
    closeSync(fd);
  }
}
export function ingest(id: string) {
  let fd;
  try {
    fd = openSync(join(dir(id), 'events.ndjson'), 'r');
  } catch (e: any) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  try {
    const { size, ino } = fstatSync(fd);
    const cursor: any = db
      .query('SELECT inode,pos FROM cursors WHERE room=?')
      .get(id);
    let pos =
      cursor?.inode === String(ino) && cursor.pos <= size ? cursor.pos : 0;
    while (pos < size) {
      const buf = Buffer.alloc(Math.min(size - pos, 1024 * 1024));
      const n = readSync(fd, buf, 0, buf.length, pos);
      const end = buf.subarray(0, n).lastIndexOf(10);
      if (end < 0) break;
      db.transaction(() => {
        for (const line of buf.subarray(0, end).toString().split('\n')) {
          let e;
          try {
            e = JSON.parse(line);
          } catch {
            continue;
          }
          if (!e || typeof e !== 'object') continue;
          if (e.type === 'kill') {
            for (const [field, k, d] of [
              ['killer', 1, 0],
              ['victim', 0, 1],
            ] as const) {
              const player = e[field];
              if (typeof player !== 'string' || !player || player.length > 100)
                continue;
              if (k && (player === e.victim || e.enemyKill === false)) continue;
              db.query(
                'INSERT INTO scores(room,player,kills,deaths) VALUES(?,?,?,?) ON CONFLICT(room,player) DO UPDATE SET kills=kills+excluded.kills,deaths=deaths+excluded.deaths',
              ).run(id, player, k, d);
            }
          }
          if (['match_end', 'round_end'].includes(e.type)) {
            db.query('INSERT INTO results VALUES(?,?,?,?,?,?)').run(
              id,
              String(e.map ?? ''),
              String(e.mode ?? ''),
              String(e.winner ?? ''),
              String(e.ts ?? e.at ?? ''),
              e.type,
            );
          }
        }
        pos += end + 1;
        db.query('INSERT OR REPLACE INTO cursors VALUES(?,?,?)').run(
          id,
          String(ino),
          pos,
        );
      })();
    }
  } finally {
    closeSync(fd);
  }
}
