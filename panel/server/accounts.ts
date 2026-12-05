import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { db } from './storage';

export const sha = (value: string) => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const digestPattern = /^[a-f0-9]{64}$/;

const view = `
  SELECT users.id, users.name, coalesce(profiles.nickname, users.name) AS nickname,
    EXISTS(SELECT 1 FROM platform_owner WHERE user=users.id) AS owner,
    EXISTS(SELECT 1 FROM game_admins WHERE user=users.id) AS gameAdmin
  FROM users LEFT JOIN profiles ON profiles.user=users.id`;
type Row = { id: string; name: string; nickname: string; owner: number; gameAdmin: number };
const serialize = (row: Row) => ({
  ...row, owner: Boolean(row.owner), gameAdmin: Boolean(row.owner || row.gameAdmin),
});

export const account = (id: string) => {
  const row = db.query<Row, [string]>(view + ' WHERE users.id=?').get(id);
  return row ? serialize(row) : null;
};
export const accounts = () => db.query<Row, []>(view + ' ORDER BY users.name').all().map(serialize);
export const accountSession = (digest: string) =>
  db.query<{ user: string; expires: number }, [string, number]>(
    'SELECT user,expires FROM sessions WHERE token=? AND expires>?',
  ).get(digest, Date.now());

export function newLaunch(room: string, session: string, expires: number) {
  const code = token();
  db.query('INSERT INTO game_launches VALUES(?,?,?,?)')
    .run(sha(code), room, session, Math.min(expires, Date.now() + 2 * 60_000));
  return code;
}

export const activate = db.transaction((code: string, room: string) => {
  const now = Date.now();
  const launch = db.query<{ session: string; user: string; expires: number }, [string, string, number, number]>(
    `SELECT sessions.user, sessions.expires, game_launches.session
       FROM game_launches JOIN sessions ON sessions.token=game_launches.session
      WHERE game_launches.digest=? AND room=? AND game_launches.expires>? AND sessions.expires>?`,
  ).get(sha(code), room, now, now);
  if (!launch) return null;
  const secret = token();
  db.query('DELETE FROM game_launches WHERE digest=?').run(sha(code));
  db.query('INSERT INTO game_sessions VALUES(?,?,?)').run(sha(secret), room, launch.session);
  return { secret, expires: launch.expires, user: account(launch.user)! };
});

export function engineTicket(gameSecret: string, room: string, instance: string, accountId: string) {
  if (!tokenPattern.test(gameSecret)) return null;
  const game = sha(gameSecret);
  if (!db.query(
    `SELECT 1 FROM game_sessions JOIN sessions ON sessions.token=game_sessions.session
      WHERE game_sessions.digest=? AND room=? AND sessions.user=? AND sessions.expires>?`,
  ).get(game, room, accountId, Date.now())) return null;
  const secret = token();
  db.query('INSERT INTO engine_tickets(digest,game,instance,expires) VALUES(?,?,?,?)')
    .run(sha(secret), game, instance, Date.now() + 60_000);
  return secret;
}

const resolveBinding = `
  SELECT sessions.user FROM engine_tickets
  JOIN game_sessions ON game_sessions.digest=engine_tickets.game
  JOIN sessions ON sessions.token=game_sessions.session
  WHERE engine_tickets.digest=? AND room=? AND instance=? AND sessions.expires>?`;
const claim = db.transaction((digest: string, room: string, instance: string) => {
  const now = Date.now();
  const row = db.query<{ user: string }, [string, string, string, number, number]>(
    resolveBinding + ' AND used=0 AND engine_tickets.expires>?',
  ).get(digest, room, instance, now, now);
  if (!row) return null;
  db.query('UPDATE engine_tickets SET used=1 WHERE digest=?').run(digest);
  return account(row.user)?.gameAdmin ?? false;
});

const binding = (digest: string, room: string, instance: string) => {
  const row = db.query<{ user: string }, [string, string, string, number]>(
    resolveBinding + ' AND used=1',
  ).get(digest, room, instance, Date.now());
  return row ? account(row.user)?.gameAdmin ?? false : null;
};

// The room supervisor uses this listener over the protected shared room directory.
// The HTTP gateway has no route to this socket.
export async function listenForGameAuth(unix: string) {
  const stale = lstatSync(unix, { throwIfNoEntry: false });
  if (stale) {
    if (!stale.isSocket()) throw Error('Game authorization endpoint is not a Unix socket');
    await new Promise<void>((ready, reject) => {
      const peer = createConnection(unix);
      peer.once('connect', () => {
        peer.destroy();
        reject(Error('Game authorization socket is already serving requests'));
      });
      peer.once('error', error => {
        if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') ready();
        else reject(error);
      });
    });
    const current = lstatSync(unix, { throwIfNoEntry: false });
    if (current?.isSocket() && current.ino === stale.ino && current.dev === stale.dev)
      unlinkSync(unix);
  }
  const previous = process.umask(0o077);
  try {
    Bun.serve({
      unix,
      maxRequestBodySize: 4096,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (req.method !== 'POST' || !['/claim', '/roles'].includes(path))
          return new Response(null, { status: 404 });
        const body = await req.json().catch(() => null);
        const { room, instance, digests } = body ?? {};
        if (typeof room !== 'string' || typeof instance !== 'string' ||
            !Array.isArray(digests) || digests.length < 1 || digests.length > 32 ||
            !digests.every(digest => typeof digest === 'string' && digestPattern.test(digest)) ||
            (path === '/claim' && digests.length !== 1))
          return new Response(null, { status: 400 });
        const lookup = path === '/claim' ? claim.immediate : binding;
        return Response.json({ roles: digests.map(digest => lookup(digest, room, instance)) });
      },
    });
  } finally {
    process.umask(previous);
  }
}
