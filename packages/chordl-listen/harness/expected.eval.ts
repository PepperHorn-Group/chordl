/**
 * Expected-chord mode harness: TAR / FAR per playing style, before vs after.
 *
 *   pnpm --filter @pepperhorn/chordl-listen eval                       (both harnesses)
 *   EVAL_ONLY=expected pnpm --filter @pepperhorn/chordl-listen eval    (this one)
 *   EVAL_QUICK=1 ...                                                   (fewer roots)
 *
 * Every case is synthesised (see synth.ts), framed exactly like an
 * AnalyserNode at fftSize 8192, smoothing 0.5, one frame per 66.7 ms, and fed
 * to three deciders:
 *
 *  - after:  ExpectedChordDetector (the shipped defaults)
 *  - before (open-ended): the pre-review listener (bin chroma, 13 templates,
 *    sharp roots, the old stabiliser) and an exact string match against the
 *    expected chord in detector vocabulary — what an unlock built on
 *    ListenOverlay / sequenceFromChords would have done.
 *  - before (review rule): REVIEW.md's recommended expected rule (harmonic
 *    templates, target within 0.02 of the best other set, θ 0.88, 3 frames)
 *    on the pre-review bin chroma.
 */
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { ExpectedChordDetector } from "../src/expected/expectedChord.js";
import type { ExpectedChordInput, ExpectedChordResult } from "../src/expected/expectedChord.js";
import { cosine, harmonicTemplate, setKey, vocabulary } from "../src/expected/vocabulary.js";
import { PcmAnalyzer } from "../src/dsp/pcmAnalyzer.js";
import { pitchClassName } from "../src/resolve/chordSymbol.js";
import { QUALITIES, closeVoicing, explodedVoicing, guitarVoicing, rootMidi } from "./chords.js";
import type { Quality, Register } from "./chords.js";
import { addHum, addNoise, addRoom, normalise, renderNotes, rng } from "./synth.js";
import type { NoteSpec, Timbre } from "./synth.js";
import { LegacyStabilizer, detectorSymbol, legacyChroma, legacyTop } from "./legacy.js";

const QUICK = !!process.env.EVAL_QUICK;
const SKIP = process.env.EVAL_ONLY && process.env.EVAL_ONLY !== "expected";
const SR = 48000;
const ONSET = 0.4;
const ROOTS = QUICK ? [0, 3, 7, 10] : [...Array(12).keys()];

type Kind = "genuine" | "impostor" | "ambiguous";
type Played = "block" | "broken" | "single-notes";

interface ECase {
  group: string;
  kind: Kind;
  expected: ExpectedChordInput;
  expRoot: number;
  expSuffix: string;
  expPcs: number[];
  notes: NoteSpec[];
  timbre: Timbre;
  /** Damper after this many seconds per note (one-at-a-time playing). */
  damp?: number;
  duration: number;
  played: Played | "none";
  snrDb: number;
  room: boolean;
  /** App playback active over [from, to] seconds. */
  playback?: [number, number];
  /** Extra noise-only signal instead of notes. */
  noise?: (x: Float32Array) => void;
}

const Q = (id: string) => QUALITIES.find((q) => q.id === id)!;
const pcsOf = (q: Quality, r: number) => [...new Set(q.offsets.map((o) => (r + o) % 12))];
const sym = (r: number, suffix: string) => pitchClassName(r, "pop") + suffix;
const blockNotes = (midis: number[], cents = 0): NoteSpec[] => midis.map((midi) => ({ midi, onset: ONSET, cents }));
const seqNotes = (midis: number[], step: number, cents = 0): NoteSpec[] => midis.map((midi, i) => ({ midi, onset: ONSET + i * step, cents }));
function shuffle<T>(xs: T[], seed: number): T[] {
  const r = rng(seed);
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  if (a.every((x, i) => x === xs[i]) && a.length > 1) [a[0], a[1]] = [a[1], a[0]];
  return a;
}
function playable(notes: number[], q: Quality, root: number): boolean {
  const have = new Set(notes.map((n) => n % 12));
  return q.offsets.every((o) => o % 12 === 7 || have.has((root + o) % 12));
}

