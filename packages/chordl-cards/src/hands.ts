/**
 * Decides which hand plays which tone of a chord, for the keyboard-hands face:
 * the bass in the left hand, two tones in the right.
 *
 * The right hand gets the two tones that say what KIND of chord it is - the
 * 3rd (or the sus tone) and the 5th, or the 3rd and the 6th/7th when the chord
 * has one. The root is the left hand's; over a slash bass the L.H. plays the
 * bass and the R.H. keeps the same pair (see `explodedVoicing`). Spelling comes from the chord
 * catalogue (./catalogue.ts), the same authority `chordNotes` in ./faces.ts
 * uses, so a card says "Bb" where a sharp-only table would say "A#".
 *
 * Pure and node-free: it is bundled for the browser with the card builder and the web player.
 */

import { chordSpelling, noteParts, parseChordSymbol } from "./catalogue";
import { keyboardWindow, voiceAscending, type KeyboardWindow } from "./keyboard-window";

export interface HandTone {
  /** Display spelling, "Bb" not "A#". */
  name: string;
  /** Sharp identity, "A#". */
  pc: string;
  /** Semitones above the L.H. bass; the bass itself is 0. */
  semitone: number;
}

export interface ExplodedVoicing {
  lh: HandTone[];
  rh: HandTone[];
}

/**
 * White keys the hands face shows, and the context it guarantees either side.
 * Sized for a bass plus an R.H. in the octave directly above it: the widest
 * voicing is a maj7 on a black-key bass (C#maj7 -> C# | E# B#), 8 white keys,
 * since the bass is measured from the white key beneath it. 8 + 3 + 3 = 14, one
 * key more than the plain keyboard face's 13, which fits the same 8-key span
 * with only 2 keys of context (theme `keyboard.minContextKeys`).
 */
export const HANDS_WINDOW = { whiteKeys: 14, minContextKeys: 3 } as const;

const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Chord-tone intervals and the indices (into those intervals) the R.H. plays. */
const QUALITIES: Record<string, { intervals: number[]; rh: [number, number] }> = {
  "": { intervals: [0, 4, 7], rh: [1, 2] },
  m: { intervals: [0, 3, 7], rh: [1, 2] },
  dim: { intervals: [0, 3, 6], rh: [1, 2] },
  aug: { intervals: [0, 4, 8], rh: [1, 2] },
  sus2: { intervals: [0, 2, 7], rh: [1, 2] },
  sus4: { intervals: [0, 5, 7], rh: [1, 2] },
  "6": { intervals: [0, 4, 7, 9], rh: [1, 3] },
  m6: { intervals: [0, 3, 7, 9], rh: [1, 3] },
  "7": { intervals: [0, 4, 7, 10], rh: [1, 3] },
  maj7: { intervals: [0, 4, 7, 11], rh: [1, 3] },
  m7: { intervals: [0, 3, 7, 10], rh: [1, 3] },
  m7b5: { intervals: [0, 3, 6, 10], rh: [1, 3] },
  dim7: { intervals: [0, 3, 6, 9], rh: [1, 3] },
  mMaj7: { intervals: [0, 3, 7, 11], rh: [1, 3] },
  "7#5": { intervals: [0, 4, 8, 10], rh: [1, 3] },
  "maj7#5": { intervals: [0, 4, 8, 11], rh: [1, 3] },
};

const CHORD = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/;

function pcOf(name: string): number {
  // Double accidentals included: G## is A, Bbb is A — the catalogue spells both.
  const parts = noteParts(name);
  if (!parts) throw new Error(`hands: not a note name "${name}"`);
  return parts.pc;
}

/**
 * The exploded voicing of a chord symbol, or undefined for anything outside the
 * table above (9ths, power chords, add chords, unparseable input) - and for a
 * quality chordl-core cannot spell, rather than inventing a spelling here.
 *
 * A slash chord X/B keeps X's R.H. pair over the written bass: the bass B in
 * the L.H., the 3rd of X (its sus tone on a sus chord) and the 5th of X, or
 * X's 7th instead of the 5th when X has one (the 6th on a 6 chord, as the
 * plain 6 chord's card shows it). When the bass is one of those two tones it
 * gives its R.H. place to X's root, so nothing is doubled and X stays named:
 * C/E is E | C G, D/F# is F# | A D, Cmaj7/B is B | C E, Am7/G is G | A C.
 * The bass is spelled as written (Caug/Ab prints Ab, not G#).
 */
export function explodedVoicing(chord: string): ExplodedVoicing | undefined {
  const m = CHORD.exec(chord);
  if (!m) return undefined;
  const [, root, written, slash] = m;
  // Any catalogue symbol of an allowed quality: "C7(#5)" is "C7#5" here.
  const quality = parseChordSymbol(root + written)?.type.quality ?? written;
  const q = Object.prototype.hasOwnProperty.call(QUALITIES, quality) ? QUALITIES[quality] : undefined;
  if (!q) return undefined;

  let spelled: string[];
  try {
    spelled = chordSpelling(root + quality);
  } catch {
    return undefined;
  }
  if (spelled.length !== q.intervals.length) return undefined;

  const tones = spelled.map((name) => ({ name, pc: pcOf(name) }));
  const bass = slash ? { name: slash, pc: pcOf(slash) } : tones[0];
  // A slash bass on the root itself is not a slash chord the catalogue has;
  // the R.H. would have nothing to give the doubled tone's place to.
  if (slash && bass.pc === tones[0].pc) return undefined;
  const rhTones = q.rh.map((i) => (tones[i].pc === bass.pc ? tones[0] : tones[i]));

  const rh = rhTones
    .map((t) => {
      const semitone = (t.pc - bass.pc + 12) % 12;
      // The R.H. never doubles the bass's pitch class; 0 would be a unison.
      if (semitone === 0) throw new Error(`hands: R.H. tone ${t.name} doubles the bass ${bass.name}`);
      return { name: t.name, pc: SHARP_NAMES[t.pc], semitone };
    })
    .sort((a, b) => a.semitone - b.semitone);

  return { lh: [{ name: bass.name, pc: SHARP_NAMES[bass.pc], semitone: 0 }], rh };
}

/**
 * The keyboard window for a chord's exploded voicing, with the L.H. bass pinned
 * to the leftmost lit key and the R.H. tones placed above it by their semitone.
 *
 * Throws, naming the chord, when the chord has no exploded voicing: a card that
 * silently fell back to a plain chord would not be the face the deck asked for.
 */
export function handsWindow(chord: string): { window: KeyboardWindow; voicing: ExplodedVoicing } {
  const voicing = explodedVoicing(chord);
  if (!voicing) throw new Error(`face "keyboard-hands" cannot print "${chord}"`);
  const tones = [...voicing.lh, ...voicing.rh];
  const bass = voiceAscending([voicing.lh[0].pc])[0];
  const window = keyboardWindow(
    tones.map((t) => t.pc),
    chord,
    HANDS_WINDOW,
    tones.map((t) => bass + t.semitone),
  );
  return { window, voicing };
}
