import { DEFAULT_SETTINGS, type GameSettings } from './game-settings.ts';
import { decodeVoiceFrame, readVoiceControl, VOICE_FRAME_BYTES, VOICE_FRAME_SAMPLES, VOICE_SAMPLE_RATE, type VoiceState } from './voice-protocol.ts';

const MAX_SEND_BUFFER = 3 * VOICE_FRAME_BYTES;
const MAX_PLAYBACK_LEAD = 0.16;
const PLAYBACK_START_DELAY = 0.04;
const STOP_MESSAGE = '{"type":"stop"}';

interface Capture {
  socket: WebSocket;
  sent: boolean;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  gain?: GainNode;
  worklet?: AudioWorkletNode;
}

interface Speaker {
  next: number;
  sources: Set<AudioBufferSourceNode>;
}

function stopTracks(stream?: MediaStream): void {
  stream?.getTracks().forEach((track) => track.stop());
}

export class GameVoice {
  private readonly status: HTMLElement;
  private readonly speakers = new Map<string, Speaker>();
  private preferences: Pick<GameSettings, 'voiceEnabled' | 'voiceVolume' | 'microphoneGain'> = DEFAULT_SETTINGS;
  private socketFactory?: () => WebSocket;
  private socket?: WebSocket;
  private state?: VoiceState;
  private retry?: number;
  private retryDelay = 500;
  private audio?: AudioContext;
  private playbackGain?: GainNode;
  private workletModule?: Promise<void>;
  private capture?: Capture;
  private microphonePending = false;
  private error = '';

  constructor(status: HTMLElement) {
    this.status = status;
  }

  get enabled(): boolean {
    return this.preferences.voiceEnabled && this.state?.enabled === true;
  }

  setPreferences(preferences: Pick<GameSettings, 'voiceEnabled' | 'voiceVolume' | 'microphoneGain'>): void {
    const wasEnabled = this.enabled;
    this.preferences = preferences;
    if (this.playbackGain) this.playbackGain.gain.value = preferences.voiceVolume;
    if (this.capture?.gain) this.capture.gain.gain.value = preferences.microphoneGain;
    if (!preferences.voiceEnabled) {
      this.error = '';
      this.release();
      this.silence();
    } else if (this.enabled && !wasEnabled) {
      this.unlockPlayback();
    }
    this.render();
  }

  setSession(open?: () => WebSocket): void {
    window.clearTimeout(this.retry);
    this.release();
    this.silence();
    const previous = this.socket;
    this.socket = undefined;
    this.state = undefined;
    this.socketFactory = open;
    this.error = '';
    this.retryDelay = 500;
    previous?.close();
    this.render();
    this.connect();
  }