function genuine(group: string, r: number, q: Quality, notes: NoteSpec[], timbre: Timbre, played: Played, extra: Partial<ECase> = {}): ECase {
  return { group, kind: "genuine", expected: sym(r, q.id), expRoot: r, expSuffix: q.id, expPcs: pcsOf(q, r), notes, timbre,
    duration: 2.4, played, snrDb: 30, room: false, ...extra };
}
function impostor(group: string, r: number, expSuffix: string, expPcs: number[], notes: NoteSpec[], timbre: Timbre, played: Played | "none", extra: Partial<ECase> = {}): ECase {
  return { group, kind: "impostor", expected: sym(r, expSuffix), expRoot: r, expSuffix, expPcs, notes, timbre,
    duration: 2.4, played, snrDb: 30, room: false, ...extra };
}

function buildCases(): ECase[] {
  const cs: ECase[] = [];
  const blockQ = QUALITIES.filter((q) => q.id !== "9");
  const brokenQ = ["", "m", "7", "maj7", "m7", "sus4", "dim"].map(Q);
  for (const r of ROOTS) {
    // ---------------- genuine: block
    for (const q of blockQ) {
      cs.push(genuine("block: piano mid root", r, q, blockNotes(closeVoicing(r, q, 0, "mid")), "piano", "block"));
      cs.push(genuine("block: piano mid 1st inv", r, q, blockNotes(closeVoicing(r, q, 1, "mid")), "piano", "block"));
      cs.push(genuine("block: piano high root", r, q, blockNotes(closeVoicing(r, q, 0, "high")), "piano", "block"));
      const gv = guitarVoicing(r, q, "E");
      if (playable(gv, q, r)) cs.push(genuine("block: guitar E shape", r, q, gv.map((m, i) => ({ midi: m, onset: ONSET + i * 0.012 })), "guitar", "block"));
    }
    for (const q of ["", "m", "7", "maj7", "m7", "6", "sus2"].map(Q)) {
      cs.push(genuine("low register: piano close root", r, q, blockNotes(closeVoicing(r, q, 0, "low")), "piano", "block"));
    }
    for (const q of ["", "m", "sus2", "sus4", "dim", "aug"].map(Q)) {
      cs.push(genuine("low register: exploded triad", r, q, blockNotes(explodedVoicing(r, q)), "piano", "block"));
    }
    for (const q of ["", "m", "7", "m7"].map(Q)) {
      cs.push(genuine("block: 10 dB SNR + room", r, q, blockNotes(closeVoicing(r, q, 0, "mid")), "piano", "block", { snrDb: 10, room: true }));
    }
    // ---------------- genuine: broken
    for (const q of brokenQ) {
      const v = closeVoicing(r, q, 0, "mid");
      cs.push(genuine("arpeggio up (piano, 250 ms, ringing)", r, q, seqNotes(v, 0.25), "piano", "broken", { duration: 3 }));
      cs.push(genuine("arpeggio down (piano, 250 ms, ringing)", r, q, seqNotes([...v].reverse(), 0.25), "piano", "broken", { duration: 3 }));
      cs.push(genuine("broken: random order, 150 ms gaps", r, q, seqNotes(shuffle(v, 31 * r + q.offsets.length), 0.5), "piano", "broken", { damp: 0.35, duration: 3.6 }));
      cs.push(genuine("one note at a time, slowly (700 ms)", r, q, seqNotes(v, 0.7), "piano", "single-notes", { damp: 0.5, duration: 4 }));
      const gv = guitarVoicing(r, q, "E");
      if (playable(gv, q, r)) cs.push(genuine("arpeggio up (guitar, 180 ms, ringing)", r, q, seqNotes(gv, 0.18), "guitar", "broken", { duration: 3 }));
    }
    // ---------------- genuine: detuned
    for (const cents of [-40, -20, 20, 40]) {
      for (const q of ["", "m", "7", "m7"].map(Q)) {
        const gv = guitarVoicing(r, q, "E");
        if (playable(gv, q, r)) cs.push(genuine(`detuned ${cents > 0 ? "+" : ""}${cents} c (guitar block)`, r, q, gv.map((m, i) => ({ midi: m, onset: ONSET + i * 0.012, cents })), "guitar", "block"));
        cs.push(genuine(`detuned ${cents > 0 ? "+" : ""}${cents} c (piano arpeggio)`, r, q, seqNotes(closeVoicing(r, q, 0, "mid"), 0.25, cents), "piano", "broken", { duration: 3 }));
      }
    }
    // ---------------- genuine: inversion target, and the user playing after the app's playback
    {
      const v = closeVoicing(r, Q(""), 1, "mid"); // 3rd in the bass
      cs.push({ ...genuine("inversion: C/E played as C/E", r, Q(""), blockNotes(v), "piano", "block"),
        expected: { symbol: sym(r, ""), bass: (r + 4) % 12 } });
      const pb = blockNotes(closeVoicing(r, Q(""), 0, "mid"));
      cs.push(genuine("user plays after app playback", r, Q(""), [...pb, ...pb.map((n) => ({ ...n, onset: n.onset + 2.0 }))], "piano", "block",
        { duration: 4.2, playback: [0.3, 1.6] }));
    }
    // ---------------- ambiguous: same notes, different name
    {
      const am7 = closeVoicing((r + 9) % 12, Q("m7"), 0, "mid"); // A C E G for C6
      cs.push({ ...genuine("same notes: C6 expected, Am7 voicing played", r, Q("6"), blockNotes(am7), "piano", "block"), kind: "ambiguous" });
    }

    // ---------------- impostors: near misses (one tone a semitone off)
    for (const q of ["", "m", "7", "m7"].map(Q)) {
      const exp = pcsOf(q, r);
      const base = closeVoicing(r, q, 0, "mid");
      for (let k = 0; k < base.length; k++) {
        for (const d of [-1, 1]) {
          const v = base.map((m, i) => (i === k ? m + d : m));
          const set = new Set(v.map((m) => m % 12));
          if (setKey(set) === setKey(exp)) continue;
          cs.push(impostor("near miss: one tone off (block)", r, q.id, exp, blockNotes(v), "piano", "block"));
          if (q.id === "" || q.id === "m") cs.push(impostor("near miss: one tone off (arpeggio)", r, q.id, exp, seqNotes(v, 0.25), "piano", "broken", { duration: 3 }));
        }
      }
    }
    for (const [qe, qp, dr] of [["", "m", 9], ["m", "", 3]] as Array<[string, string, number]>) {
      const v = closeVoicing((r + dr) % 12, Q(qp), 0, "mid");
      cs.push(impostor("near miss: relative minor / major (block)", r, qe, pcsOf(Q(qe), r), blockNotes(v), "piano", "block"));
      cs.push(impostor("near miss: relative minor / major (arpeggio)", r, qe, pcsOf(Q(qe), r), seqNotes(v, 0.25), "piano", "broken", { duration: 3 }));
    }
    {
      const am7 = closeVoicing((r + 9) % 12, Q("m7"), 0, "low"); // A in the bass
      cs.push({ ...impostor("near miss: C6 with C bass expected, Am7 played", r, "6", pcsOf(Q("6"), r), blockNotes(am7), "piano", "block"),
        expected: { symbol: sym(r, "6"), bass: r } });
      const rootPos = closeVoicing(r, Q(""), 0, "mid");
      cs.push({ ...impostor("near miss: C/E expected, root position played", r, "", pcsOf(Q(""), r), blockNotes(rootPos), "piano", "block"),
        expected: { symbol: sym(r, ""), bass: (r + 4) % 12 } });
    }
    for (const [qe, qp] of [["", "maj7"], ["", "7"], ["", "add9"], ["m", "m7"]] as Array<[string, string]>) {
      cs.push(impostor("superset (C expected, Cmaj7/C7/Cadd9 played)", r, qe, pcsOf(Q(qe), r), blockNotes(closeVoicing(r, Q(qp), 0, "mid")), "piano", "block"));
    }
    // partial: two of three tones
    for (const q of ["", "m"].map(Q)) {
      const v = closeVoicing(r, q, 0, "mid");
      for (let drop = 0; drop < 3; drop++) {
        const two = v.filter((_, i) => i !== drop);
        cs.push(impostor("partial: 2 of 3 tones (block)", r, q.id, pcsOf(q, r), blockNotes(two), "piano", "block"));
        cs.push(impostor("partial: 2 of 3 tones (arpeggio)", r, q.id, pcsOf(q, r), seqNotes(two, 0.25), "piano", "broken", { duration: 3 }));
      }
    }
    // single notes, a sung note, a power chord, for the major triad on that root
    cs.push(impostor("single note / sung note / power chord", r, "", pcsOf(Q(""), r), blockNotes([rootMidi(r, "mid")]), "piano", "block"));
    cs.push(impostor("single note / sung note / power chord", r, "", pcsOf(Q(""), r), blockNotes([rootMidi(r, "low")]), "voice", "block"));
    { const g = 40 + ((r - 4 + 12) % 12); cs.push(impostor("single note / sung note / power chord", r, "", pcsOf(Q(""), r), blockNotes([g, g + 7, g + 12]), "guitar", "block")); }
    // the app's own playback
    cs.push(impostor("app playback (suppressed)", r, "", pcsOf(Q(""), r), blockNotes(closeVoicing(r, Q(""), 0, "mid")), "piano", "block",
      { playback: [0.3, 1.6], duration: 3 }));
  }
  // silence and noise, expected C / Am / G7
  const noises: Array<[string, (x: Float32Array) => void]> = [
    ["quiet room", (x) => addNoise(x, -75, "white", 11)],
    ["room tone (pink -50)", (x) => addNoise(x, -50, "pink", 12)],
    ["fan / AC (pink -35)", (x) => addNoise(x, -35, "pink", 13)],
    ["50 Hz hum -45", (x) => { addNoise(x, -60, "pink", 14); addHum(x, 50, -45, SR); }],
    ["60 Hz hum -45", (x) => { addNoise(x, -60, "pink", 15); addHum(x, 60, -45, SR); }],
  ];
  for (const [name, fn] of noises) {
    for (const [r, q] of [[0, ""], [9, "m"], [7, "7"]] as Array<[number, string]>) {
      cs.push({ ...impostor("silence / noise", r, q, pcsOf(Q(q), r), [], "piano", "none", { duration: 6, noise: fn }), group: `silence / noise`, label: name } as ECase);
    }
  }
  return cs;
}

