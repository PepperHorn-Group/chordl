/**
 * Turn a detected candidate into a chordl chord string.
 *
 * chordl-listen never invents chord spelling beyond the root: it produces a
 * plain symbol like "Dm7" and hands it to chordl's resolver (via the board's
 * `nl` field or `resolveChord`), keeping enharmonic/inversion logic in one place.
 */
import type { ChordCandidate } from "../detect/templateMatch.js";
import { pitchClassName } from "./chordSymbol.js";
import type { RootSpelling } from "./chordSymbol.js";

export interface ToChordSymbolOptions {
  /**
   * Root spelling. "sharp" (default, the detector vocabulary: A#, D#),
   * "flat" (Bb, Eb, Db, Gb) or "pop" (the chord library's: Bb, Eb, Ab, C#, F#).
   */
  spelling?: RootSpelling;
}

/** e.g. { rootName: "D", symbolSuffix: "m7" } -> "Dm7". */
export function toChordSymbol(candidate: ChordCandidate, options: ToChordSymbolOptions = {}): string {
  const root = options.spelling && options.spelling !== "sharp"
    ? pitchClassName(candidate.root, options.spelling)
    : candidate.rootName;
  return `${root}${candidate.symbolSuffix}`;
}