  private connect(): void {
    if (!this.socketFactory) return;
    let socket: WebSocket;
    try {
      socket = this.socketFactory();
    } catch {
      this.reconnect();
      return;
    }
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    const deadline = window.setTimeout(() => socket.close(), 5_000);
    socket.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (this.socket !== socket) return;
      if (typeof data === 'string') {
        const control = readVoiceControl(data);
        if (control?.type === 'silence') {
          this.silence(control.connectionId);
        } else if (control?.type === 'state') {
          window.clearTimeout(deadline);
          this.retryDelay = 500;
          if (control.connectionId !== this.state?.connectionId) this.silence();
          this.state = control;
          if (!control.enabled || control.muted) this.release();
          if (!control.enabled) this.silence();
          this.render();
        }
      } else if (this.enabled && data instanceof ArrayBuffer) {
        const frame = decodeVoiceFrame(data);
        if (frame && frame.connectionId !== this.state?.connectionId) this.play(frame.connectionId, frame.samples);
      }
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      window.clearTimeout(deadline);
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.state = undefined;
      this.release();
      this.silence();
      this.render();
      this.reconnect();
    };
  }

  private reconnect(): void {
    // The match can become visible before its sign-on is observed by the sidecar.
    this.retry = window.setTimeout(() => this.connect(), this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, 5_000);
  }

  unlockPlayback(): void {
    if (!this.preferences.voiceEnabled) return;
    try {
      this.audio ??= new AudioContext();
      if (this.audio.state !== 'running') void this.audio.resume().catch(() => undefined);
    } catch { /* Older or blocked browsers can still join the game. */ }
  }

  press(): void {
    const socket = this.socket;
    if (this.capture || this.microphonePending || !socket || socket.readyState !== WebSocket.OPEN ||
        !this.enabled || this.state?.muted || !document.hasFocus() || document.hidden) return;
    this.error = '';
    const capture = { socket, sent: false };
    this.capture = capture;
    this.render();
    void this.startCapture(capture);
  }

  private async startCapture(capture: Capture): Promise<void> {
    try {
      const devices = navigator.mediaDevices;
      if (!devices?.getUserMedia) throw new Error('Microphone capture is unavailable');
      this.unlockPlayback();
      const audio = this.audio;
      if (!audio?.audioWorklet) throw new Error('Audio worklets are unavailable');
      this.microphonePending = true;
      let stream: MediaStream;
      try {
        stream = await devices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      } finally {
        this.microphonePending = false;
      }
      if (this.capture !== capture) {
        stopTracks(stream);
        return;
      }
      capture.stream = stream;
      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (this.capture !== capture) return;
          this.error = 'Микрофон отключён';
          this.release();
        };
      }
      this.workletModule ??= audio.audioWorklet.addModule(
        new URL('./voice-capture.js?no-inline', import.meta.url).href,
      ).catch((error: unknown) => {
        this.workletModule = undefined;
        throw error;
      });
      await this.workletModule;
      if (this.capture !== capture) return;
      if (audio.state !== 'running') throw new Error('Audio playback is blocked');

      capture.source = audio.createMediaStreamSource(stream);
      capture.gain = audio.createGain();
      capture.gain.gain.value = this.preferences.microphoneGain;
      const worklet = new AudioWorkletNode(audio, 'goldroom-voice-capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: { outputRate: VOICE_SAMPLE_RATE, frameSamples: VOICE_FRAME_SAMPLES },
      });
      capture.worklet = worklet;
      worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        const socket = capture.socket;
        if (this.capture !== capture || socket.readyState !== WebSocket.OPEN || document.hidden || !document.hasFocus() ||
            data.byteLength !== VOICE_FRAME_BYTES || socket.bufferedAmount >= MAX_SEND_BUFFER) return;
        socket.send(data);
        if (capture.sent) return;
        capture.sent = true;
        this.render();
      };
      // The worklet must be pulled by the audio graph. It produces only silence locally.
      capture.source.connect(capture.gain).connect(worklet).connect(audio.destination);
    } catch (error) {
      const denied = error instanceof DOMException && error.name === 'NotAllowedError';
      if (this.capture !== capture && !(denied && this.enabled && !this.capture && this.socket === capture.socket)) return;
      this.error = denied ? 'Разрешите доступ к микрофону в браузере' : 'Микрофон недоступен';
      this.release();
      this.render();
    }
  }

  release(): void {
    const capture = this.capture;
    if (!capture) return;
    this.capture = undefined;
    if (capture.worklet) {
      capture.worklet.port.postMessage('stop');
      capture.worklet.port.close();
    }
    capture.source?.disconnect();
    capture.gain?.disconnect();
    capture.worklet?.disconnect();
    stopTracks(capture.stream);
    if (capture.sent && capture.socket.readyState === WebSocket.OPEN) capture.socket.send(STOP_MESSAGE);
    this.render();
  }

  private play(connectionId: string, samples: Float32Array): void {
    const audio = this.audio;
    if (audio?.state !== 'running' || document.hidden) return;
    if (!this.playbackGain) {
      this.playbackGain = audio.createGain();
      this.playbackGain.gain.value = this.preferences.voiceVolume;
      this.playbackGain.connect(audio.destination);
    }
    const now = audio.currentTime;
    const speaker = this.speakers.get(connectionId) ?? { next: 0, sources: new Set<AudioBufferSourceNode>() };
    if (speaker.next > now + MAX_PLAYBACK_LEAD) return;
    const buffer = audio.createBuffer(1, samples.length, VOICE_SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(this.playbackGain);
    const when = speaker.next > now ? speaker.next : now + PLAYBACK_START_DELAY;
    speaker.next = when + buffer.duration;
    speaker.sources.add(source);
    this.speakers.set(connectionId, speaker);
    source.onended = () => {
      source.disconnect();
      speaker.sources.delete(source);
      if (speaker.sources.size === 0 && this.speakers.get(connectionId) === speaker) this.speakers.delete(connectionId);
    };
    source.start(when);
  }

  private silence(connectionId?: string): void {
    for (const [id, speaker] of this.speakers) {
      if (connectionId !== undefined && id !== connectionId) continue;
      this.speakers.delete(id);
      for (const source of speaker.sources) source.stop();
    }
  }

  private render(): void {
    const state = !this.enabled ? 'off' : this.state?.muted ? 'muted'
      : this.capture?.sent ? 'speaking' : this.capture ? 'opening' : this.error ? 'error' : 'ready';
    if (this.status.dataset.state === state && state !== 'error') return;
    this.status.dataset.state = state;
    this.status.hidden = state === 'off';
    this.status.textContent = {
      off: '',
      ready: 'Удерживайте V, чтобы говорить',
      opening: 'Подключение микрофона…',
      speaking: 'Микрофон включён · отпустите V',
      muted: 'Ваш микрофон отключён модератором',
      error: this.error,
    }[state];
  }
}
