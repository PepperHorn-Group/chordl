/**
 * Expected-chord mode: "is the learner playing the chord we asked for?"
 *
 * Two independent detectors run on every frame and are fused over an attempt
 * window (see DESIGN.md for the full rationale and the eval numbers):
 *
 * 1. **Chord ID** ("what chord do I hear"): the frame's tuning-compensated
 *    chroma is scored with harmonic templates against every catalogue chord
 *    on 12 roots, plus single notes and dyads as "not a chord" competitors.
 *    We report where the expected pitch-class set ranks and its margin over
 *    the best *other* set, per frame and on the chroma integrated over the
 *    window (which is what makes a broken chord identifiable).
 * 2. **Pitch detection** ("what notes do I hear"): the multi-pitch detector
 *    (harmonic suppression, tuning compensation, onset-gated note tracking,
 *    MPM for single notes) gives notes, octaves and the bass. Evidence per
 *    pitch class (frames heard, salience, first time heard) accumulates over
 *    the window.
 *
 * A chord matches when the pitch evidence covers every required tone with no
 * strong wrong note (and the bass, when an inversion is asked for). For a
 * block chord this must hold for `sustainFrames` frames in a row; for a broken
 * chord each tone needs `toneFrames` frames within the window. Chord ID
 * agreeing raises confidence; when the pitch set matches but chord ID prefers
 * another name for the same notes (C6 heard as Am7) the expectation wins and
 * the disagreement is reported in `messages`.
 */
import { FrameAnalyzer } from "../detect/frameAnalyzer.js";
import type { FrameAnalysis, FrameAnalyzerOptions } from "../detect/frameAnalyzer.js";
import { PlaybackGate } from "../detect/playbackGate.js";
import { PcmAnalyzer } from "../dsp/pcmAnalyzer.js";
import {
  noteNameToPitchClass, parseChordSymbol, spellInChord, spellPitchClass,
} from "../resolve/chordSymbol.js";
import type { ParsedChord } from "../resolve/chordSymbol.js";
import { cosine, harmonicTemplate, setKey, vocabulary } from "./vocabulary.js";
import type { VocabEntry } from "./vocabulary.js";

// ---------------------------------------------------------------- public types

export interface ExpectedChordSpec {
  /** Chord symbol: "C", "Bbmaj7", "F#m7b5", "C/E" (slash = required bass). */
  symbol?: string;
  /** Required pitch classes, e.g. from chordl-core's resolver. Overrides the symbol's. */
  pitchClasses?: number[];
  /** Pitch classes that may be absent without penalty (default: the symbol's, e.g. the 5th of a 7th chord). */
  optional?: number[];
  /** Root pitch class or name, when only pitch classes are given (for spelling). */
  root?: number | string;
  /** Display name when no symbol is given. */
  name?: string;
  /** Required lowest note (pitch class or name): an inversion or slash chord. */
  bass?: number | string;
  /**
   * The voicing as MIDI notes, lowest first. Its lowest note becomes the bass
   * constraint when `bass` is not given. Octaves and hand split are reported
   * but not enforced (see DESIGN.md, open questions).
   */
  notes?: number[];
  /** MIDI split point between the hands (notes below = left hand). Informational. */
  split?: number;
}

export type ExpectedChordInput = string | ExpectedChordSpec;

export type ExpectedStatus = "listening" | "partial" | "matched" | "mismatch";
export type PlayMode = "block" | "broken" | "single-notes" | "mixed";
export type Agreement = "agree" | "pitch-only" | "id-only" | "disagree";

export interface HeardNote {
  /** Spelled name with octave when known: "Eb4". Without octave: "Eb". */
  name: string;
  pc: number;
  midi?: number;
  /** Spelled pitch class, matching the expected chord's spelling: "Eb", not "D#". */
  spelled: string;
  /** 0..100 */
  confidence: number;
  /** ms since the attempt started (accumulated lists only). */
  firstAt?: number;
  /** Frames heard in the window (accumulated lists only). */
  frames?: number;
}

export interface HeardPitchClass {
  pc: number;
  name: string;
  /** 0..100: evidence that this pitch class was really played. */
  confidence: number;
  /** ms since the attempt started. */
  firstAt: number;
  frames: number;
  /** Required / optional chord tone, or a non-chord tone. */
  role: "required" | "optional" | "extra";
}

