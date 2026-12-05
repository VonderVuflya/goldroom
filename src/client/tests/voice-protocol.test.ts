import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { decodeVoiceFrame, readVoiceControl } from '../src/voice-protocol.ts';

const speaker = 'aB2_-'.repeat(8) + '123';

test('decodes the room relay speaker and signed little-endian samples', () => {
  const buffer = new ArrayBuffer(683);
  new Uint8Array(buffer).set(new TextEncoder().encode(speaker));
  new Uint8Array(buffer).set([0x00, 0x80, 0x00, 0x40, 0xff, 0x7f], 43);
  const frame = decodeVoiceFrame(buffer);
  assert.equal(frame?.connectionId, speaker);
  assert.equal(frame?.samples.length, 320);
  assert.deepEqual(frame?.samples.slice(0, 3), new Float32Array([-1, 0.5, 32767 / 32768]));
  assert.equal(decodeVoiceFrame(buffer.slice(0, 682)), null);
  new Uint8Array(buffer)[42] = 0xff;
  assert.equal(decodeVoiceFrame(buffer), null);
});

test('accepts authenticated room state and per-speaker silence controls', () => {
  const state = { type: 'state', enabled: true, muted: false, connectionId: speaker };
  const silence = { type: 'silence', connectionId: speaker };
  assert.deepEqual(readVoiceControl(JSON.stringify(state)), state);
  assert.deepEqual(readVoiceControl(JSON.stringify(silence)), silence);
  assert.equal(readVoiceControl(JSON.stringify({ ...state, enabled: 'true' })), null);
  assert.equal(readVoiceControl(JSON.stringify({ ...silence, connectionId: 'player-name' })), null);
  assert.equal(readVoiceControl('not JSON'), null);
});

test('capture emits a full PCM frame from a 44.1 kHz microphone across render blocks', () => {
  type Processor = new (options: { processorOptions: { outputRate: number; frameSamples: number } }) => {
    process(inputs: Float32Array[][]): boolean;
    port: { onmessage(event: { data: string }): void };
  };
  const processors = new Map<string, Processor>();
  const frames: ArrayBuffer[] = [];
  const code = readFileSync(new URL('../src/voice-capture.js', import.meta.url), 'utf8');
  runInNewContext(code, {
    AudioWorkletProcessor: class {
      port = { postMessage: (frame: ArrayBuffer) => frames.push(structuredClone(frame, { transfer: [frame] })) };
    },
    registerProcessor: (name: string, processor: Processor) => processors.set(name, processor),
    sampleRate: 44_100,
  });
  const Capture = processors.get('goldroom-voice-capture');
  assert.ok(Capture);
  const capture = new Capture({ processorOptions: { outputRate: 16_000, frameSamples: 320 } });
  assert.equal(capture.process([]), true);
  const samples = new Float32Array(882).fill(0.25, 0, 441).fill(-0.25, 441);
  for (let index = 0; index < samples.length; index += 128) {
    capture.process([[samples.subarray(index, index + 128)]]);
  }
  assert.equal(frames.length, 1);
  const frame = new DataView(frames[0]);
  assert.equal(frame.byteLength, 640);
  for (let index = 0; index < 320; index++) {
    assert.equal(frame.getInt16(index * 2, true), index < 160 ? 8192 : -8192);
  }
  capture.port.onmessage({ data: 'stop' });
  assert.equal(capture.process([[samples]]), false);
  assert.equal(frames.length, 1);
});
