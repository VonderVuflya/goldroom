import { createHash, randomBytes } from 'node:crypto';
import { db } from './storage';

export const sha = (value: string) => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

const view = `
  SELECT users.id, users.name, coalesce(profiles.nickname, users.name) AS nickname,
    EXISTS(SELECT 1 FROM platform_owner WHERE user=users.id) AS owner
  FROM users LEFT JOIN profiles ON profiles.user=users.id`;
type Row = { id: string; name: string; nickname: string; owner: number };
const serialize = (row: Row) => ({
  ...row, owner: Boolean(row.owner),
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

export function validGameSession(gameSecret: string, room: string, accountId: string) {
  return tokenPattern.test(gameSecret) && Boolean(db.query(
    `SELECT 1 FROM game_sessions JOIN sessions ON sessions.token=game_sessions.session
      WHERE game_sessions.digest=? AND room=? AND sessions.user=? AND sessions.expires>?`,
  ).get(sha(gameSecret), room, accountId, Date.now()));
}