function synth(c: ECase, seed: number): Float32Array {
  const len = Math.round(c.duration * SR);
  if (c.noise) { const x = new Float32Array(len); c.noise(x); return x; }
  let x: Float32Array;
  if (c.damp == null) x = renderNotes(c.notes, { sampleRate: SR, duration: c.duration, timbre: c.timbre, seed });
  else {
    x = new Float32Array(len);
    c.notes.forEach((n, i) => {
      const seg = renderNotes([n], { sampleRate: SR, duration: c.duration, timbre: c.timbre, seed: seed + 17 * i });
      const off = Math.round((n.onset + c.damp!) * SR);
      for (let k = Math.round(n.onset * SR); k < len; k++) x[k] += k < off ? seg[k] : seg[k] * Math.exp(-(k - off) / (0.03 * SR));
    });
  }
  const from = Math.round(ONSET * SR);
  normalise(x, -24, from, Math.min(len, from + SR));
  if (c.room) x = addRoom(x, SR, seed + 7);
  addNoise(x, -75, "white", seed + 1);
  addNoise(x, -24 - c.snrDb, "pink", seed + 2);
  return x;
}

// ---------------------------------------------------------------- deciders

const REVIEW_VOCAB = vocabulary();
function reviewRuleFrame(chroma: number[] | null, key: string, vec: Float64Array): boolean {
  if (!chroma) return false;
  const s = cosine(chroma, vec);
  if (s < 0.88) return false;
  let other = 0;
  for (const e of REVIEW_VOCAB) if (e.key !== key) { const v = cosine(chroma, e.vec); if (v > other) other = v; }
  return s >= other - 0.02;
}

