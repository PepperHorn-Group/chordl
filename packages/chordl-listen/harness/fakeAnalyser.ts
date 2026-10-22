/**
 * A stand-in for the Web Audio AnalyserNode that follows the spec's
 * "Computing the frequency data" algorithm exactly, so the harness feeds
 * `ChordListener` the same numbers a browser would:
 *
 *  1. take the most recent `fftSize` time-domain samples,
 *  2. apply a Blackman window (alpha = 0.16: a0 = 0.42, a1 = 0.5, a2 = 0.08),
 *  3. forward FFT, X[k] scaled by 1/N,
 *  4. smooth over time: X^[k] = tau * X^prev[k] + (1 - tau) * |X[k]|,
 *  5. convert to dB: Y[k] = 20 log10 X^[k].
 *
 * https://webaudio.github.io/web-audio-api/#fft-windowing-and-smoothing-over-time
 * A full-scale sine therefore peaks at about -13.6 dB (0.42 / 2).
 */
import { fft } from "../src/dsp/fft.js";

export class FakeAnalyser {
  fftSize = 2048;
  smoothingTimeConstant = 0.8;
  /** Sample index (exclusive) of "now" in `signal`; set by the driver clock. */
  cursor = 0;
  /** FFTs computed, for perf accounting. */
  computed = 0;

  private window: Float64Array | null = null;
  private prev: Float64Array | null = null;
  private re: Float64Array | null = null;
  private im: Float64Array | null = null;

  constructor(private readonly signal: Float32Array) {}

  /** Spec: the most recent fftSize time-domain samples. */
  getFloatTimeDomainData(out: Float32Array): void {
    const n = Math.min(out.length, this.fftSize);
    const start = this.cursor - n;
    for (let i = 0; i < n; i++) {
      const idx = start + i;
      out[i] = idx >= 0 && idx < this.signal.length ? this.signal[idx] : 0;
    }
  }

  get frequencyBinCount(): number {
    return this.fftSize / 2;
  }

  private ensure(): void {
    const n = this.fftSize;
    if (this.window && this.window.length === n) return;
    this.window = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.window[i] =
        0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
    }
    this.prev = new Float64Array(n / 2);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
  }

  getFloatFrequencyData(out: Float32Array): void {
    this.ensure();
    const n = this.fftSize;
    const re = this.re!;
    const im = this.im!;
    const w = this.window!;
    const prev = this.prev!;
    const start = this.cursor - n;
    for (let i = 0; i < n; i++) {
      const idx = start + i;
      const x = idx >= 0 && idx < this.signal.length ? this.signal[idx] : 0;
      re[i] = x * w[i];
      im[i] = 0;
    }
    fft(re, im);
    this.computed++;
    const tau = this.smoothingTimeConstant;
    const len = Math.min(out.length, n / 2);
    for (let k = 0; k < len; k++) {
      const mag = Math.hypot(re[k], im[k]) / n;
      let s = tau * prev[k] + (1 - tau) * mag;
      if (!Number.isFinite(s)) s = 0;
      prev[k] = s;
      out[k] = s > 0 ? 20 * Math.log10(s) : -Infinity;
    }
  }
}
