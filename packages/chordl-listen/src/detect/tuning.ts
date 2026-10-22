/**
 * Tuning-offset estimation (REVIEW I4).
 *
 * An untuned guitar or an old piano sits a fraction of a semitone away from
 * A440; at +35 cents nearest-semitone rounding sends many partials to the
 * wrong pitch class. Each peak's deviation from the nearest equal-tempered
 * semitone is a phase on a 100-cent circle; the amplitude-weighted circular
 * mean of those phases is the instrument's reference offset. Offsets near
 * ±50 cents are inherently ambiguous (A+50 is Bb-50).
 */
import type { SpectralPeak } from "./peaks.js";

const TWO_PI = 2 * Math.PI;

function phasorSum(peaks: SpectralPeak[], maxPeaks = 24, rangeDb = 30): { x: number; y: number; w: number } {
  let x = 0;
  let y = 0;
  let w = 0;
  if (!peaks.length) return { x, y, w };
  let top = -Infinity;
  for (const p of peaks) if (p.db > top) top = p.db;
  const loud = peaks.filter((p) => p.db >= top - rangeDb).sort((a, b) => b.db - a.db).slice(0, maxPeaks);
  for (const p of loud) {
    const semis = 12 * Math.log2(p.freq / 440);
    const frac = semis - Math.round(semis); // -0.5..0.5 semitone
    const a = p.amp;
    x += a * Math.cos(TWO_PI * frac);
    y += a * Math.sin(TWO_PI * frac);
    w += a;
  }
  return { x, y, w };
}

/** One-frame estimate of the reference offset in cents (-50..50). 0 when there is nothing to go on. */
export function estimateTuningCents(peaks: SpectralPeak[]): number {
  const { x, y, w } = phasorSum(peaks);
  if (w === 0 || Math.hypot(x, y) / w < 0.2) return 0;
  return (Math.atan2(y, x) / TWO_PI) * 100;
}

export interface TuningEstimatorOptions {
  /** Per-frame decay of the accumulated evidence (default 0.97, ~2 s memory at 15 fps). */
  decay?: number;
  /** Minimum resultant length (0..1) before the estimate moves (default 0.3). */
  minCoherence?: number;
  /** Fixed offset; disables estimation when set. */
  fixedCents?: number;
}

/** Running tuning estimate across frames. */
export class TuningEstimator {
  private x = 0;
  private y = 0;
  private w = 0;
  private cents = 0;
  private readonly decay: number;
  private readonly minCoherence: number;
  private readonly fixed?: number;

  constructor(options: TuningEstimatorOptions = {}) {
    this.decay = options.decay ?? 0.97;
    this.minCoherence = options.minCoherence ?? 0.3;
    this.fixed = options.fixedCents;
    if (this.fixed !== undefined) this.cents = this.fixed;
  }

  /** Feed one frame's peaks; returns the current estimate in cents. */
  update(peaks: SpectralPeak[]): number {
    if (this.fixed !== undefined) return this.fixed;
    const s = phasorSum(peaks);
    this.x = this.x * this.decay + s.x;
    this.y = this.y * this.decay + s.y;
    this.w = this.w * this.decay + s.w;
    if (this.w > 0 && Math.hypot(this.x, this.y) / this.w >= this.minCoherence) {
      this.cents = (Math.atan2(this.y, this.x) / TWO_PI) * 100;
    }
    return this.cents;
  }

  get value(): number {
    return this.cents;
  }

  reset(): void {
    this.x = this.y = this.w = 0;
    this.cents = this.fixed ?? 0;
  }
}
