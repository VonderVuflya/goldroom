import type { ServerWebSocket, WebSocketHandler } from 'bun';
import { join } from 'node:path';
import { gameRound, voicePermission, type VoicePermission } from './game-connections';
import { desired, dir, readJson } from './storage';

export const voiceProtocol = 'cs16-voice';
const frameBytes = 640; // 20 ms of signed 16-bit mono PCM at 16 kHz.
const bytesWithSpeaker = frameBytes + 43;
const framesPerMs = 0.05;
const burstFrames = 5;

export type VoiceSocketData = {
  room: string;
  instance: string;
  id: string;
  permission: VoicePermission;
  sentAudio?: boolean;
};
type Socket = ServerWebSocket<VoiceSocketData>;
type VoiceRoom = { enabled: boolean; sockets: Map<string, Socket> };
const rooms = new Map<string, VoiceRoom>();
type VoiceChange = { instance: string; round: number | undefined; muted: boolean };
const pendingMutes = new Map<string, Map<string, VoiceChange>>();
const observedRoom = (id: string) => readJson(join(dir(id), 'state.json'), {});
// The rate limit survives WebSocket reconnections by the same live game connection.
const rates = new WeakMap<VoicePermission, { frames: number; now: number; lastStop: number }>();

function isLive({ data }: Socket) {
  return voicePermission(data.room, data.instance, data.id) === data.permission;
}

function deliver(socket: Socket, message: string | Buffer) {
  if (socket.send(message) < 0) socket.terminate();
}

function sendState(socket: Socket, room: VoiceRoom) {
  deliver(socket, JSON.stringify({
    type: 'state',
    enabled: room.enabled,
    muted: socket.data.permission.muted,
    connectionId: socket.data.permission.alias,
  }));
}

function broadcast(room: VoiceRoom, sender: Socket, message: string | Buffer) {
  for (const socket of room.sockets.values()) {
    if (socket === sender) continue;
    if (isLive(socket)) deliver(socket, message);
    else socket.close(1008, 'Game connection ended');
  }
}

function silence(room: VoiceRoom, sender: Socket) {
  sender.data.sentAudio = false;
  broadcast(room, sender, JSON.stringify({ type: 'silence', connectionId: sender.data.permission.alias }));
}

export function reconcileVoiceRoom(id: string) {
  if (!rooms.has(id) && !pendingMutes.has(id)) return;
  const observed = observedRoom(id);
  for (const socket of rooms.get(id)?.sockets.values() ?? [])
    if (!isLive(socket)) socket.close(1008, 'Game connection ended');
  updateRoomVoice(id, observed.online === true && observed.voiceEnabled === true);
  const pending = pendingMutes.get(id);
  for (const [connectionId, change] of pending ?? []) {
    const permission = voicePermission(id, change.instance, connectionId);
    if (!permission || !observed.online || observed.instanceId !== change.instance) {
      pending!.delete(connectionId);
      continue;
    }
    const round = gameRound(id, change.instance);
    if (observed.waitingForOpponents === true || (round !== undefined && round > (change.round ?? 0))) {
      pending!.delete(connectionId);
      permission.muted = change.muted;
      updateVoiceMute(id, connectionId);
    }
  }
  if (!pending?.size) pendingMutes.delete(id);
}

setInterval(() => {
  for (const id of new Set([...rooms.keys(), ...pendingMutes.keys()])) reconcileVoiceRoom(id);
}, 500).unref();

export function closeVoiceRoom(id: string) {
  pendingMutes.delete(id);
  const room = rooms.get(id);
  if (!room) return;
  rooms.delete(id);
  for (const socket of room.sockets.values()) socket.close(1008, 'Game connection ended');
}

function updateRoomVoice(id: string, enabled: boolean) {
  const room = rooms.get(id);
  if (!room || room.enabled === enabled) return;
  room.enabled = enabled;
  for (const socket of room.sockets.values()) {
    socket.data.sentAudio = false;
    if (isLive(socket)) sendState(socket, room);
    else socket.close(1008, 'Game connection ended');
  }
}

function updateVoiceMute(roomId: string, connectionId: string) {
  const room = rooms.get(roomId);
  const socket = room?.sockets.get(connectionId);
  if (!room || !socket || !isLive(socket)) return;
  sendState(socket, room);
  if (room.enabled && socket.data.permission.muted) silence(room, socket);
}

export function queueVoiceMute(room: string, instance: string, id: string, muted: boolean, permission: VoicePermission) {
  if (permission.muted === muted) {
    pendingMutes.get(room)?.delete(id);
    return false;
  }
  let pending = pendingMutes.get(room);
  if (!pending) pendingMutes.set(room, pending = new Map());
  const previous = pending.get(id);
  if (previous?.instance !== instance || previous.muted !== muted)
    pending.set(id, { instance, round: gameRound(room, instance), muted });
  reconcileVoiceRoom(room);
  return pending.has(id);
}

export function voiceMutePending(room: string, instance: string, id: string) {
  return pendingMutes.get(room)?.get(id)?.instance === instance;
}

export const voiceWebSocket: WebSocketHandler<VoiceSocketData> = {
  maxPayloadLength: frameBytes,
  backpressureLimit: bytesWithSpeaker * 4,
  closeOnBackpressureLimit: true,
  perMessageDeflate: false,
  open(socket) {
    if (!isLive(socket)) {
      socket.close(1008, 'Game connection ended');
      return;
    }
    const { room: roomId, id } = socket.data;
    reconcileVoiceRoom(roomId);
    let room = rooms.get(roomId);
    if (!room) {
      const settings = desired(roomId);
      if (!settings?.running) {
        socket.close(1008, 'Game connection ended');
        return;
      }
      const observed = observedRoom(roomId);
      room = { enabled: observed.online === true && observed.voiceEnabled === true, sockets: new Map() };
      rooms.set(roomId, room);
    }
    const previous = room.sockets.get(id);
    room.sockets.set(id, socket);
    if (previous) {
      if (previous.data.sentAudio) silence(room, previous);
      previous.close(1008, 'Voice connection replaced');
    }
    sendState(socket, room);
  },
  message(socket, message) {
    const { room: roomId, id, permission } = socket.data;
    const room = rooms.get(roomId);
    if (room?.sockets.get(id) !== socket || !isLive(socket)) {
      socket.close(1008, 'Game connection ended');
      return;
    }
    if (!room.enabled || permission.muted) return;
    const now = performance.now();
    let rate = rates.get(permission);
    if (!rate) {
      rate = { frames: burstFrames, now, lastStop: -Infinity };
      rates.set(permission, rate);
    }
    if (typeof message === 'string') {
      if (message === '{"type":"stop"}' && socket.data.sentAudio && now - rate.lastStop >= 125) {
        rate.lastStop = now;
        silence(room, socket);
      }
      return;
    }
    if (message.byteLength !== frameBytes) return;
    rate.frames = Math.min(burstFrames, rate.frames + (now - rate.now) * framesPerMs);
    rate.now = now;
    if (rate.frames < 1) return;
    rate.frames--;
    socket.data.sentAudio = true;
    broadcast(room, socket, Buffer.concat([Buffer.from(permission.alias, 'ascii'), message], bytesWithSpeaker));
  },
  close(socket) {
    const { room: roomId, id, sentAudio } = socket.data;
    const room = rooms.get(roomId);
    if (room?.sockets.get(id) !== socket) return;
    room.sockets.delete(id);
    if (!room.sockets.size) rooms.delete(roomId);
    else if (room.enabled && sentAudio) silence(room, socket);
  },
};
