/**
 * Chord vocabulary and voicing generators for the accuracy harness.
 */
import { PITCH_CLASSES } from "../src/detect/templates.js";

export interface Quality {
  /** chordl suffix, as the chordl-cards catalogue writes it. */
  id: string;
  /** Semitone offsets from the root, in a root-position close voicing. */
  offsets: number[];
  /**
   * What the open-ended detector *can* output for this chord — the same
   * degradation chordl-react's `normalizeToDetectorSymbol` applies
   * (add9 -> triad, 9 -> 7, maj9 -> maj7, m9 -> m7, 13 -> 7).
   */
  detector: string;
}

/** The beginner/intermediate set the unlock flow targets. */
export const QUALITIES: Quality[] = [
  { id: "", offsets: [0, 4, 7], detector: "" },
  { id: "m", offsets: [0, 3, 7], detector: "m" },
  { id: "aug", offsets: [0, 4, 8], detector: "aug" },
  { id: "dim", offsets: [0, 3, 6], detector: "dim" },
  { id: "7", offsets: [0, 4, 7, 10], detector: "7" },
  { id: "maj7", offsets: [0, 4, 7, 11], detector: "maj7" },
  { id: "m7", offsets: [0, 3, 7, 10], detector: "m7" },
  { id: "m7b5", offsets: [0, 3, 6, 10], detector: "m7b5" },
  { id: "dim7", offsets: [0, 3, 6, 9], detector: "dim7" },
  { id: "6", offsets: [0, 4, 7, 9], detector: "6" },
  { id: "m6", offsets: [0, 3, 7, 9], detector: "m6" },
  { id: "sus2", offsets: [0, 2, 7], detector: "sus2" },
  { id: "sus4", offsets: [0, 5, 7], detector: "sus4" },
  { id: "add9", offsets: [0, 4, 7, 14], detector: "" },
  { id: "9", offsets: [0, 4, 7, 10, 14], detector: "7" },
];

export const TRIAD_IDS = new Set(["", "m", "aug", "dim", "sus2", "sus4"]);

/** Extended jazz voicings: low root + upper structure (offsets above the root). */
export const EXTENDED: Array<{ id: string; upper: number[]; pcs: number[]; detector: string }> = [
  { id: "9", upper: [16, 22, 26], pcs: [0, 4, 10, 2], detector: "7" }, // 1 | 3 b7 9
  { id: "maj9", upper: [16, 23, 26, 31], pcs: [0, 4, 11, 2, 7], detector: "maj7" }, // 1 | 3 7 9 5
  { id: "m9", upper: [15, 22, 26, 31], pcs: [0, 3, 10, 2, 7], detector: "m7" }, // 1 | b3 b7 9 5
  { id: "13", upper: [22, 26, 28, 33], pcs: [0, 10, 2, 4, 9], detector: "7" }, // 1 | b7 9 3 13
];

export type Register = "low" | "mid" | "high";

/** Root MIDI note for a pitch class in a register (A..G# windows). */
export function rootMidi(pc: number, reg: Register): number {
  const base = reg === "low" ? 45 : reg === "mid" ? 57 : 69;
  return base + ((pc - 9 + 12) % 12);
}

/** Close voicing in a given inversion (0 = root position). */
export function closeVoicing(rootPc: number, q: Quality, inversion: number, reg: Register): number[] {
  const r = rootMidi(rootPc, reg);
  const notes = q.offsets.map((o) => r + o).sort((a, b) => a - b);
  for (let i = 0; i < inversion; i++) {
    const low = notes.shift()!;
    notes.push(low + 12);
    notes.sort((a, b) => a - b);
  }
  return notes;
}

/**
 * The exploded voicing: the root low (left hand), the remaining chord tones
 * an octave+ above (right hand). For a triad that is "low root + two upper notes".
 */
export function explodedVoicing(rootPc: number, q: Quality): number[] {
  const r = rootMidi(rootPc, "low");
  return [r, ...q.offsets.filter((o) => o % 12 !== 0).map((o) => r + 12 + (o % 12))];
}

/**
 * Guitar barre voicing: root on the low E string (E shape) or the A string
 * (A shape, low E muted). Each higher string takes the chord tone within a
 * 4-fret stretch that is least represented so far.
 */
export function guitarVoicing(rootPc: number, q: Quality, shape: "E" | "A"): number[] {
  const open = [40, 45, 50, 55, 59, 64];
  const first = shape === "E" ? 0 : 1;
  const fret = (rootPc - (open[first] % 12) + 12) % 12;
  const pcs = [...new Set(q.offsets.map((o) => (rootPc + o) % 12))];
  const count = new Map<number, number>(pcs.map((p) => [p, 0]));
  const notes = [open[first] + fret];
  count.set(rootPc, 1);
  for (let s = first + 1; s < 6; s++) {
    const lo = open[s] + fret;
    let best: number | null = null;
    let bestCount = Infinity;
    for (let f = 0; f <= 4; f++) {
      const pc = (lo + f) % 12;
      const c = count.get(pc);
      if (c !== undefined && c < bestCount) { best = lo + f; bestCount = c; }
    }
    if (best != null) { notes.push(best); count.set(best % 12, (count.get(best % 12) ?? 0) + 1); }
  }
  return notes;
}

export const pcName = (pc: number) => PITCH_CLASSES[((pc % 12) + 12) % 12];

export function pcSetOf(offsets: number[], root: number): number[] {
  return [...new Set(offsets.map((o) => (root + o) % 12))].sort((a, b) => a - b);
}

export const setKey = (s: number[]) => [...s].sort((a, b) => a - b).join(",");
