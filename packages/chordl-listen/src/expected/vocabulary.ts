/**
 * Chord-ID vocabulary for expected-chord mode: every catalogue quality on all
 * 12 roots, plus single notes and dyads as "not a chord" competitors, scored
 * with harmonic templates.
 *
 * A harmonic template expects what an instrument actually puts into the
 * chroma: each chord tone with its first 6 partials at 0.6^(h-1)
 * (partials 1, 2, 3, 4, 5, 6 fall 0, 12, 19, 24, 28, 31 semitones up). A
 * single C note therefore matches the C *note* template better than the C
 * major *chord* template, so harmonics stop reading as chord tones.
 */
import { CHORD_QUALITIES } from "../resolve/chordSymbol.js";
import type { ChordQuality } from "../resolve/chordSymbol.js";

const HARM = [0, 12, 19, 24, 28, 31];
const HARM_W = HARM.map((_, h) => Math.pow(0.6, h));

export function harmonicTemplate(pcs: Iterable<number>): Float64Array {
  const v = new Float64Array(12);
  for (const p of pcs) HARM.forEach((iv, h) => { v[(p + iv) % 12] += HARM_W[h]; });
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < 12; i++) v[i] /= n;
  return v;
}

export const setKey = (pcs: Iterable<number>) => [...new Set(pcs)].sort((a, b) => a - b).join(",");

export interface VocabChord {
  root: number;
  quality: ChordQuality;
  pcs: number[];
}

export interface VocabEntry {
  key: string;
  pcs: number[];
  vec: Float64Array;
  /** Chord readings of this pitch-class set (empty for notes / dyads that are no chord). */
  chords: VocabChord[];
  /** "note" or "dyad" competitors. */
  kind: "chord" | "note" | "dyad";
}

let cache: VocabEntry[] | null = null;

/** All distinct pitch-class sets in the vocabulary. */
export function vocabulary(): VocabEntry[] {
  if (cache) return cache;
  const byKey = new Map<string, VocabEntry>();
  for (const q of CHORD_QUALITIES) {
    for (let root = 0; root < 12; root++) {
      const pcs = q.tones.map((t) => (root + t.semi) % 12);
      const key = setKey(pcs);
      let e = byKey.get(key);
      if (!e) {
        e = { key, pcs: [...new Set(pcs)], vec: harmonicTemplate(pcs), chords: [], kind: pcs.length <= 2 ? "dyad" : "chord" };
        byKey.set(key, e);
      }
      e.chords.push({ root, quality: q, pcs });
      if (pcs.length > 2) e.kind = "chord";
    }
  }
  for (let a = 0; a < 12; a++) {
    byKey.set(String(a), { key: String(a), pcs: [a], vec: harmonicTemplate([a]), chords: [], kind: "note" });
    for (let b = a + 1; b < 12; b++) {
      const key = setKey([a, b]);
      if (!byKey.has(key)) byKey.set(key, { key, pcs: [a, b], vec: harmonicTemplate([a, b]), chords: [], kind: "dyad" });
    }
  }
  cache = [...byKey.values()];
  return cache;
}

export function cosine(chroma: ArrayLike<number>, v: Float64Array): number {
  let d = 0;
  let n = 0;
  for (let i = 0; i < 12; i++) { d += chroma[i] * v[i]; n += chroma[i] * chroma[i]; }
  return n === 0 ? 0 : d / Math.sqrt(n);
}