export interface DetectedChord {
  symbol: string;
  root: number;
  /** Quality id (chordSymbol CHORD_QUALITIES id). */
  quality: string;
  /** 0..100 */
  confidence: number;
  pitchClasses: number[];
  /** Next best readings (distinct pitch sets). */
  alternatives: Array<{ symbol: string; confidence: number }>;
}

export interface ExpectedChordResult {
  /** Frame time, ms. */
  t: number;
  status: ExpectedStatus;
  /** 0..100: is this the expected chord. */
  matchConfidence: number;
  /** The same as a 0..1 score. */
  confidence: number;
  /** How it was played (argmax of `style`, refined: broken vs single-notes, mixed in between). Null before any chord tone. */
  mode: PlayMode | null;
  /**
   * 0..100 each, summing to 100 (both 0 before anything is heard): the share
   * of heard tones that started within blockSpreadMs of the first one. One
   * tone so far reads as broken.
   */
  style: { block: number; broken: number };
  /** Notes heard in this frame. */
  notes: HeardNote[];
  /** Notes heard over the attempt window. */
  heardNotes: HeardNote[];
  /** Pitch-class evidence over the attempt window. */
  heard: HeardPitchClass[];
  missing: number[];
  missingNames: string[];
  extra: number[];
  extraNames: string[];
  /** Lowest sustained note over the window. */
  bass?: { pc: number; name: string; midi?: number };
  /** Only when the expectation has a bass. */
  inversionMatch?: boolean;
  /** The chord-ID detector's view of the expected chord. */
  chordId: {
    /** Open-ended best reading (window chroma). */
    best: string | null;
    /** 1 = top (ties count as top). */
    expectedRank: number;
    /** Expected score minus the best other pitch set's (window chroma). */
    margin: number;
    /** Expected harmonic-template score, 0..1 (window chroma). */
    score: number;
    /** The best reading has exactly the expected pitch classes (C6 vs Am7). */
    sameNotes: boolean;
  };
  /** What chord ID hears, independent of the expectation (current frame; null when it hears a note or dyad). */
  detectedChord: DetectedChord | null;
  agreement: Agreement;
  /** Human-readable notes: disagreements, hints. */
  messages: string[];
  /** The app's own playback is suppressing detection. */
  suppressed: boolean;
  /** ms since the attempt started (0 when no attempt). */
  elapsedMs: number;
  /** Set once matched in this attempt. */
  timeToMatchMs?: number;
}

export interface ExpectedChordOptions {
  /** Attempt window from the first onset, ms. Evidence older than this slides out. Default 4000. */
  windowMs?: number;
  /** Silence this long ends the attempt (and re-arms onMatch). Default 1000 ms. */
  silenceResetMs?: number;
  /** Chord-ID: expected harmonic-template score needed. Default 0.88. */
  threshold?: number;
  /** Chord-ID: the expected set may trail the best other set by this much. Default 0.02. */
  margin?: number;
  /** Block: frames in a row with every required tone present. Default 3. */
  sustainFrames?: number;
  /** Broken: frames each required tone must be heard within the window. Default 2. */
  toneFrames?: number;
  /** A pitch class counts in a frame at this salience (0..1, relative to the frame's strongest note). Default 0.2. */
  minToneSalience?: number;
  /** A non-chord tone is "extra" when its evidence reaches this fraction of the weakest required tone's... see DESIGN.md. Default 0.5. */
  extraRatio?: number;
  /** Required tones heard within this spread count as struck together. Default 100 ms. */
  blockSpreadMs?: number;
  /** Require the bass when the expectation has one. Default true. */
  requireBass?: boolean;
  /** Accept when pitch detection matches but chord ID does not agree. Default true. */
  acceptPitchOnly?: boolean;
  /** Ignore detection while this is true (the app's own audio), plus `playbackTailMs`. */
  suppressWhile?: () => boolean;
  /** Default 350 ms. */
  playbackTailMs?: number;
  /** Frame analysis options for the built-in analyzer (processSpectrum / processPcm). */
  analysis?: FrameAnalyzerOptions;
  /** PCM front-end: frame hop (default 66.7 ms), fftSize (8192), smoothing (0.5). */
  pcm?: { hopMs?: number; fftSize?: number; smoothing?: number };
  /** Fired once per attempt, on the frame the chord matches. */
  onMatch?: (result: ExpectedChordResult) => void;
  /** Fired with every result. */
  onUpdate?: (result: ExpectedChordResult) => void;
}

