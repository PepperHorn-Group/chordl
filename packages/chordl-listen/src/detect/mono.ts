/**
 * Monophonic pitch: McLeod Pitch Method (MPM) on the time-domain block.
 *
 * The normalised square difference function
 *   n(τ) = 2 r(τ) / m(τ),  r = autocorrelation, m(τ) = Σ x_j² + x_{j+τ}²
 * is computed with an FFT autocorrelation, and the first "key maximum" above
 * `k` × the highest one gives the period (parabolically interpolated). Its
 * value is the clarity (0..1): near 1 for one clean periodic note, low for
 * chords and noise. Used to pin the octave and cents of single notes, which a
 * spectral estimator can get wrong when the fundamental is weak.
 */
import { fft } from "../dsp/fft.js";

export interface MonoPitch {
  freq: number;
  /** Fractional MIDI note (A440, no tuning compensation). */
  midi: number;
  /** NSDF peak value, 0..1. */
  clarity: number;
}

export interface MonoOptions {
  minHz?: number;
  maxHz?: number;
  /** Analyse at most this many of the most recent samples. Default 4096. */
  window?: number;
  /** Key-maximum threshold relative to the highest key maximum. Default 0.9. */
  k?: number;
}

export function mpmPitch(samples: Float32Array, sampleRate: number, options: MonoOptions = {}): MonoPitch | null {
  const { minHz = 40, maxHz = 1500, window = 4096, k = 0.9 } = options;
  const W = Math.min(window, samples.length);
  if (W < 256) return null;
  const x = samples.subarray(samples.length - W);
  let energy = 0;
  for (let i = 0; i < W; i++) energy += x[i] * x[i];
  if (energy <= 1e-12) return null;

  let n = 1;
  while (n < 2 * W) n <<= 1;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < W; i++) re[i] = x[i];
  fft(re, im);
  for (let i = 0; i < n; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
  // inverse via forward FFT of the conjugate (power spectrum is real and symmetric)
  fft(re, im);
  const maxLag = Math.min(W - 1, Math.ceil(sampleRate / minHz));
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const nsdf = new Float64Array(maxLag + 2);
  let m = 2 * energy;
  for (let tau = 0; tau <= maxLag + 1 && tau < W; tau++) {
    if (tau > 0) m -= x[tau - 1] * x[tau - 1] + x[W - tau] * x[W - tau];
    const r = re[tau] / n;
    nsdf[tau] = m > 0 ? (2 * r) / m : 0;
  }

  // key maxima: the highest point between successive positive-going zero crossings
  const keys: Array<{ tau: number; v: number }> = [];
  let tau = 1;
  while (tau < maxLag && nsdf[tau] > 0) tau++; // skip the zero-lag lobe
  while (tau < maxLag) {
    while (tau < maxLag && nsdf[tau] <= 0) tau++;
    let bestT = -1;
    let bestV = -Infinity;
    while (tau < maxLag && nsdf[tau] > 0) {
      if (nsdf[tau] > bestV) { bestV = nsdf[tau]; bestT = tau; }
      tau++;
    }
    if (bestT >= minLag) keys.push({ tau: bestT, v: bestV });
  }
  if (!keys.length) return null;
  const top = Math.max(...keys.map((q) => q.v));
  const pick = keys.find((q) => q.v >= k * top)!;
  const t = pick.tau;
  const a = nsdf[t - 1];
  const b = nsdf[t];
  const c = nsdf[t + 1];
  const den = a - 2 * b + c;
  const p = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
  const period = t + p;
  const freq = sampleRate / period;
  return { freq, midi: 69 + 12 * Math.log2(freq / 440), clarity: Math.min(1, b - 0.25 * (a - c) * p) };
}
