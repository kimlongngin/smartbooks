/* global AudioWorkletProcessor, registerProcessor, sampleRate */
/**
 * Converts whatever the browser captures (microphone, a shared meeting tab,
 * or both summed together) into 16 kHz mono signed 16-bit PCM and posts it
 * to the page in 250 ms chunks together with the chunk's level in dBFS.
 * Audio stays in memory: the page streams it to the Nexora API only.
 */
class PcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.chunk = new Int16Array(4000);
    this.filled = 0;
    this.position = 0; // fractional read position for resampling
    this.acc = 0;
    this.accCount = 0;
    this.energy = 0;
  }

  push(sample) {
    const clipped = Math.max(-1, Math.min(1, sample));
    this.energy += clipped * clipped;
    this.chunk[this.filled++] = Math.round(clipped * 32767);
    if (this.filled === this.chunk.length) {
      const db = 10 * Math.log10(this.energy / this.chunk.length + 1e-10);
      this.port.postMessage({ pcm: this.chunk.buffer, db }, [this.chunk.buffer]);
      this.chunk = new Int16Array(4000);
      this.filled = 0;
      this.energy = 0;
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const frames = input[0].length;
    for (let i = 0; i < frames; i++) {
      let mono = 0;
      for (let c = 0; c < input.length; c++) mono += input[c][i];
      mono /= input.length;
      if (this.ratio === 1) {
        this.push(mono);
        continue;
      }
      // Average the input samples that fall into each 16 kHz output sample
      // (a simple low-pass that avoids aliasing when downsampling).
      this.acc += mono;
      this.accCount++;
      this.position += 1;
      if (this.position >= this.ratio) {
        this.position -= this.ratio;
        this.push(this.acc / this.accCount);
        this.acc = 0;
        this.accCount = 0;
      }
    }
    return true;
  }
}

registerProcessor("pcm-recorder", PcmRecorder);
