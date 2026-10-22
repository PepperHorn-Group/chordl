/**
 * Spectral peak picking with parabolic interpolation (REVIEW I5).
 *
 * Summing every FFT bin into its nearest pitch class smears a low partial
 * across 2-3 pitch classes: at fftSize 8192 the Blackman main lobe is about
 * ±17 Hz and a semitone at A2 is 6.5 Hz. Instead, each spectral peak (a local
 * maximum standing `prominenceDb` above its surroundings) is located to a
 * fraction of a bin by fitting a parabola to the dB values of the bin and its
 * two neighbours, and contributes once, at its interpolated frequency.
 */

export interface SpectralPeak {
  /** Interpolated frequency, Hz. */
  freq: number;
  /** Interpolated peak level, dB (AnalyserNode scale). */
  db: number;
  /** Linear amplitude, 10^(db/20). */
  amp: number;
}

export interface PeakOptions {
  /** Lowest frequency considered. Default 50 Hz. */
  minHz?: number;
  /** Highest frequency considered. Default 4000 Hz (partials up there disambiguate pitch). */
  maxHz?: number;
  /** Ignore peaks more than this far below the loudest in-band peak. Default 50 dB. */
  dynamicRangeDb?: number;
  /** A peak must stand this far above the higher of its two flanking minima (±4 bins). Default 6 dB. */
  prominenceDb?: number;
  /**
   * A peak must stand this far above the local noise floor (the 20th
   * percentile of the bins within ±64 bins). Rejects the random maxima of
   * broadband noise (fans, room tone). Default 15 dB.
   */
  minAboveFloorDb?: number;
  /** At most this many peaks, loudest first then re-sorted by frequency. Default 80. */
  maxPeaks?: number;
}

/** Spectral peaks of an AnalyserNode dB spectrum, sorted by frequency. */
export function pickPeaks(
  spectrumDb: Float32Array,
  sampleRate: number,
  fftSize: number,
  options: PeakOptions = {},
): SpectralPeak[] {
  const { minHz = 50, maxHz = 4000, dynamicRangeDb = 50, prominenceDb = 6, maxPeaks = 80, minAboveFloorDb = 15 } = options;
  const binHz = sampleRate / fftSize;
  const start = Math.max(2, Math.floor(minHz / binHz));
  const end = Math.min(spectrumDb.length - 3, Math.ceil(maxHz / binHz));
  let top = -Infinity;
  for (let i = start; i <= end; i++) if (spectrumDb[i] > top) top = spectrumDb[i];
  if (!Number.isFinite(top)) return [];
  const floor = top - dynamicRangeDb;
  const W = 4;
  const peaks: SpectralPeak[] = [];
  for (let i = start; i <= end; i++) {
    const b = spectrumDb[i];
    if (b < floor || !(b > spectrumDb[i - 1]) || !(b >= spectrumDb[i + 1])) continue;
    let minL = b;
    let minR = b;
    for (let k = 1; k <= W; k++) {
      const l = spectrumDb[i - k];
      const r = spectrumDb[i + k];
      if (l !== undefined && l < minL) minL = l;
      if (r !== undefined && r < minR) minR = r;
    }
    if (b - Math.max(minL, minR) < prominenceDb) continue;
    if (minAboveFloorDb > 0 && b - localFloor(spectrumDb, i, 64) < minAboveFloorDb) continue;
    const a = spectrumDb[i - 1];
    const c = spectrumDb[i + 1];
    let p = 0;
    let db = b;
    if (Number.isFinite(a) && Number.isFinite(c)) {
      const den = a - 2 * b + c;
      if (den < 0) {
        p = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
        db = b - 0.25 * (a - c) * p;
      }
    }
    peaks.push({ freq: (i + p) * binHz, db, amp: Math.pow(10, db / 20) });
  }
  if (peaks.length > maxPeaks) {
    peaks.sort((x, y) => y.db - x.db);
    peaks.length = maxPeaks;
    peaks.sort((x, y) => x.freq - y.freq);
  }
  return peaks;
}

const scratch: number[] = [];
/** 20th percentile of the bins within ±half: the noise floor between partials. */
function localFloor(db: Float32Array, i: number, half: number): number {
  scratch.length = 0;
  const a = Math.max(1, i - half);
  const b = Math.min(db.length - 1, i + half);
  for (let k = a; k <= b; k++) scratch.push(Number.isFinite(db[k]) ? db[k] : -200);
  scratch.sort((x, y) => x - y);
  return scratch[Math.floor(scratch.length * 0.2)];
}

/** Fractional MIDI note of a frequency, with a reference offset in cents. */
export function freqToMidi(freq: number, tuningCents = 0): number {
  return 69 + 12 * Math.log2(freq / 440) - tuningCents / 100;
}

/** Frequency of a (fractional) MIDI note, with a reference offset in cents. */
export function midiToFreq(midi: number, tuningCents = 0): number {
  return 440 * Math.pow(2, (midi - 69 + tuningCents / 100) / 12);
}
