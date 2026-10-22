/**
 * Chord-symbol parsing and spelling, self-contained (no chordl-core import).
 *
 * The detector works in pitch classes; people read spelled symbols. This
 * module maps between the two:
 *
 * - `parseChordSymbol("Bbmaj7")` gives the chord's pitch classes, which of them
 *   are required and which optional (the perfect 5th of a 7th-or-larger chord,
 *   the 9th of a 13th), and a slash bass. Flats, sharps and the chordl-cards
 *   catalogue qualities are accepted (REVIEW I2).
 * - `spellChord` / `spellPitchClass` name pitch classes the way the chord (or
 *   its key) spells them: Eb in C minor, D# in E major, dim7 with the 6th.
 *
 * Unlocks and follow-along compare by pitch class, never by string.
 */

export interface ChordTone {
  /** Semitones above the root. */
  semi: number;
  /** Scale degree (1, 3, 5, 7, 9, 11, 13, or 2/4/6 for sus/6 chords), for spelling. */
  degree: number;
  /** May be absent without penalty. */
  optional?: boolean;
}

export interface ChordQuality {
  /** Stable quality id (matches CHORD_TEMPLATES ids where both exist). */
  id: string;
  /** Canonical chordl suffix. */
  suffix: string;
  /** Accepted suffix spellings (case-sensitive: M7 is not m7). */
  aliases: string[];
  tones: ChordTone[];
  /** Minor-family quality (its key is the relative major, for spelling). */
  minor?: boolean;
}

const t = (semi: number, degree: number, optional = false): ChordTone => ({ semi, degree, optional });

/** The chordl-cards catalogue qualities the listener understands. */
export const CHORD_QUALITIES: ChordQuality[] = [
  { id: "maj", suffix: "", aliases: ["", "maj", "M", "major"], tones: [t(0, 1), t(4, 3), t(7, 5)] },
  { id: "min", suffix: "m", aliases: ["m", "min", "-", "mi", "minor"], tones: [t(0, 1), t(3, 3), t(7, 5)], minor: true },
  { id: "dim", suffix: "dim", aliases: ["dim", "°", "o"], tones: [t(0, 1), t(3, 3), t(6, 5)], minor: true },
  { id: "aug", suffix: "aug", aliases: ["aug", "+"], tones: [t(0, 1), t(4, 3), t(8, 5)] },
  { id: "sus2", suffix: "sus2", aliases: ["sus2"], tones: [t(0, 1), t(2, 2), t(7, 5)] },
  { id: "sus4", suffix: "sus4", aliases: ["sus4", "sus"], tones: [t(0, 1), t(5, 4), t(7, 5)] },
  { id: "power", suffix: "5", aliases: ["5"], tones: [t(0, 1), t(7, 5)] },
  { id: "dom7", suffix: "7", aliases: ["7", "dom7"], tones: [t(0, 1), t(4, 3), t(7, 5, true), t(10, 7)] },
  { id: "maj7", suffix: "maj7", aliases: ["maj7", "M7", "Δ", "Δ7", "ma7"], tones: [t(0, 1), t(4, 3), t(7, 5, true), t(11, 7)] },
  { id: "min7", suffix: "m7", aliases: ["m7", "min7", "-7", "mi7"], tones: [t(0, 1), t(3, 3), t(7, 5, true), t(10, 7)], minor: true },
  { id: "min7b5", suffix: "m7b5", aliases: ["m7b5", "ø", "ø7", "min7b5", "-7b5"], tones: [t(0, 1), t(3, 3), t(6, 5), t(10, 7)], minor: true },
  { id: "dim7", suffix: "dim7", aliases: ["dim7", "°7", "o7"], tones: [t(0, 1), t(3, 3), t(6, 5), t(9, 6)], minor: true },
  { id: "maj6", suffix: "6", aliases: ["6", "maj6", "M6"], tones: [t(0, 1), t(4, 3), t(7, 5), t(9, 6)] },
  { id: "min6", suffix: "m6", aliases: ["m6", "min6", "-6"], tones: [t(0, 1), t(3, 3), t(7, 5), t(9, 6)], minor: true },
  { id: "minMaj7", suffix: "mMaj7", aliases: ["mMaj7", "mM7", "m(maj7)", "minmaj7", "-maj7"], tones: [t(0, 1), t(3, 3), t(7, 5, true), t(11, 7)], minor: true },
  { id: "7sus4", suffix: "7sus4", aliases: ["7sus4", "7sus"], tones: [t(0, 1), t(5, 4), t(7, 5, true), t(10, 7)] },
  { id: "aug7", suffix: "7#5", aliases: ["7#5", "aug7", "+7"], tones: [t(0, 1), t(4, 3), t(8, 5), t(10, 7)] },
  { id: "maj7#5", suffix: "maj7#5", aliases: ["maj7#5", "+maj7", "augmaj7"], tones: [t(0, 1), t(4, 3), t(8, 5), t(11, 7)] },
  { id: "add9", suffix: "add9", aliases: ["add9", "add2"], tones: [t(0, 1), t(4, 3), t(7, 5), t(2, 9)] },
  { id: "madd9", suffix: "madd9", aliases: ["madd9", "m(add9)", "madd2"], tones: [t(0, 1), t(3, 3), t(7, 5), t(2, 9)], minor: true },
  { id: "6/9", suffix: "6/9", aliases: ["6/9", "69"], tones: [t(0, 1), t(4, 3), t(7, 5, true), t(9, 6), t(2, 9)] },
  { id: "dom9", suffix: "9", aliases: ["9"], tones: [t(0, 1), t(4, 3), t(7, 5, true), t(10, 7), t(2, 9)] },
  { id: "maj9", suffix: "maj9", aliases: ["maj9", "M9", "Δ9"], tones: [t(0, 1), t(4, 3), t(7, 5, true), t(11, 7), t(2, 9)] },
  { id: "min9", suffix: "m9", aliases: ["m9", "min9", "-9"], tones: [t(0, 1), t(3, 3), t(7, 5, true), t(10, 7), t(2, 9)], minor: true },
  { id: "dom13", suffix: "13", aliases: ["13"], tones: [t(0, 1), t(4, 3), t(7, 5, true), t(10, 7), t(2, 9, true), t(9, 13)] },
];