export const EXPECTED_CHORD_DEFAULTS = {
  windowMs: 4000,
  silenceResetMs: 1000,
  threshold: 0.88,
  margin: 0.02,
  sustainFrames: 3,
  toneFrames: 2,
  minToneSalience: 0.2,
  extraRatio: 0.5,
  blockSpreadMs: 100,
  requireBass: true,
  acceptPitchOnly: true,
  playbackTailMs: 350,
} as const;

// ---------------------------------------------------------------- internals

interface Target {
  label: string;
  parsed: ParsedChord | null;
  root: number | null;
  rootName?: string;
  required: number[];
  optional: number[];
  all: number[];
  bass: number | null;
  /** Acceptable pitch-set keys (required ⊆ S ⊆ required ∪ optional). */
  keys: Set<string>;
  vecs: Float64Array[];
}

interface FrameRec {
  t: number;
  /** Raw per-frame pitch classes (salience >= minToneSalience). */
  pcs: Map<number, number>; // pc -> salience
  /** Pitch classes confirmed by a run of >= toneFrames consecutive frames. */
  conf: Map<number, number>;
  confNotes: Map<number, number>; // midi -> salience
  notes: Array<{ midi: number; pc: number; salience: number }>;
  chroma: number[];
  idOk: boolean;
  pitchOk: boolean;
  onset: boolean;
}

const mod12 = (n: number) => ((n % 12) + 12) % 12;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const pct = (x: number) => Math.round(100 * clamp01(x));

function toPc(v: number | string | undefined): number | null {
  if (v === undefined) return null;
  if (typeof v === "number") return mod12(v);
  return noteNameToPitchClass(v);
}

function subsets<T>(xs: T[]): T[][] {
  const out: T[][] = [[]];
  for (const x of xs) for (const s of [...out]) out.push([...s, x]);
  return out;
}

function buildTarget(input: ExpectedChordInput): Target {
  const spec: ExpectedChordSpec = typeof input === "string" ? { symbol: input } : input;
  const parsed = spec.symbol ? parseChordSymbol(spec.symbol) : null;
  if (spec.symbol && !parsed && !spec.pitchClasses) throw new Error(`Unknown chord symbol: ${spec.symbol}`);
  const required = [...new Set((spec.pitchClasses ?? parsed?.required ?? []).map(mod12))];
  const optional = [...new Set((spec.optional ?? (spec.pitchClasses ? [] : parsed?.optional ?? [])).map(mod12))]
    .filter((p) => !required.includes(p));
  if (!required.length) throw new Error("An expected chord needs a symbol or pitch classes");
  const root = parsed?.root ?? toPc(spec.root) ?? required[0];
  const rootName = parsed?.rootName ?? (typeof spec.root === "string" ? spec.root : undefined);
  let bass = toPc(spec.bass) ?? parsed?.bass ?? null;
  if (bass == null && spec.notes?.length) bass = mod12(Math.min(...spec.notes));
  const keys = new Set<string>();
  const vecs: Float64Array[] = [];
  for (const s of subsets(optional)) {
    const set = [...required, ...s];
    keys.add(setKey(set));
    vecs.push(harmonicTemplate(set));
  }
  return {
    label: spec.symbol ?? spec.name ?? required.map((p) => spellPitchClass(p)).join(" "),
    parsed, root, rootName, required, optional, all: [...required, ...optional], bass, keys, vecs,
  };
}

interface IdScore {
  score: number;
  margin: number;
  rank: number;
  best: VocabEntry | null;
  bestScore: number;
  ranked: Array<{ e: VocabEntry; s: number }>;
}

function scoreId(chroma: ArrayLike<number>, target: Target): IdScore {
  let score = 0;
  for (const v of target.vecs) score = Math.max(score, cosine(chroma, v));
  let other = 0;
  let rank = 1;
  const ranked: Array<{ e: VocabEntry; s: number }> = [];
  for (const e of vocabulary()) {
    const s = cosine(chroma, e.vec);
    ranked.push({ e, s });
    if (target.keys.has(e.key)) continue;
    if (s > other) other = s;
    if (s > score + 1e-9) rank++;
  }
  ranked.sort((a, b) => b.s - a.s);
  return { score, margin: score - other, rank, best: ranked[0]?.e ?? null, bestScore: ranked[0]?.s ?? 0, ranked };
}

