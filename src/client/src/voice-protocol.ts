export const VOICE_SAMPLE_RATE = 16_000;
export const VOICE_FRAME_SAMPLES = 320;
export const VOICE_FRAME_BYTES = VOICE_FRAME_SAMPLES * 2;

const ID_BYTES = 43;
const CONNECTION_ID = /^[A-Za-z0-9_-]{43}$/;
const utf8 = new TextDecoder();

export interface VoiceState {
  type: 'state';
  enabled: boolean;
  muted: boolean;
  connectionId: string;
}

export function readVoiceControl(message: string): VoiceState | { type: 'silence'; connectionId: string } | null {
  try {
    const data = JSON.parse(message);
    if (typeof data?.connectionId !== 'string' || !CONNECTION_ID.test(data.connectionId)) return null;
    if (data.type === 'silence') return { type: 'silence', connectionId: data.connectionId };
    if (data.type === 'state' && typeof data.enabled === 'boolean' && typeof data.muted === 'boolean') {
      return { type: 'state', enabled: data.enabled, muted: data.muted, connectionId: data.connectionId };
    }
  } catch {
    // Unknown or malformed messages have no effect on the current room state.
  }
  return null;
}

export function decodeVoiceFrame(frame: ArrayBuffer): { connectionId: string; samples: Float32Array } | null {
  if (frame.byteLength !== ID_BYTES + VOICE_FRAME_BYTES) return null;
  const connectionId = utf8.decode(new Uint8Array(frame, 0, ID_BYTES));
  if (!CONNECTION_ID.test(connectionId)) return null;

  const view = new DataView(frame, ID_BYTES);
  const samples = new Float32Array(VOICE_FRAME_SAMPLES);
  for (let index = 0; index < samples.length; index++) {
    samples[index] = view.getInt16(index * 2, true) / 32768;
  }
  return { connectionId, samples };
}
