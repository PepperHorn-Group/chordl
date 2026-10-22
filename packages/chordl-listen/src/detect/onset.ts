/**
 * Spectral-flux onset detection.
 *
 * Per frame: the mean positive dB increase over in-band bins that are above
 * the noise floor (log-magnitude flux, robust to level). An onset is a flux
 * value above `median(recent) + delta` and above `minFlux`, or the first loud
 * frame after silence. Frames come every ~67 ms, so this is coarse: it marks
 * the frame a note or chord starts, which is what attempt windows and
 * block-vs-broken classification need.
 */
export interface OnsetOptions {
  minHz?: number;
  maxHz?: number;
  /** Bins more than this far below the frame's peak are ignored. Default 50 dB. */
  rangeDb?: number;
  /** Absolute minimum flux (mean dB rise per bin). Default 2. */
  minFlux?: number;
  /** Margin over the running median. Default 1.5 dB. */
  delta?: number;
  /** Frames in the running median. Default 8. */
  history?: number;
  /** Frames after an onset before another can fire. Default 2. */
  refractoryFrames?: number;
}

export interface OnsetResult {
  onset: boolean;
  flux: number;
}

export class OnsetDetector {
  private prev: Float32Array | null = null;
  private hist: number[] = [];
  private sinceOnset = Infinity;
  private wasSilent = true;
  private readonly o: Required<OnsetOptions>;

  constructor(options: OnsetOptions = {}) {
    this.o = {
      minHz: options.minHz ?? 50,
      maxHz: options.maxHz ?? 4000,
      rangeDb: options.rangeDb ?? 50,
      minFlux: options.minFlux ?? 2,
      delta: options.delta ?? 1.5,
      history: options.history ?? 8,
      refractoryFrames: options.refractoryFrames ?? 2,
    };
  }

  /** Feed one frame. `silent` frames reset the detector's "after silence" state. */
  update(spectrumDb: Float32Array, sampleRate: number, fftSize: number, silent: boolean): OnsetResult {
    const binHz = sampleRate / fftSize;
    const a = Math.max(1, Math.floor(this.o.minHz / binHz));
    const b = Math.min(spectrumDb.length - 1, Math.ceil(this.o.maxHz / binHz));
    this.sinceOnset++;
    if (silent) {
      this.wasSilent = true;
      this.prev = null;
      this.hist = [];
      return { onset: false, flux: 0 };
    }
    let top = -Infinity;
    for (let i = a; i <= b; i++) if (spectrumDb[i] > top) top = spectrumDb[i];
    const floor = top - this.o.rangeDb;
    let flux = 0;
    let n = 0;
    const prev = this.prev;
    if (prev) {
      for (let i = a; i <= b; i++) {
        const cur = Math.max(spectrumDb[i], floor);
        if (cur <= floor && prev[i] <= floor) continue;
        const d = cur - Math.max(prev[i], floor);
        if (d > 0) flux += d;
        n++;
      }
      flux = n ? flux / n : 0;
    }
    if (!this.prev || this.prev.length !== spectrumDb.length) this.prev = new Float32Array(spectrumDb.length);
    for (let i = a; i <= b; i++) this.prev[i] = Math.max(spectrumDb[i], floor);

    const sorted = [...this.hist].sort((x, y) => x - y);
    const median = sorted.length ? sorted[sorted.length >> 1] : 0;
    let onset = false;
    if (this.wasSilent) onset = true;
    else if (prev && flux >= this.o.minFlux && flux >= median + this.o.delta && this.sinceOnset > this.o.refractoryFrames) onset = true;
    this.wasSilent = false;
    if (onset) this.sinceOnset = 0;
    this.hist.push(flux);
    if (this.hist.length > this.o.history) this.hist.shift();
    return { onset, flux };
  }

  reset(): void {
    this.prev = null;
    this.hist = [];
    this.sinceOnset = Infinity;
    this.wasSilent = true;
  }
}