// ---------------------------------------------------------------- the detector

export class ExpectedChordDetector {
  private target: Target;
  private readonly o: Required<Omit<ExpectedChordOptions, "suppressWhile" | "analysis" | "pcm" | "onMatch" | "onUpdate">> &
    Pick<ExpectedChordOptions, "onMatch" | "onUpdate" | "pcm">;
  private readonly analyzer: FrameAnalyzer;
  private readonly gate: PlaybackGate;
  private pcm: PcmAnalyzer | null = null;
  private clockMs = 0;

  // attempt state
  private recs: FrameRec[] = [];
  private attemptStart: number | null = null;
  private silentSince: number | null = null;
  private matchedAt: number | null = null;
  private matchFired = false;
  private run = 0; // consecutive frames with pitchOk && (idOk or acceptPitchOnly)
  private runAgree = 0;
  private firstAt = new Map<number, number>();
  private pcRun = new Map<number, number>();
  private stickyExtra = new Set<number>();
  private midiRun = new Map<number, number>();
  private lastResult: ExpectedChordResult | null = null;

  constructor(expected: ExpectedChordInput, options: ExpectedChordOptions = {}) {
    this.target = buildTarget(expected);
    const D = EXPECTED_CHORD_DEFAULTS;
    this.o = {
      windowMs: options.windowMs ?? D.windowMs,
      silenceResetMs: options.silenceResetMs ?? D.silenceResetMs,
      threshold: options.threshold ?? D.threshold,
      margin: options.margin ?? D.margin,
      sustainFrames: options.sustainFrames ?? D.sustainFrames,
      toneFrames: options.toneFrames ?? D.toneFrames,
      minToneSalience: options.minToneSalience ?? D.minToneSalience,
      extraRatio: options.extraRatio ?? D.extraRatio,
      blockSpreadMs: options.blockSpreadMs ?? D.blockSpreadMs,
      requireBass: options.requireBass ?? D.requireBass,
      acceptPitchOnly: options.acceptPitchOnly ?? D.acceptPitchOnly,
      playbackTailMs: options.playbackTailMs ?? D.playbackTailMs,
      onMatch: options.onMatch,
      onUpdate: options.onUpdate,
      pcm: options.pcm,
    };
    this.analyzer = new FrameAnalyzer(options.analysis);
    this.gate = new PlaybackGate({
      suppressWhile: options.suppressWhile,
      tailMs: this.o.playbackTailMs,
      now: () => this.clockMs,
    });
  }

  /** Change the expected chord; starts a new attempt. */
  setExpected(expected: ExpectedChordInput): void {
    this.target = buildTarget(expected);
    this.reset();
  }

  /** Forget the current attempt (re-arms onMatch). Keeps the tuning estimate. */
  reset(): void {
    this.recs = [];
    this.attemptStart = null;
    this.silentSince = null;
    this.matchedAt = null;
    this.matchFired = false;
    this.run = 0;
    this.runAgree = 0;
    this.firstAt.clear();
    this.pcRun.clear();
    this.midiRun.clear();
    this.stickyExtra.clear();
  }

  /** Mark the app's own playback active / stopped. */
  setPlaybackActive(active: boolean): void {
    this.gate.setActive(active);
  }

  /** The latest result. */
  get result(): ExpectedChordResult | null {
    return this.lastResult;
  }

  /** Feed one AnalyserNode-style frame (dB spectrum, optional time-domain block). */
  processSpectrum(spectrumDb: Float32Array, sampleRate: number, fftSize: number, tMs: number, timeDomain?: Float32Array): ExpectedChordResult {
    this.clockMs = tMs;
    const analysis = this.analyzer.analyze({ spectrumDb, sampleRate, fftSize, t: tMs, timeDomain, suppressed: this.gate.suppressed() });
    return this.update(analysis);
  }

  /** Feed raw PCM (any chunk size); returns one result per analysis frame. */
  processPcm(samples: Float32Array, sampleRate: number): ExpectedChordResult[] {
    if (!this.pcm || this.pcm.sampleRate !== sampleRate) {
      this.pcm = new PcmAnalyzer({ sampleRate, fftSize: this.o.pcm?.fftSize, hopMs: this.o.pcm?.hopMs, smoothing: this.o.pcm?.smoothing });
    }
    const out: ExpectedChordResult[] = [];
    this.pcm.push(samples, (f) => {
      out.push(this.processSpectrum(f.spectrumDb, f.sampleRate, f.fftSize, f.t, f.timeDomain));
    });
    return out;
  }

