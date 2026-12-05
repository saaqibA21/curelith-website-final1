const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 480; // 30ms at 16kHz

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Int16Array(CHUNK_SAMPLES);
    this._offset = 0;
    this._frac = 0;
    this._prevSample = 0;
    this._muted = false;
    this._noisyMode = false;

    // 2nd-order Butterworth High-Pass Filter at 110 Hz (cuts fan/AC/traffic rumble & TV bass)
    const f0 = 110;
    const w0 = (2 * Math.PI * f0) / sampleRate;
    const cosw = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const a0 = 1 + alpha;
    this._b0 = (1 + cosw) / 2 / a0;
    this._b1 = -(1 + cosw) / a0;
    this._b2 = (1 + cosw) / 2 / a0;
    this._a1 = (-2 * cosw) / a0;
    this._a2 = (1 - alpha) / a0;
    this._x1 = 0;
    this._x2 = 0;
    this._y1 = 0;
    this._y2 = 0;

    // Adaptive ambient noise floor + smooth voice gate
    this._noiseFloor = 0.006;
    this._gateGain = 1;
    this._hangoverBlocks = 0;
    this._lastGateOpen = true;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (typeof msg.muted === 'boolean') {
        this._muted = msg.muted;
        if (this._muted) {
          this._offset = 0;
          this.port.postMessage({ level: 0, gateOpen: false });
        }
      }
      if (typeof msg.noisyMode === 'boolean') {
        this._noisyMode = msg.noisyMode;
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    if (this._muted) {
      return true;
    }

    // 1. Apply 110 Hz high-pass filter & compute filtered RMS
    const filtered = new Float32Array(channel.length);
    let sumSq = 0;
    for (let i = 0; i < channel.length; i += 1) {
      const x = channel[i];
      const y =
        this._b0 * x +
        this._b1 * this._x1 +
        this._b2 * this._x2 -
        this._a1 * this._y1 -
        this._a2 * this._y2;
      this._x2 = this._x1;
      this._x1 = x;
      this._y2 = this._y1;
      this._y1 = y;
      filtered[i] = y;
      sumSq += y * y;
    }

    const rms = Math.sqrt(sumSq / channel.length);

    // 2. Adaptive noise floor & speech gate (aggressive in Crowd/TV Shield mode)
    let gateOpen = true;
    if (this._noisyMode) {
      // Track room noise floor: drops fast when quiet, rises very slowly during steady hum/TV
      if (rms < this._noiseFloor) {
        this._noiseFloor = this._noiseFloor * 0.92 + rms * 0.08;
      } else if (rms < this._noiseFloor * 2.2) {
        this._noiseFloor = this._noiseFloor * 0.995 + rms * 0.005;
      }
      this._noiseFloor = Math.max(0.003, Math.min(0.08, this._noiseFloor));

      const threshold = Math.max(0.018, this._noiseFloor * 2.9);
      const maxHangoverBlocks = Math.ceil((0.38 * sampleRate) / channel.length); // ~380ms hangover

      if (rms >= threshold) {
        this._hangoverBlocks = maxHangoverBlocks;
        gateOpen = true;
      } else if (this._hangoverBlocks > 0) {
        this._hangoverBlocks -= 1;
        gateOpen = true;
      } else {
        gateOpen = false;
      }

      const targetGain = gateOpen ? 1.0 : 0.03;
      const coeff = gateOpen ? 0.45 : 0.18;
      this._gateGain += (targetGain - this._gateGain) * coeff;
    } else {
      this._gateGain = 1.0;
      gateOpen = true;
    }

    // 3. Resample filtered & gated audio from AudioContext sampleRate -> 16000 Hz
    const ratio = sampleRate / TARGET_SAMPLE_RATE;
    let pos = this._frac;

    while (pos < filtered.length) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = idx === 0 && this._frac > 0 ? this._prevSample : filtered[idx];
      const s1 = idx + 1 < filtered.length ? filtered[idx + 1] : filtered[idx];
      const sample = (s0 + (s1 - s0) * frac) * this._gateGain;

      const clamped = Math.max(-1, Math.min(1, sample));
      this._buffer[this._offset++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;

      if (this._offset >= CHUNK_SAMPLES) {
        const out = this._buffer.slice(0);
        this.port.postMessage(
          { pcm: out.buffer, level: gateOpen ? rms : rms * 0.1, gateOpen },
          [out.buffer]
        );
        this._offset = 0;
      }

      pos += ratio;
    }

    this._prevSample = filtered[filtered.length - 1];
    this._frac = pos - filtered.length;
    this._lastGateOpen = gateOpen;

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
