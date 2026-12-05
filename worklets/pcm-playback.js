const SOURCE_SAMPLE_RATE = 24000;
const RING_CAPACITY = 24000 * 30; // 30 seconds ring buffer at 24kHz
const PREBUFFER_SAMPLES = 720; // 30ms jitter cushion at 24kHz

class PcmPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._ring = new Float32Array(RING_CAPACITY);
    this._writeIdx = 0;
    this._readPos = 0; // fractional index into 24kHz ring
    this._available = 0;
    this._primed = false;
    this._step = SOURCE_SAMPLE_RATE / sampleRate;
    this._quanta = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'clear') {
        this._readPos = 0;
        this._writeIdx = 0;
        this._available = 0;
        this._primed = false;
        return;
      }

      if (msg.type === 'pcm' && msg.buffer) {
        const int16 = new Int16Array(msg.buffer);
        const len = int16.length;
        for (let i = 0; i < len; i += 1) {
          this._ring[this._writeIdx] = int16[i] / 32768;
          this._writeIdx = (this._writeIdx + 1) % RING_CAPACITY;
        }
        this._available = Math.min(RING_CAPACITY, this._available + len);
        if (!this._primed && this._available >= PREBUFFER_SAMPLES) {
          this._primed = true;
          this.port.postMessage({ playing: true });
        }
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outChannel = output[0];

    if (!this._primed || this._available < 2) {
      outChannel.fill(0);
      if (this._primed && this._available < 2) {
        this._primed = false;
        this.port.postMessage({ playing: false });
      }
      return true;
    }

    let sumSq = 0;
    const outLen = outChannel.length;

    for (let i = 0; i < outLen; i += 1) {
      if (this._available < 2) {
        outChannel[i] = 0;
        continue;
      }

      const idx0 = Math.floor(this._readPos) % RING_CAPACITY;
      const idx1 = (idx0 + 1) % RING_CAPACITY;
      const frac = this._readPos - Math.floor(this._readPos);

      const s0 = this._ring[idx0];
      const s1 = this._ring[idx1];
      const sample = s0 + (s1 - s0) * frac;

      outChannel[i] = sample;
      sumSq += sample * sample;

      const prevFloor = Math.floor(this._readPos);
      this._readPos += this._step;
      const nextFloor = Math.floor(this._readPos);
      const consumed = nextFloor - prevFloor;
      if (consumed > 0) {
        this._available = Math.max(0, this._available - consumed);
      }
      if (this._readPos >= RING_CAPACITY) {
        this._readPos -= RING_CAPACITY;
      }
    }

    this._quanta = (this._quanta + 1) % 16;
    if (this._quanta === 0) {
      const rms = Math.sqrt(sumSq / outLen);
      this.port.postMessage({ level: rms });
    }

    if (this._available < 2) {
      this._primed = false;
      this.port.postMessage({ playing: false });
    }

    return true;
  }
}

registerProcessor('pcm-playback-processor', PcmPlaybackProcessor);