  /**
   * Feed a frame analysis (from ChordListener's onFrame, or your own
   * FrameAnalyzer). Frames marked `suppressed` (or suppressed by this
   * detector's own playback gate) are ignored.
   */
  update(a: FrameAnalysis): ExpectedChordResult {
    this.clockMs = a.t;
    const suppressed = a.suppressed || this.gate.suppressed();
    const quiet = suppressed || a.silent;
    if (quiet) {
      if (this.silentSince == null) this.silentSince = a.t;
      if (this.attemptStart != null && (suppressed || a.t - this.silentSince >= this.o.silenceResetMs)) this.reset();
      this.run = 0;
      this.runAgree = 0;
      return this.emit(this.buildResult(a.t, null, suppressed));
    }
    this.silentSince = null;
    // An attempt starts at an onset; sound that was already ringing (e.g. the
    // tail of the app's own playback) does not start one.
    if (this.attemptStart == null) {
      if (!a.onset) return this.emit(this.buildResult(a.t, null, false));
      this.attemptStart = a.t;
    }

    const o = this.o;
    const pcs = new Map<number, number>();
    for (const n of a.pitches.notes) {
      if (n.salience < o.minToneSalience) continue;
      pcs.set(n.pc, Math.max(pcs.get(n.pc) ?? 0, n.salience));
    }
    const frameId = scoreId(a.chroma, this.target);
    const idOk = frameId.score >= o.threshold && frameId.margin >= -o.margin;
    const hasAll = this.target.required.every((p) => pcs.has(p));
    const strongExtra = [...pcs.entries()].some(([p, s]) => !this.target.all.includes(p) && s >= o.extraRatio);
    const bassOk = this.bassOk(a.pitches.bass?.pc ?? null);
    const pitchOk = hasAll && !strongExtra && bassOk;

    const rec: FrameRec = {
      t: a.t, pcs, chroma: a.chroma, idOk, pitchOk, onset: a.onset, conf: new Map(), confNotes: new Map(),
      notes: a.pitches.notes.filter((n) => n.salience >= o.minToneSalience).map((n) => ({ midi: n.midi, pc: n.pc, salience: n.salience })),
    };
    this.recs.push(rec);
    while (this.recs.length && this.recs[0].t < a.t - o.windowMs) this.recs.shift();
    this.confirmRuns(rec);

    this.run = pitchOk ? this.run + 1 : 0;
    this.runAgree = pitchOk && idOk ? this.runAgree + 1 : 0;

    return this.emit(this.buildResult(a.t, frameId, false, a));
  }

  /**
   * A pitch class (or note) counts as heard only in runs of >= toneFrames
   * consecutive frames, so one-frame artefacts (the onset frame's half-filled
   * window, hammer noise) never count. Confirmation is retroactive to the
   * start of the run, which is also the tone's `firstAt`.
   */
  private confirmRuns(rec: FrameRec): void {
    const need = Math.max(1, this.o.toneFrames);
    const step = <K>(runs: Map<K, number>, present: Map<K, number>, set: (r: FrameRec, k: K) => void, onFirst?: (k: K, t: number) => void) => {
      for (const k of [...runs.keys()]) if (!present.has(k)) runs.delete(k);
      for (const k of present.keys()) {
        const run = (runs.get(k) ?? 0) + 1;
        runs.set(k, run);
        if (run < need) continue;
        const from = run === need ? this.recs.length - need : this.recs.length - 1;
        for (let i = Math.max(0, from); i < this.recs.length; i++) set(this.recs[i], k);
        if (run === need) onFirst?.(k, this.recs[Math.max(0, from)].t);
      }
    };
    const notes = new Map(rec.notes.map((n) => [n.midi, n.salience] as [number, number]));
    step(this.pcRun, rec.pcs, (r, p) => { const s = r.pcs.get(p); if (s != null) r.conf.set(p, s); },
      (p, t) => { if (!this.firstAt.has(p)) this.firstAt.set(p, t); });
    step(this.midiRun, notes, (r, m) => { const n = r.notes.find((x) => x.midi === m); if (n) r.confNotes.set(m, n.salience); });
  }

