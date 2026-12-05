import type { ServerWebSocket, WebSocketHandler } from 'bun';
import { voicePermission, type VoicePermission } from './game-connections';
import { desired } from './storage';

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
  for (const socket of rooms.get(id)?.sockets.values() ?? [])
    if (!isLive(socket)) socket.close(1008, 'Game connection ended');
}

setInterval(() => {
  for (const id of rooms.keys()) reconcileVoiceRoom(id);
}, 500).unref();

export function closeVoiceRoom(id: string) {
  const room = rooms.get(id);
  if (!room) return;
  rooms.delete(id);
  for (const socket of room.sockets.values()) socket.close(1008, 'Game connection ended');
}

export function updateRoomVoice(id: string, enabled: boolean) {
  const room = rooms.get(id);
  if (!room || room.enabled === enabled) return;
  room.enabled = enabled;
  for (const socket of room.sockets.values()) {
    socket.data.sentAudio = false;
    if (isLive(socket)) sendState(socket, room);
    else socket.close(1008, 'Game connection ended');
  }
}

export function updateVoiceMute(roomId: string, connectionId: string) {
  const room = rooms.get(roomId);
  const socket = room?.sockets.get(connectionId);
  if (!room || !socket || !isLive(socket)) return;
  sendState(socket, room);
  if (room.enabled && socket.data.permission.muted) silence(room, socket);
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
    let room = rooms.get(roomId);
    if (!room) {
      const settings = desired(roomId);
      if (!settings?.running) {
        socket.close(1008, 'Game connection ended');
        return;
      }
      room = { enabled: settings.voiceEnabled === true, sockets: new Map() };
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