interface Outcome {
  c: ECase;
  after: { matched: boolean; ttm: number; mode: string | null; agreement: string; conf: number; final: ExpectedChordResult; atMatch: ExpectedChordResult | null };
  openEnded: { matched: boolean; ttm: number };
  review: { matched: boolean; ttm: number };
}

function runCase(c: ECase, seed: number): Outcome {
  const x = synth(c, seed);
  const pcm = new PcmAnalyzer({ sampleRate: SR, fftSize: 8192, smoothing: 0.5, hopMs: 1000 / 15 });
  const det = new ExpectedChordDetector(c.expected);
  const stab = new LegacyStabilizer();
  const target = detectorSymbol(c.expRoot, c.expSuffix);
  const key = setKey(c.expPcs);
  const vec = harmonicTemplate(c.expPcs);
  let atMatch: ExpectedChordResult | null = null;
  let last: ExpectedChordResult | null = null;
  let oeAt = NaN;
  let rvAt = NaN;
  let run = 0;
  const firstOnset = c.notes.length ? Math.min(...c.notes.map((n) => n.onset)) : 0;
  // when the app plays, the user's attempt starts after it
  const userStart = c.playback ? Math.max(firstOnset, ...c.notes.filter((n) => n.onset > c.playback![1]).map((n) => n.onset).slice(0, 1)) : firstOnset;
  pcm.push(x, (f) => {
    const t = f.t / 1000;
    const playing = !!c.playback && t >= c.playback[0] && t <= c.playback[1];
    det.setPlaybackActive(playing);
    const r = det.processSpectrum(f.spectrumDb, f.sampleRate, f.fftSize, f.t, f.timeDomain);
    last = r;
    if (r.status === "matched" && !atMatch) atMatch = r;
    const ch = legacyChroma(f.spectrumDb, f.sampleRate, f.fftSize);
    const emitted = stab.update(ch ? legacyTop(ch) : null);
    if (emitted === target && Number.isNaN(oeAt) && t >= userStart - 0.05) oeAt = t;
    run = reviewRuleFrame(ch, key, vec) ? run + 1 : 0;
    if (run >= 3 && Number.isNaN(rvAt) && t >= userStart - 0.05) rvAt = t;
  });
  const a = atMatch as ExpectedChordResult | null;
  return {
    c,
    after: {
      matched: !!a, ttm: a ? a.t / 1000 - userStart : NaN, mode: (a ?? last)?.mode ?? null,
      agreement: (a ?? last)?.agreement ?? "-", conf: a?.matchConfidence ?? 0, final: last!, atMatch: a,
    },
    openEnded: { matched: !Number.isNaN(oeAt), ttm: oeAt - userStart },
    review: { matched: !Number.isNaN(rvAt), ttm: rvAt - userStart },
  };
}

