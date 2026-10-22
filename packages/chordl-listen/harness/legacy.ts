/**
 * The pre-review pipeline, kept verbatim for "before" numbers: the bin-fold
 * chroma at A440, the 13 original templates in their original order (sus4
 * before sus2), sharp roots, and the original stabiliser (confirm 3 frames at
 * >= 0.86, no release, no hysteresis).
 */
import { chromaFromSpectrum } from "../src/detect/chroma.js";

const PCS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const TEMPLATES: Array<[string, number[]]> = [
  ["", [0, 4, 7]], ["m", [0, 3, 7]], ["7", [0, 4, 7, 10]], ["maj7", [0, 4, 7, 11]], ["m7", [0, 3, 7, 10]],
  ["dim", [0, 3, 6]], ["aug", [0, 4, 8]], ["sus4", [0, 5, 7]], ["sus2", [0, 2, 7]], ["m7b5", [0, 3, 6, 10]],
  ["dim7", [0, 3, 6, 9]], ["6", [0, 4, 7, 9]], ["m6", [0, 3, 7, 9]],
];
const VECS = TEMPLATES.map(([, offs]) => Array.from({ length: 12 }, (_, r) => {
  const v = new Array(12).fill(0);
  for (const o of offs) v[(r + o) % 12] = 1 / Math.sqrt(offs.length);
  return v;
}));

export function legacyChroma(spectrumDb: Float32Array, sampleRate: number, fftSize: number, silenceFloorDb = -70): number[] | null {
  let peak = -Infinity;
  const binHz = sampleRate / fftSize;
  const a = Math.max(1, Math.floor(55 / binHz));
  const b = Math.min(spectrumDb.length - 1, Math.ceil(2000 / binHz));
  for (let i = a; i <= b; i++) if (spectrumDb[i] > peak) peak = spectrumDb[i];
  if (peak < silenceFloorDb) return null;
  return chromaFromSpectrum(spectrumDb, sampleRate, fftSize, { method: "bins" });
}

export function legacyTop(chroma: number[]): { symbol: string; confidence: number } {
  let best = -1;
  let bestT = 0;
  let bestR = 0;
  let n = 0;
  for (const x of chroma) n += x * x;
  n = Math.sqrt(n);
  TEMPLATES.forEach((_, ti) => {
    for (let r = 0; r < 12; r++) {
      let d = 0;
      for (let i = 0; i < 12; i++) d += chroma[i] * VECS[ti][r][i];
      const s = n ? d / n : 0;
      if (s > best + 1e-12) { best = s; bestT = ti; bestR = r; }
    }
  });
  return { symbol: PCS[bestR] + TEMPLATES[bestT][0], confidence: best };
}

/** The original stabiliser: emits on 3 agreeing frames >= 0.86, never releases. */
export class LegacyStabilizer {
  private pending: string | null = null;
  private count = 0;
  private emitted: string | null = null;
  update(c: { symbol: string; confidence: number } | null): string | null {
    if (!c || c.confidence < 0.86) { this.pending = null; this.count = 0; return null; }
    if (c.symbol === this.pending) this.count++; else { this.pending = c.symbol; this.count = 1; }
    if (this.count >= 3 && c.symbol !== this.emitted) { this.emitted = c.symbol; return c.symbol; }
    return null;
  }
}

/** Sharp-spelled detector-vocabulary symbol for an expected chord (the old normalizeToDetectorSymbol). */
export function detectorSymbol(rootPc: number, suffix: string): string {
  const map: Record<string, string> = { add9: "", "9": "7", maj9: "maj7", m9: "m7", "13": "7" };
  return PCS[rootPc] + (map[suffix] ?? suffix);
}
