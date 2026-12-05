import { randomBytes } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { sha, token, tokenPattern } from './accounts';

const digestPattern = /^[a-f0-9]{64}$/;
export const roleRevisionPattern = /^[a-f0-9]{32}$/;
export const isGameRound = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2147483647;
// Revisions from a previous panel process cannot renew an in-engine lease.
const authority = randomBytes(8).toString('hex');
const newRevision = () => authority + randomBytes(8).toString('hex');
const liveFor = 2_000; // Shorter than the in-engine lease.

type Permission = { revision: string; gameAdmin: boolean };
type Report = { id: string; ticketDigest?: string; roleDigest?: string; applied?: Permission };
export type VoicePermission = { alias: string; muted: boolean };
type Connection = {
  id: string;
  roleDigest: string | null;
  wanted: Permission;
  applied?: Permission;
  voice: VoicePermission;
};
type Room = { instance: string; round: number; seenAt: number; connections: Map<string, Connection> };
type Ticket = { instance: string; expires: number; roleDigest: string };
const live = new Map<string, Room>();
const tickets = new Map<string, Map<string, Ticket>>();

function pruneTickets(pending: Map<string, Ticket>, now: number) {
  for (const [digest, ticket] of pending) if (ticket.expires <= now) pending.delete(digest);
}

setInterval(() => {
  const now = Date.now();
  for (const [room, pending] of tickets) {
    pruneTickets(pending, now);
    if (!pending.size) tickets.delete(room);
  }
  for (const [room, state] of live) if (now - state.seenAt > 60_000) live.delete(room);
}, 60_000).unref();

export function newConnectionTicket(room: string, instance: string) {
  let pending = tickets.get(room);
  if (!pending) tickets.set(room, pending = new Map());
  const now = Date.now();
  pruneTickets(pending, now);
  if (pending.size >= 256) return null;
  const ticket = token(), roleToken = token();
  pending.set(sha(ticket), { instance, expires: now + 60_000, roleDigest: sha(roleToken) });
  return { ticket, roleToken };
}

function claim(room: string, instance: string, digest: string) {
  const pending = tickets.get(room);
  const ticket = pending?.get(digest);
  if (!ticket || ticket.instance !== instance || ticket.expires <= Date.now()) return null;
  pending!.delete(digest);
  return ticket.roleDigest;
}

function sync(room: string, instance: string, round: number, reports: Report[]) {
  const prior = live.get(room);
  const previous = prior?.instance === instance ? prior : undefined;
  const connections = new Map<string, Connection>();
  for (const { id, ticketDigest, roleDigest, applied } of reports) {
    const existing = previous?.connections.get(id);
    connections.set(id, {
      id,
      roleDigest: existing?.roleDigest ?? roleDigest ?? (ticketDigest ? claim(room, instance, ticketDigest) : null),
      wanted: existing?.wanted ?? { revision: newRevision(), gameAdmin: false },
      applied,
      voice: existing?.voice ?? { alias: token(), muted: false },
    });
  }
  live.set(room, { instance, round: Math.max(previous?.round ?? 0, round), seenAt: Date.now(), connections });
  return Array.from(connections.values(), connection => {
    const { id, roleDigest, wanted, applied } = connection;
    return { id, roleDigest, ...wanted, leaseRevision: activeGameAdmin(connection) ? applied?.revision : undefined };
  });
}

function current(room: string, instance: string) {
  const state = live.get(room);
  return state?.instance === instance && Date.now() - state.seenAt < liveFor ? state : undefined;
}

const activeGameAdmin = (connection?: Connection) =>
  connection?.applied?.gameAdmin === true && connection.applied.revision.startsWith(authority);

function connectionForToken(state: Room | undefined, digest: string) {
  for (const connection of state?.connections.values() ?? []) {
    if (connection.roleDigest === digest) return connection;
  }
  return undefined;
}

export function clientGameAdmin(room: string, instance: string, secret: string) {
  return activeGameAdmin(connectionForToken(current(room, instance), sha(secret)));
}

export function gameRound(room: string, instance: string) {
  return current(room, instance)?.round;
}

export async function gameAdminAtRound(room: string, instance: string, secret: string, round: number) {
  const digest = sha(secret);
  const deadline = Date.now() + 1_500;
  while (true) {
    const state = current(room, instance);
    if (!state) return undefined;
    const connection = connectionForToken(state, digest);
    if (!connection) return false;
    if (state.round >= round) return activeGameAdmin(connection);
    if (Date.now() >= deadline) return undefined;
    await Bun.sleep(25);
  }
}

export function gameRoleStatus(room: string, instance: string, id: string) {
  const connection = current(room, instance)?.connections.get(id);
  if (!connection) return null;
  const gameAdmin = activeGameAdmin(connection);
  return {
    gameAdmin,
    roleRevision: connection.wanted.revision,
    rolePending: gameAdmin !== connection.wanted.gameAdmin,
    voiceMuted: connection.roleDigest ? connection.voice.muted : undefined,
  };
}

export function voiceIdentity(room: string, secret: string) {
  const instance = live.get(room)?.instance;
  if (!instance) return null;
  const digest = sha(secret);
  for (const connection of current(room, instance)?.connections.values() ?? []) {
    if (connection.roleDigest === digest)
      return { id: connection.id, instance, permission: connection.voice };
  }
  return null;
}

export function voicePermission(room: string, instance: string, id: string) {
  const connection = current(room, instance)?.connections.get(id);
  return connection?.roleDigest ? connection.voice : null;
}

export function changeGameRole(room: string, instance: string, id: string, roleRevision: string, gameAdmin: boolean) {
  const connection = current(room, instance)?.connections.get(id);
  if (!connection || connection.wanted.revision !== roleRevision) return false;
  connection.wanted = { revision: newRevision(), gameAdmin };
  return true;
}

function validReport(value: unknown): value is Report {
  if (!value || typeof value !== 'object') return false;
  const report = value as Report;
  return typeof report.id === 'string' && tokenPattern.test(report.id) &&
    (report.ticketDigest === undefined || typeof report.ticketDigest === 'string' && digestPattern.test(report.ticketDigest)) &&
    (report.roleDigest === undefined || typeof report.roleDigest === 'string' && digestPattern.test(report.roleDigest)) &&
    (report.applied === undefined || report.applied !== null && typeof report.applied.revision === 'string' &&
      roleRevisionPattern.test(report.applied.revision) && typeof report.applied.gameAdmin === 'boolean');
}

// Only the room supervisor can reach this socket in the shared private directory.
export async function listenForGameAuth(unix: string, onSync: (room: string) => void) {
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
    if (current?.isSocket() && current.ino === stale.ino && current.dev === stale.dev) unlinkSync(unix);
  }
  const previous = process.umask(0o077);
  try {
    Bun.serve({
      unix,
      maxRequestBodySize: 16_384,
      async fetch(req) {
        if (req.method !== 'POST' || new URL(req.url).pathname !== '/sync')
          return new Response(null, { status: 404 });
        const { room, instance, round = 0, connections } = await req.json().catch(() => null) ?? {};
        if (typeof room !== 'string' || typeof instance !== 'string' ||
            (round !== 0 && !isGameRound(round)) ||
            !Array.isArray(connections) || connections.length > 32 || !connections.every(validReport) ||
            new Set(connections.map(connection => connection.id)).size !== connections.length)
          return new Response(null, { status: 400 });
        const next = sync(room, instance, round, connections);
        onSync(room);
        return Response.json({ connections: next });
      },
    });
  } finally {
    process.umask(previous);
  }
}