// ---------------------------------------------------------------- report

const pct = (a: number, b: number) => (b === 0 ? "n/a" : `${((100 * a) / b).toFixed(1)}%`);
const quant = (xs: number[], q: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : NaN; };
const ms = (s: number) => (Number.isFinite(s) ? `${Math.round(s * 1000)}` : "—");

it("expected-chord mode harness", () => {
  if (SKIP) return;
  const t0 = Date.now();
  const cases = buildCases();
  const res = cases.map((c, i) => runCase(c, 5000 + i * 13));
  const out: string[] = [];
  const log = (s = "") => out.push(s);
  log(`# Expected-chord mode harness: ${cases.length} cases, ${((Date.now() - t0) / 1000).toFixed(0)} s${QUICK ? " (EVAL_QUICK: roots " + ROOTS.join(",") + ")" : ""}`);
  log("Frames: fftSize 8192, smoothing 0.5, 66.7 ms hop, 48 kHz; chords at -24 dBFS RMS, pink noise at 30 dB SNR unless noted.");
  log("TAR = genuine attempts matched; FAR = impostor attempts matched; time = from the first note's onset to the match (ms, median / p90).");
  log("before (open-ended) = pre-review listener + exact string match; before (review rule) = REVIEW.md's hcos+top rule on the old chroma.");
  log();
  const groups = [...new Set(res.map((r) => r.c.group))];
  for (const kind of ["genuine", "ambiguous", "impostor"] as Kind[]) {
    const title = kind === "genuine" ? "## Genuine attempts (TAR, higher is better)"
      : kind === "ambiguous" ? "## Same notes, different name (accept rate; the expectation should win)"
      : "## Impostors (FAR, lower is better)";
    log(title);
    log(`| group | n | after | before (open-ended) | before (review rule) | after time median / p90 | before (review) time | mode at match | agreement (agree / pitch-only / id-only) |`);
    log("|---|---|---|---|---|---|---|---|---|");
    for (const g of groups) {
      const rs = res.filter((r) => r.c.group === g && r.c.kind === kind);
      if (!rs.length) continue;
      const m = rs.filter((r) => r.after.matched);
      const modes = new Map<string, number>();
      for (const r of m) modes.set(r.after.mode ?? "-", (modes.get(r.after.mode ?? "-") ?? 0) + 1);
      const ag = ["agree", "pitch-only", "id-only"].map((k) => m.filter((r) => r.after.agreement === k).length).join(" / ");
      log(`| ${g} | ${rs.length} | **${pct(m.length, rs.length)}** | ${pct(rs.filter((r) => r.openEnded.matched).length, rs.length)} | ${pct(rs.filter((r) => r.review.matched).length, rs.length)} | ${ms(quant(m.map((r) => r.after.ttm), 0.5))} / ${ms(quant(m.map((r) => r.after.ttm), 0.9))} | ${ms(quant(rs.filter((r) => r.review.matched).map((r) => r.review.ttm), 0.5))} | ${[...modes.entries()].map(([k, v]) => `${k} ${v}`).join(", ") || "—"} | ${m.length ? ag : "—"} |`);
    }
    log();
  }

  // ---- roll-ups against the targets
  const roll = (name: string, pred: (r: Outcome) => boolean, target: string) => {
    const rs = res.filter(pred);
    const m = rs.filter((r) => r.after.matched).length;
    const b1 = rs.filter((r) => r.openEnded.matched).length;
    const b2 = rs.filter((r) => r.review.matched).length;
    log(`| ${name} | ${rs.length} | **${pct(m, rs.length)}** | ${pct(b1, rs.length)} | ${pct(b2, rs.length)} | ${ms(quant(rs.filter((r) => r.after.matched).map((r) => r.after.ttm), 0.5))} | ${target} |`);
  };
  log("## Roll-up against the targets");
  log("| set | n | after | before (open-ended) | before (review rule) | after median time (ms) | target |");
  log("|---|---|---|---|---|---|---|");
  const isG = (r: Outcome) => r.c.kind === "genuine";
  roll("TAR block (all block groups incl. low register, detuned guitar, noisy)", (r) => isG(r) && r.c.played === "block", ">= 95%");
  roll("TAR broken / arpeggio / one-at-a-time", (r) => isG(r) && r.c.played !== "block", ">= 90%");
  roll("TAR arpeggio + broken only", (r) => isG(r) && r.c.played === "broken", ">= 90%");
  roll("TAR one note at a time", (r) => isG(r) && r.c.played === "single-notes", ">= 90%");
  roll("FAR near misses (one tone off, relative, C6/Am7 with bass, inversion)", (r) => r.c.kind === "impostor" && r.c.group.startsWith("near miss"), "<= 1%");
  roll("FAR silence / noise", (r) => r.c.group === "silence / noise", "<= 1%");
  roll("FAR partial (2 of 3)", (r) => r.c.group.startsWith("partial"), "low");
  roll("FAR single note / sung / power chord", (r) => r.c.group.startsWith("single note"), "low");
  roll("FAR app playback", (r) => r.c.group.startsWith("app playback"), "0%");
  roll("FAR superset (policy: not credited)", (r) => r.c.group.startsWith("superset"), "policy");
  log();

  // ---- style classification
  log("## Style classification on matched genuine attempts (mode at match vs how it was played)");
  log("| played | n matched | block | broken | single-notes | mixed |");
  log("|---|---|---|---|---|---|");
  for (const p of ["block", "broken", "single-notes"] as Played[]) {
    const m = res.filter((r) => isG(r) && r.c.played === p && r.after.matched);
    const n = (k: string) => pct(m.filter((r) => r.after.mode === k).length, m.length);
    log(`| ${p} | ${m.length} | ${n("block")} | ${n("broken")} | ${n("single-notes")} | ${n("mixed")} |`);
  }
  log();

  // ---- misses and false accepts
  const missed = res.filter((r) => isG(r) && !r.after.matched);
  const cell = (r: Outcome) => `${r.c.group} ${r.c.expSuffix || "maj"}`;
  const tally = (rs: Outcome[]) => {
    const m = new Map<string, number>();
    for (const r of rs) m.set(cell(r), (m.get(cell(r)) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} ×${v}`).join("; ") || "none";
  };
  log(`**Genuine misses (${missed.length}):** ${tally(missed)}`);
  log();
  const fa = res.filter((r) => r.c.kind === "impostor" && r.after.matched);
  log(`**False accepts (${fa.length}):** ${tally(fa)}`);
  log();
  const missWhy = new Map<string, number>();
  for (const r of missed) {
    const f = r.after.final;
    const k = f.extra.length ? "extra tone heard" : f.missing.length ? `missing ${f.missing.length} tone(s)` : f.inversionMatch === false ? "bass" : f.status;
    missWhy.set(k, (missWhy.get(k) ?? 0) + 1);
  }
  log(`Why genuine attempts missed (final state): ${[...missWhy.entries()].map(([k, v]) => `${k} ×${v}`).join(", ") || "—"}`);
  log();

  // ---- sample results
  const sample = (name: string, pred: (r: Outcome) => boolean) => {
    const r = res.find(pred);
    if (!r) return;
    const x = r.after.atMatch ?? r.after.final;
    const slim = { ...x, confidence: Number(x.confidence.toFixed(3)), chordId: { ...x.chordId, margin: Number(x.chordId.margin.toFixed(3)), score: Number(x.chordId.score.toFixed(3)) } };
    log(`### Sample result: ${name} (expected ${JSON.stringify(r.c.expected)})`);
    log("```json");
    // one top-level key per line, values compact
    log("{\n" + Object.entries(slim).filter(([, v]) => v !== undefined).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}");
    log("```");
    log();
  };
  sample("block C major, piano mid, at match", (r) => r.c.group === "block: piano mid root" && r.c.expRoot === 0 && r.c.expSuffix === "");
  sample("arpeggiated C major (up, ringing), at match", (r) => r.c.group.startsWith("arpeggio up (piano") && r.c.expRoot === 0 && r.c.expSuffix === "");
  sample("relative minor played for C (rejected), final", (r) => r.c.group.startsWith("near miss: relative") && r.c.expRoot === 0 && r.c.played === "block");

  const text = out.join("\n");
  if (process.env.EVAL_OUT) writeFileSync(process.env.EVAL_OUT, text + "\n");
  process.stdout.write(text + "\n");
}, 3_600_000);
