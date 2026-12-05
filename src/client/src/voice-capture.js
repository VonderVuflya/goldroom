class VoiceCapture extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.outputRate = processorOptions.outputRate;
    this.frameSamples = processorOptions.frameSamples;
    this.frame = new DataView(new ArrayBuffer(this.frameSamples * 2));
    this.filled = 0;
    this.weight = 0;
    this.sum = 0;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.stopped = true;
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const samples = inputs[0]?.[0];
    if (!samples) return true;

    // Average each resampling window, carrying fractional samples across blocks.
    for (const sample of samples) {
      let remaining = this.outputRate;
      while (remaining > 0) {
        const weight = Math.min(remaining, sampleRate - this.weight);
        this.weight += weight;
        this.sum += sample * weight;
        remaining -= weight;
        if (this.weight === sampleRate) {
          const pcm = Math.max(-32768, Math.min(32767, Math.round(32768 * this.sum / sampleRate)));
          this.frame.setInt16(this.filled * 2, pcm, true);
          this.weight = 0;
          this.sum = 0;
          this.filled++;
          if (this.filled === this.frameSamples) {
            this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
            this.frame = new DataView(new ArrayBuffer(this.frameSamples * 2));
            this.filled = 0;
          }
        }
      }
    }
    return true;
  }
}

registerProcessor('goldroom-voice-capture', VoiceCapture);
