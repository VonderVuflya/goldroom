import { Net, type Packet, Xash3D, type Xash3DOptions } from 'xash3d-fwgs';
import { bindLiveHeap } from './wasm-heap';

export class Xash3DWebRTC extends Xash3D {
  private readonly memory: WebAssembly.Memory;
  private channel?: RTCDataChannel;
  private ws?: WebSocket;
  private peer?: RTCPeerConnection;
  private candidates: RTCIceCandidateInit[] = [];
  private wasRemote = false;
  onDisconnect?: () => void;

  get connected(): boolean {
    return this.channel?.readyState === 'open' && this.ws?.readyState === WebSocket.OPEN;
  }

  constructor(opts: Xash3DOptions = {}) {
    // Keep the memory limits of the bundled Emscripten runtime, in 64 KiB pages.
    const wasmMemory = new WebAssembly.Memory({ initial: 2048, maximum: 32768 });
    const module = { ...opts.module, wasmMemory };
    super({ ...opts, module });
    this.memory = wasmMemory;
    this.net = new Net(this);
  }

  async init(): Promise<void> {
    await super.init();
    // The wrapper exports snapshots of the heap views. Net needs the current
    // views after memory growth detaches the buffers it started with.
    bindLiveHeap(this.em!, this.memory);
  }

  private initConnection(onReady: () => void, onDisconnect: () => void) {
    this.peer = new RTCPeerConnection();
    const peer = this.peer;
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') onDisconnect();
    };
    this.peer.onicecandidate = (e) => {
      if (!e.candidate) {
        return;
      }
      this.wsSend('candidate', e.candidate.toJSON());
    };
    this.peer.ontrack = (e) => {
      const el = document.createElement(e.track.kind) as HTMLAudioElement;
      el.srcObject = e.streams[0];
      el.autoplay = true;
      el.controls = true;
      document.body.appendChild(el);

      e.track.onmute = () => {
        el.play();
      };

      e.streams[0].onremovetrack = () => {
        if (el.parentNode) {
          el.parentNode.removeChild(el);
        }
      };
    };
    let channelsCount = 0;
    this.peer.ondatachannel = (e) => {
      e.channel.onclose = onDisconnect;
      if (e.channel.label === 'write') {
        e.channel.onmessage = (ee) => {
          const packet: Packet = {
            ip: [127, 0, 0, 1],
            port: 8080,
            data: ee.data,
          };
          if (ee.data.arrayBuffer) {
            ee.data.arrayBuffer().then((data: Int8Array) => {
              packet.data = data;
              this.net!.incoming.enqueue(packet);
            });
          } else {
            this.net!.incoming.enqueue(packet);
          }
        };
      }
      e.channel.onopen = () => {
        channelsCount += 1;
        if (e.channel.label === 'read') {
          this.channel = e.channel;
        }
        if (channelsCount === 2) {
          onReady();
        }
      };
    };
  }

  private wsSend(event: string, data: unknown) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        event,
        data,
      })
    );
  }

  async connect(url: URL): Promise<void> {
    if (this.connected) return;
    this.peer?.close();
    this.ws?.close();
    this.channel = undefined;
    this.candidates = [];
    this.wasRemote = false;
    const ws = new WebSocket(url);
    this.ws = ws;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ready = false;
      const fail = (error: Error) => {
        if (this.ws !== ws) return;
        if (ready) {
          ready = false;
          this.onDisconnect?.();
        }
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.peer?.close();
        this.channel = undefined;
        ws.close();
        reject(error);
      };
      const timeout = setTimeout(() => fail(new Error('Game room connection timed out.')), 20_000);
      ws.onerror = ws.onclose = () => fail(new Error('Could not connect to the game room.'));
      ws.onopen = () => {
        try {
          this.initConnection(() => {
            if (settled) return;
            settled = true;
            ready = true;
            clearTimeout(timeout);
            resolve();
          }, () => fail(new Error('Game room connection closed.')));
        } catch {
          fail(new Error('Could not initialize the game room connection.'));
        }
      };
      const handler = async (e: MessageEvent) => {
        const parsed = JSON.parse(e.data);
        switch (parsed.event) {
          case 'offer':
            await this.peer!.setRemoteDescription(parsed.data);
            const answer = await this.peer!.createAnswer();
            await this.peer!.setLocalDescription(answer);
            this.wsSend('answer', answer);
            if (!this.wasRemote) {
              this.wasRemote = true;
              await Promise.all(this.candidates.map((c) => this.peer!.addIceCandidate(c)));
              this.candidates = [];
            }
            break;
          case 'candidate':
            if (this.wasRemote) {
              await this.peer!.addIceCandidate(parsed.data);
            } else {
              this.candidates.push(parsed.data);
            }
            break;
        }
      };
      ws.onmessage = (event) => {
        void handler(event).catch(() => fail(new Error('Could not establish the game room connection.')));
      };
    });
  }

  sendto(packet: Packet) {
    if (this.channel?.readyState !== 'open') return;
    const { buffer, byteOffset, byteLength } = packet.data;
    this.channel.send(buffer instanceof ArrayBuffer
      ? new Int8Array(buffer, byteOffset, byteLength)
      : packet.data.slice());
  }
}