  private bassOk(bassPc: number | null): boolean {
    if (this.target.bass == null || !this.o.requireBass) return true;
    return bassPc === this.target.bass;
  }

  private emit(r: ExpectedChordResult): ExpectedChordResult {
    this.lastResult = r;
    this.o.onUpdate?.(r);
    if (r.status === "matched" && !this.matchFired) {
      this.matchFired = true;
      this.o.onMatch?.(r);
    }
    return r;
  }

  private spell(pc: number): string {
    const t = this.target;
    if (t.parsed) return spellInChord(pc, t.parsed);
    if (t.root != null) return spellPitchClass(pc, { root: t.root, rootName: t.rootName });
    return spellPitchClass(pc);
  }

  private noteName(midi: number, pc: number): string {
    const spelled = this.spell(pc);
    let octave = Math.floor(midi / 12) - 1;
    if (/^Cb/.test(spelled)) octave += 1;
    if (/^B#/.test(spelled)) octave -= 1;
    return `${spelled}${octave}`;
  }

  private chordName(root: number, suffix: string): string {
    const t = this.target;
    const rootName = t.root === root && t.rootName ? t.rootName : this.spell(root);
    return rootName + suffix;
  }

  private detected(id: IdScore, bassPc: number | null): DetectedChord | null {
    const top = id.ranked[0];
    if (!top || top.e.chords.length === 0 || top.e.kind === "note") return null;
    const name = (e: VocabEntry) => {
      const c = e.chords.find((x) => x.root === bassPc) ?? e.chords.find((x) => x.root === this.target.root && this.target.keys.has(e.key)) ?? e.chords[0];
      return { c, symbol: this.chordName(c.root, c.quality.suffix) };
    };
    const { c, symbol } = name(top.e);
    const alternatives: DetectedChord["alternatives"] = [];
    for (const r of id.ranked.slice(1)) {
      if (alternatives.length >= 3) break;
      if (!r.e.chords.length) continue;
      alternatives.push({ symbol: name(r.e).symbol, confidence: pct(r.s) });
    }
    return { symbol, root: c.root, quality: c.quality.id, confidence: pct(top.s), pitchClasses: top.e.pcs, alternatives };
  }

  private buildResult(t: number, frameId: IdScore | null, suppressed: boolean, a?: FrameAnalysis): ExpectedChordResult {
    const o = this.o;
    const T = this.target;
    const recs = this.recs;
    const start = this.attemptStart;

    // ---- pitch evidence over the window
    const frames = new Map<number, number>();
    const sal = new Map<number, number>();
    const noteEv = new Map<number, { frames: number; sal: number; first: number }>();
    const integrated = new Array(12).fill(0);
    for (const r of recs) {
      for (const [p, s] of r.conf) { frames.set(p, (frames.get(p) ?? 0) + 1); sal.set(p, (sal.get(p) ?? 0) + s); }
      for (const [m, s] of r.confNotes) {
        const e = noteEv.get(m) ?? { frames: 0, sal: 0, first: r.t };
        e.frames++; e.sal += s;
        noteEv.set(m, e);
      }
      for (let i = 0; i < 12; i++) integrated[i] += r.chroma[i];
    }
    const heardOk = (p: number) => (frames.get(p) ?? 0) >= o.toneFrames;
    const reqEv = T.required.map((p) => sal.get(p) ?? 0);
    // A non-chord tone is "extra" when its evidence reaches extraRatio of the
    // weakest heard required tone (but at least half the mean required tone).
    const heardReq = reqEv.filter((x) => x > 0);
    const meanReq = reqEv.reduce((x, y) => x + y, 0) / Math.max(1, reqEv.length);
    const extraRef = heardReq.length ? Math.max(Math.min(...heardReq), 0.5 * meanReq) : 0;
    const missing = T.required.filter((p) => !heardOk(p));
    // Once a wrong note has been established it stays wrong for the attempt,
    // even as its evidence is diluted by the chord tones ringing on.
    // Clear wrong notes (>= 3 frames, mean salience >= 0.3) stick; weaker ones
    // (often an unexplained partial while a bass note resolves) count only
    // while they qualify.
    const current = [...frames.keys()].filter((p) =>
      !T.all.includes(p) && heardOk(p) && (sal.get(p) ?? 0) >= o.extraRatio * Math.max(extraRef, 1e-9));
    for (const p of current) {
      const f = frames.get(p) ?? 0;
      if (f >= 3 && (sal.get(p) ?? 0) / f >= 0.3) this.stickyExtra.add(p);
    }
    const extra = [...new Set([...current, ...this.stickyExtra])].sort((x, y) => x - y);
    // A non-chord tone heard in this frame but not yet confirmed: wait a frame
    // before matching (an added 7th often enters a frame after the triad).
    const pendingExtra = !!a && [...a.pitches.notes].some((n) => n.salience >= o.minToneSalience && !T.all.includes(n.pc));

    // ---- bass over the window: lowest sustained note
    let bassMidi: number | null = null;
    for (const [m, e] of noteEv) {
      if (e.frames >= o.toneFrames && e.sal / e.frames >= 0.2 && (bassMidi == null || m < bassMidi)) bassMidi = m;
    }
    const bassPc = bassMidi != null ? mod12(bassMidi) : null;
    const inversionMatch = T.bass != null ? bassPc === T.bass : undefined;
    const bassOk = T.bass == null || !o.requireBass || inversionMatch === true;

    // ---- chord ID over the window (integrated chroma) and this frame
    const winId = recs.length ? scoreId(integrated, T) : null;
    const winIdOk = !!winId && winId.score >= o.threshold && winId.margin >= -o.margin;
    const blockIdOk = this.runAgree >= o.sustainFrames;
    const idOk = winIdOk || blockIdOk;

    // ---- pitch decision
    const pitchOkWindow = missing.length === 0 && extra.length === 0 && bassOk && recs.length > 0;
    const pitchOkBlock = this.run >= o.sustainFrames && extra.length === 0;
    const pitchOk = pitchOkWindow || pitchOkBlock;
    const agreement: Agreement = pitchOk && idOk ? "agree" : pitchOk ? "pitch-only" : idOk ? "id-only" : "disagree";

    // ---- style: struck together vs broken, over every confirmed tone heard
    // (chord tones and wrong notes alike: an Am played for C is still a block)
    const firsts = [...this.firstAt.values()];
    let blockFrac = 0;
    if (firsts.length >= 2) {
      const t0 = Math.min(...firsts);
      blockFrac = firsts.filter((x) => x - t0 <= o.blockSpreadMs).length / firsts.length;
    } else if (firsts.length === 1) {
      blockFrac = T.required.length <= 1 ? 1 : 0;
    }
    const style = firsts.length ? { block: pct(blockFrac), broken: 100 - pct(blockFrac) } : { block: 0, broken: 0 };
    let mode: PlayMode | null = null;
    if (firsts.length) {
      if (style.block >= 60) mode = "block";
      else if (style.block > 40) mode = "mixed";
      else {
        // one at a time: chord tones rarely sounded together before all were heard
        const chordFrames = recs.filter((r) => T.all.some((p) => r.pcs.has(p)));
        const overlap = chordFrames.filter((r) => T.all.filter((p) => r.pcs.has(p)).length >= 2).length;
        mode = chordFrames.length && overlap / chordFrames.length < 0.35 ? "single-notes" : "broken";
      }
    }

    // ---- decision
    const matchedNow = start != null && !pendingExtra && pitchOk && (idOk || o.acceptPitchOnly);
    if (matchedNow && this.matchedAt == null) this.matchedAt = t;
    const matched = this.matchedAt != null;

    // ---- confidence (DESIGN.md)
    const coverage = T.required.length
      ? T.required.reduce((s, p) => s + Math.min(1, (frames.get(p) ?? 0) / o.toneFrames), 0) / T.required.length
      : 0;
    const worstExtra = extra.reduce((m, p) => Math.max(m, (sal.get(p) ?? 0) / Math.max(meanReq, 1e-9)), 0);
    const purity = 1 - clamp01(worstExtra);
    const P = coverage * purity * (bassOk ? 1 : 0.5);
    const idBest = blockIdOk && frameId ? frameId : winId;
    const I = idBest ? clamp01((idBest.score - 0.7) / 0.3) * clamp01(0.5 + idBest.margin / 0.1) : 0;
    const confidence = recs.length
      ? clamp01(0.5 * P + 0.5 * I + (agreement === "agree" ? 0.15 : agreement === "disagree" ? -0.15 : 0))
      : 0;

    // ---- status
    let status: ExpectedStatus = "listening";
    if (matched) status = "matched";
    else if (recs.length) {
      const anyTone = T.all.some((p) => (frames.get(p) ?? 0) > 0);
      const wrongBass = T.bass != null && o.requireBass && bassPc != null && bassPc !== T.bass && missing.length === 0;
      if (extra.length || wrongBass) status = "mismatch";
      else if (anyTone) status = "partial";
    }

    // ---- display
    const spelled = (p: number) => this.spell(p);
    const notes: HeardNote[] = (a?.pitches.notes ?? [])
      .filter((n) => n.salience >= o.minToneSalience)
      .map((n) => ({ name: this.noteName(n.midi, n.pc), pc: n.pc, midi: n.midi, spelled: spelled(n.pc), confidence: pct(n.salience) }));
    const heardNotes: HeardNote[] = [...noteEv.entries()]
      .filter(([, e]) => e.frames >= o.toneFrames)
      .sort((x, y) => x[0] - y[0])
      .map(([m, e]) => ({
        name: this.noteName(m, mod12(m)), pc: mod12(m), midi: m, spelled: spelled(mod12(m)),
        confidence: pct(Math.min(1, e.frames / (o.toneFrames * 2)) * (e.sal / e.frames)),
        firstAt: start != null ? Math.max(0, Math.round(e.first - start)) : 0, frames: e.frames,
      }));
    const heard: HeardPitchClass[] = [...frames.keys()]
      .filter((p) => heardOk(p))
      .map((p) => ({
        pc: p, name: spelled(p),
        confidence: pct(Math.min(1, (frames.get(p) ?? 0) / (o.toneFrames * 2)) * ((sal.get(p) ?? 0) / (frames.get(p) ?? 1))),
        firstAt: start != null ? Math.max(0, Math.round((this.firstAt.get(p) ?? start) - start)) : 0,
        frames: frames.get(p) ?? 0,
        role: (T.required.includes(p) ? "required" : T.optional.includes(p) ? "optional" : "extra") as HeardPitchClass["role"],
      }))
      .sort((x, y) => x.firstAt - y.firstAt || x.pc - y.pc);

    const bestName = winId?.best?.chords.length
      ? this.chordName((winId.best.chords.find((c) => c.root === bassPc) ?? winId.best.chords[0]).root,
        (winId.best.chords.find((c) => c.root === bassPc) ?? winId.best.chords[0]).quality.suffix)
      : null;
    const sameNotes = !!winId?.best && T.keys.has(winId.best.key);
    const messages: string[] = [];
    if (sameNotes && bestName && T.parsed && bestName !== T.label && winId!.best!.chords.length > 1) {
      messages.push(`Chord ID names this ${bestName}: the same notes as ${T.label}, accepted as ${T.label}.`);
    }
    if (pitchOk && !idOk) messages.push("The notes match; chord ID did not confirm it (accepted on pitch evidence).");
    if (idOk && !pitchOk && missing.length) messages.push(`Chord ID hears ${T.label}, but ${missing.map(spelled).join(", ")} was not clearly heard.`);
    if (missing.length && recs.length) messages.push(`Missing: ${missing.map(spelled).join(", ")}.`);
    if (extra.length) messages.push(`Not in the chord: ${extra.map(spelled).join(", ")}.`);
    if (inversionMatch === false && bassPc != null) messages.push(`Bass is ${spelled(bassPc)}; expected ${spelled(T.bass!)}.`);

    return {
      t,
      status,
      matchConfidence: pct(confidence),
      confidence,
      mode,
      style,
      notes,
      heardNotes,
      heard,
      missing,
      missingNames: missing.map(spelled),
      extra,
      extraNames: extra.map(spelled),
      bass: bassPc != null ? { pc: bassPc, name: spelled(bassPc), midi: bassMidi ?? undefined } : undefined,
      inversionMatch,
      chordId: {
        best: bestName,
        expectedRank: winId?.rank ?? 0,
        margin: winId?.margin ?? 0,
        score: winId?.score ?? 0,
        sameNotes,
      },
      detectedChord: frameId ? this.detected(frameId, a?.pitches.bass?.pc ?? null) : null,
      agreement,
      messages,
      suppressed,
      elapsedMs: start != null ? Math.round(t - start) : 0,
      timeToMatchMs: this.matchedAt != null && start != null ? Math.round(this.matchedAt - start) : undefined,
    };
  }
}
