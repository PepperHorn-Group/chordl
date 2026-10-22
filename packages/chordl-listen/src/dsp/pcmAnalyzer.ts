/**
 * A PCM front-end that produces the same numbers as a Web Audio AnalyserNode
 * (Blackman window, 1/N scaling, time smoothing, dB), so expected-chord mode
 * and the listener's analysis can run on raw samples in Node, a worker, or an
 * AudioWorklet.
 *
 * https://webaudio.github.io/web-audio-api/#fft-windowing-and-smoothing-over-time
 */
import { fft } from "./fft.js";

export interface PcmFrame {
  /** Frame time, ms from the first sample pushed. */
  t: number;
  /** AnalyserNode-style dB spectrum, fftSize / 2 bins. Reused between frames: copy to keep. */
  spectrumDb: Float32Array;
  /** The most recent fftSize samples. Reused between frames. */
  timeDomain: Float32Array;
  sampleRate: number;
  fftSize: number;
}

export interface PcmAnalyzerOptions {
  sampleRate: number;
  /** Default 8192. */
  fftSize?: number;
  /** Frame hop, ms. Default 66.7 (a 60 Hz display throttled to >= 60 ms). */
  hopMs?: number;
  /** AnalyserNode smoothingTimeConstant. Default 0.5. */
  smoothing?: number;
}

export class PcmAnalyzer {
  readonly sampleRate: number;
  readonly fftSize: number;
  private readonly hop: number;
  private readonly smoothing: number;
  private readonly ring: Float32Array;
  private written = 0;
  private nextFrameAt: number;
  private readonly window: Float64Array;
  private readonly prev: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly spectrum: Float32Array;
  private readonly time: Float32Array;

  constructor(options: PcmAnalyzerOptions) {
    this.sampleRate = options.sampleRate;
    this.fftSize = options.fftSize ?? 8192;
    this.hop = Math.max(1, Math.round(((options.hopMs ?? 1000 / 15) / 1000) * this.sampleRate));
    this.smoothing = options.smoothing ?? 0.5;
    const n = this.fftSize;
    this.ring = new Float32Array(n);
    this.nextFrameAt = this.hop;
    this.window = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.window[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
    }
    this.prev = new Float64Array(n / 2);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.spectrum = new Float32Array(n / 2);
    this.time = new Float32Array(n);
  }

  /** Push samples; `onFrame` is called for every hop boundary crossed. */
  push(samples: Float32Array, onFrame: (frame: PcmFrame) => void): void {
    const n = this.fftSize;
    for (let i = 0; i < samples.length; i++) {
      this.ring[this.written % n] = samples[i];
      this.written++;
      if (this.written >= this.nextFrameAt) {
        this.nextFrameAt += this.hop;
        this.compute();
        onFrame({
          t: (this.written / this.sampleRate) * 1000,
          spectrumDb: this.spectrum,
          timeDomain: this.time,
          sampleRate: this.sampleRate,
          fftSize: n,
        });
      }
    }
  }

  private compute(): void {
    const n = this.fftSize;
    for (let i = 0; i < n; i++) {
      const idx = this.written - n + i;
      const x = idx >= 0 ? this.ring[idx % n] : 0;
      this.time[i] = x;
      this.re[i] = x * this.window[i];
      this.im[i] = 0;
    }
    fft(this.re, this.im);
    const tau = this.smoothing;
    for (let k = 0; k < n / 2; k++) {
      const mag = Math.hypot(this.re[k], this.im[k]) / n;
      let s = tau * this.prev[k] + (1 - tau) * mag;
      if (!Number.isFinite(s)) s = 0;
      this.prev[k] = s;
      this.spectrum[k] = s > 0 ? 20 * Math.log10(s) : -Infinity;
    }
  }

  reset(): void {
    this.written = 0;
    this.nextFrameAt = this.hop;
    this.prev.fill(0);
    this.ring.fill(0);
  }
}