const LETTERS = ["C", "D", "E", "F", "G", "A", "B"] as const;
const NATURAL = [0, 2, 4, 5, 7, 9, 11];
const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
/** The chord library's everyday spelling: flats for Eb/Ab/Bb, sharps for C#/F#. */
const POP_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

export type RootSpelling = "sharp" | "flat" | "pop";

const mod12 = (n: number) => ((n % 12) + 12) % 12;

/** Name a pitch class with a fixed spelling convention. */
export function pitchClassName(pc: number, spelling: RootSpelling = "pop"): string {
  const names = spelling === "sharp" ? SHARP_NAMES : spelling === "flat" ? FLAT_NAMES : POP_NAMES;
  return names[mod12(pc)];
}

/** Pitch class of a note name ("Eb", "F#", "Cb", "E♭"), or null. */
export function noteNameToPitchClass(name: string): number | null {
  const m = name.trim().match(/^([A-Ga-g])([#b♯♭x]*)$/);
  if (!m) return null;
  let pc = NATURAL[LETTERS.indexOf(m[1].toUpperCase() as (typeof LETTERS)[number])];
  for (const ch of m[2]) pc += ch === "#" || ch === "♯" ? 1 : ch === "x" ? 2 : -1;
  return mod12(pc);
}

export interface ParsedChord {
  /** The symbol as given (trimmed). */
  symbol: string;
  root: number;
  /** Root as spelled in the symbol ("Bb", "A#"). */
  rootName: string;
  quality: ChordQuality;
  /** All chord tones, root first, in quality order. */
  pitchClasses: number[];
  required: number[];
  optional: number[];
  /** Slash bass pitch class, when given ("C/E" → 4). */
  bass?: number;
  bassName?: string;
}

function findQuality(suffix: string): ChordQuality | undefined {
  return CHORD_QUALITIES.find((q) => q.aliases.includes(suffix));
}

/** Parse a chord symbol ("Bbmaj7", "C#m7b5", "C/E", "F6/9"). Null when unknown. */
export function parseChordSymbol(symbol: string): ParsedChord | null {
  const s = symbol.trim();
  const m = s.match(/^([A-G])([#b♯♭]?)(.*)$/);
  if (!m) return null;
  const rootName = m[1] + m[2].replace("♯", "#").replace("♭", "b");
  const root = noteNameToPitchClass(rootName);
  if (root == null) return null;
  let rest = m[3];
  let bassName: string | undefined;
  let quality = findQuality(rest);
  if (!quality) {
    const slash = rest.lastIndexOf("/");
    if (slash >= 0 && noteNameToPitchClass(rest.slice(slash + 1)) != null) {
      bassName = rest.slice(slash + 1);
      rest = rest.slice(0, slash);
      quality = findQuality(rest);
    }
  }
  if (!quality) return null;
  const pcs = quality.tones.map((x) => mod12(root + x.semi));
  const out: ParsedChord = {
    symbol: s,
    root,
    rootName,
    quality,
    pitchClasses: pcs,
    required: quality.tones.filter((x) => !x.optional).map((x) => mod12(root + x.semi)),
    optional: quality.tones.filter((x) => x.optional).map((x) => mod12(root + x.semi)),
  };
  if (bassName) {
    out.bass = noteNameToPitchClass(bassName)!;
    out.bassName = bassName;
  }
  return out;
}

function accidental(n: number): string {
  return n > 0 ? "#".repeat(n) : "b".repeat(-n);
}

/** Spell one tone relative to a spelled root, by letter. */
function spellTone(rootName: string, tone: ChordTone): string {
  const rootLetter = LETTERS.indexOf(rootName[0] as (typeof LETTERS)[number]);
  const rootPc = noteNameToPitchClass(rootName)!;
  const letter = (rootLetter + tone.degree - 1) % 7;
  let acc = mod12(rootPc + tone.semi - NATURAL[letter]);
  if (acc > 6) acc -= 12;
  return LETTERS[letter] + accidental(acc);
}

/** Spell a chord's tones in quality order: spellChord("Cm") → ["C", "Eb", "G"]. */
export function spellChord(symbol: string | ParsedChord): string[] {
  const c = typeof symbol === "string" ? parseChordSymbol(symbol) : symbol;
  if (!c) return [];
  return c.quality.tones.map((tone) => {
    const name = spellTone(c.rootName, tone);
    return /##|bb/.test(name) ? spellPitchClass(mod12(c.root + tone.semi), { root: c.root, rootName: c.rootName, minor: c.quality.minor }) : name;
  });
}

export interface SpellContext {
  root: number;
  /** Root as spelled; its accidental decides when given. */
  rootName?: string;
  /** Quality id; minor-family qualities spell in the relative major. */
  quality?: string;
  minor?: boolean;
}

const SHARP_KEYS = new Set([7, 2, 9, 4, 11, 6]); // G D A E B F#
const FLAT_KEYS = new Set([5, 10, 3, 8, 1]); // F Bb Eb Ab Db

/**
 * Spell a pitch class for display. With a chord context it follows the key
 * (D# in E major, Gb in Eb minor); without one it uses the pop spelling.
 */
export function spellPitchClass(pc: number, ctx?: SpellContext): string {
  if (!ctx) return pitchClassName(pc, "pop");
  const rootName = ctx.rootName ?? pitchClassName(ctx.root, "pop");
  if (rootName.includes("b")) return pitchClassName(pc, "flat");
  if (rootName.includes("#")) return pitchClassName(pc, "sharp");
  const minor = ctx.minor ?? CHORD_QUALITIES.find((q) => q.id === ctx.quality)?.minor ?? false;
  const key = mod12(ctx.root + (minor ? 3 : 0));
  if (SHARP_KEYS.has(key)) return pitchClassName(pc, "sharp");
  if (FLAT_KEYS.has(key)) return pitchClassName(pc, "flat");
  return pitchClassName(pc, "pop");
}

/** Spell a pitch class the way a parsed chord would (chord tones by letter, others by key). */
export function spellInChord(pc: number, chord: ParsedChord): string {
  const i = chord.pitchClasses.indexOf(mod12(pc));
  if (i >= 0) return spellChord(chord)[i];
  if (chord.bass === mod12(pc) && chord.bassName) return chord.bassName;
  return spellPitchClass(pc, { root: chord.root, rootName: chord.rootName, minor: chord.quality.minor });
}

/** True when two chord symbols contain the same pitch classes (Bb7 = A#7, C6 = Am7). */
export function samePitchClassSet(a: string, b: string): boolean {
  const pa = parseChordSymbol(a);
  const pb = parseChordSymbol(b);
  if (!pa || !pb) return false;
  const ka = [...new Set(pa.pitchClasses)].sort((x, y) => x - y).join(",");
  const kb = [...new Set(pb.pitchClasses)].sort((x, y) => x - y).join(",");
  return ka === kb;
}
