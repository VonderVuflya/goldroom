import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { GameVoice } from '../src/voice.ts';

const local = 'A'.repeat(43);
const remote = 'B'.repeat(43);

function fromBrowser(t: TestContext, getUserMedia: () => Promise<MediaStream>) {
  const gains: Gain[] = [];
  const scheduled: BufferSource[] = [];

  class AudioNode {
    connectedTo?: AudioNode;
    connect(node: AudioNode) { this.connectedTo = node; return node; }
    disconnect() { this.connectedTo = undefined; }
  }
  class Gain extends AudioNode { gain = { value: 1 }; }
  class BufferSource extends AudioNode {
    stopped = false;
    start() { scheduled.push(this); }
    stop() { this.stopped = true; }
  }
  class Context {
    state = 'running';
    currentTime = 0;
    destination = new AudioNode();
    audioWorklet = { addModule: async () => {} };
    createGain() { const gain = new Gain(); gains.push(gain); return gain; }
    createBuffer() { return { duration: .02, getChannelData: () => new Float32Array(320) }; }
    createBufferSource() { return new BufferSource(); }
    createMediaStreamSource() { return new AudioNode(); }
  }
  class Worklet extends AudioNode { port = { postMessage() {}, close() {} }; }
  class RelaySocket {
    static OPEN = 1;
    readyState = RelaySocket.OPEN;
    onmessage?: (event: { data: unknown }) => void;
    send() {}
    close() {}
    state(muted = false) { this.onmessage?.({ data: JSON.stringify({ type: 'state', enabled: true, muted, connectionId: local }) }); }
    frame() {
      const data = new ArrayBuffer(683);
      new Uint8Array(data).set(new TextEncoder().encode(remote));
      this.onmessage?.({ data });
    }
  }

  const browser = {
    window: { setTimeout, clearTimeout }, document: { hasFocus: () => true, hidden: false },
    navigator: { mediaDevices: { getUserMedia } }, WebSocket: RelaySocket,
    AudioContext: Context, AudioWorkletNode: Worklet,
  };
  for (const [key, value] of Object.entries(browser)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }

  const socket = new RelaySocket();
  const status = { dataset: {}, hidden: true, textContent: '' };
  const voice = new GameVoice(status as unknown as HTMLElement);
  voice.setSession(() => socket as unknown as WebSocket);
  socket.state();
  return { voice, socket, status, gains, scheduled };
}

function fakeStream() {
  const track = { stopped: false, stop() { this.stopped = true; } };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  return { stream, track };
}

test('disabling voice cancels pending capture and stops queued playback despite the room allowing it', async (t) => {
  let grantMicrophone!: (stream: MediaStream) => void;
  const pendingMicrophone = new Promise<MediaStream>((resolve) => { grantMicrophone = resolve; });
  let requests = 0;
  const { voice, socket, status, scheduled } = fromBrowser(t, () => { requests++; return pendingMicrophone; });
  voice.unlockPlayback();
  socket.frame();
  assert.equal(scheduled.length, 1);
  voice.press();
  assert.equal(requests, 1);

  voice.setPreferences({ voiceEnabled: false, voiceVolume: 1, microphoneGain: 1 });
  assert.equal(voice.enabled, false);
  assert.equal(status.hidden, true);
  assert.equal(scheduled[0].stopped, true);
  socket.frame();
  assert.equal(scheduled.length, 1);

  const { stream, track } = fakeStream();
  grantMicrophone(stream);
  await pendingMicrophone;
  assert.equal(track.stopped, true);
  voice.press();
  assert.equal(requests, 1);
});

test('playback volume and microphone gain update live without bypassing server mute', async (t) => {
  const { stream, track } = fakeStream();
  let requests = 0;
  const { voice, socket, gains, scheduled } = fromBrowser(t, async () => { requests++; return stream; });
  voice.setPreferences({ voiceEnabled: true, voiceVolume: .2, microphoneGain: 1.8 });
  voice.unlockPlayback();
  socket.frame();
  assert.equal(scheduled[0].connectedTo, gains[0]);
  assert.equal(gains[0]?.gain.value, .2);

  voice.press();
  await new Promise<void>((complete) => setImmediate(complete));
  assert.equal(gains[1]?.gain.value, 1.8);
  voice.setPreferences({ voiceEnabled: true, voiceVolume: .7, microphoneGain: .4 });
  assert.deepEqual(gains.map((node) => node.gain.value), [.7, .4]);

  socket.state(true);
  assert.equal(track.stopped, true);
  voice.press();
  assert.equal(requests, 1);
  socket.frame();
  assert.equal(scheduled.length, 2);
});
