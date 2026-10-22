/**
 * Offline accuracy harness for @pepperhorn/chordl-listen.
 *
 *   pnpm --filter @pepperhorn/chordl-listen eval          (full grid, ~minutes)
 *   EVAL_QUICK=1 pnpm --filter @pepperhorn/chordl-listen eval
 *   EVAL_ONLY=accuracy ...   (skip the expected-chord harness, expected.eval.ts)
 *
 * Synthesises chords, runs them through the real, unmodified ChordListener
 * (fake mic + spec-faithful AnalyserNode, see driver.ts), and prints:
 *  - open-ended identification accuracy (first stable chord after onset),
 *  - a confusion summary,
 *  - time-to-stable-detection,
 *  - false positives on silence / noise / hum / single notes / dyads,
 *  - an expected-chord ("is the step's chord being played?") ROC that the
 *    REVIEW.md thresholds are taken from.
 */
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { CHORD_TEMPLATES } from "../src/detect/templates.js";
import { toChordSymbol } from "../src/resolve/toChordSymbol.js";
import {
  EXTENDED, QUALITIES, TRIAD_IDS, closeVoicing, explodedVoicing, guitarVoicing,
  pcName, pcSetOf, rootMidi, setKey,
} from "./chords.js";
import type { Register } from "./chords.js";
import { runListener } from "./driver.js";
import type { FrameRecord } from "./driver.js";
import { addHum, addNoise, addRoom, normalise, renderNotes } from "./synth.js";
import type { NoteSpec, Timbre } from "./synth.js";

const QUICK = !!process.env.EVAL_QUICK;
const ONSET = 0.4;
const DUR = 2.0;
const CHORD_DBFS = -24;
const FLOOR_DBFS = -75;
const K = 3; // sustained frames for expected-mode acceptance

// ---------------------------------------------------------------- cases

interface Case {
  label: string;
  timbre: Timbre;
  sr: number;
  rootPc: number;
  quality: string; // chordl suffix
  voicing: string; // close-0..3 | exploded | guitar-E | guitar-A | jazz
  register: Register | "-";
  notes: number[];
  played: number[]; // pitch-class set actually sounding
  expected: string; // detector-vocabulary symbol (what naive string matching expects)
  snrDb: number;
  room: boolean;
  detuneCents: number;
  group: string;
}

function buildCases(): Case[] {
  const cases: Case[] = [];
  const rates = QUICK ? [48000] : [44100, 48000];
  const roots = QUICK ? [0, 2, 4, 5, 7, 9, 10] : [...Array(12).keys()];
  const regs: Register[] = ["low", "mid", "high"];
  for (const sr of rates) {
    for (const rootPc of roots) {
      for (const q of QUALITIES) {
        const expected = pcName(rootPc) + q.detector;
        const played = pcSetOf(q.offsets, rootPc);
        const base = { sr, rootPc, quality: q.id, played, expected, snrDb: 30, room: false, detuneCents: 0 };
        for (const register of regs) {
          const invs = QUICK && register !== "mid" ? 1 : q.offsets.length;
          for (let inv = 0; inv < invs; inv++) {
            cases.push({ ...base, label: "", timbre: "piano", voicing: `close-${inv}`, register,
              notes: closeVoicing(rootPc, q, inv, register), group: "piano-close" });
          }
        }
        if (TRIAD_IDS.has(q.id)) {
          cases.push({ ...base, label: "", timbre: "piano", voicing: "exploded", register: "low",
            notes: explodedVoicing(rootPc, q), group: "piano-exploded" });
        }
        for (const shape of ["E", "A"] as const) {
          const notes = guitarVoicing(rootPc, q, shape);
          if (!guitarPlayable(notes, q.offsets, rootPc)) continue;
          cases.push({ ...base, label: "", timbre: "guitar", voicing: `guitar-${shape}`, register: "-",
            notes, group: "guitar" });
        }
      }
      for (const x of EXTENDED) {
        const r = rootMidi(rootPc, "low");
        cases.push({ sr, rootPc, quality: x.id, label: "", timbre: "piano", voicing: "jazz", register: "low",
          notes: [r, ...x.upper.map((u) => r + u)], played: pcSetOf(x.pcs, rootPc),
          expected: pcName(rootPc) + x.detector, snrDb: 30, room: false, detuneCents: 0, group: "piano-9th/13th" });
      }
    }
  }
  // Noise / room sweep: root-position mid piano + guitar E shape, 44.1k.
  const sweepRate = QUICK ? 48000 : 44100;
  for (const [snrDb, room] of [[20, false], [10, false], [20, true], [10, true]] as Array<[number, boolean]>) {
    for (const rootPc of QUICK ? [0, 7] : [...Array(12).keys()]) {
      for (const q of QUALITIES) {
        const base = { sr: sweepRate, rootPc, quality: q.id, played: pcSetOf(q.offsets, rootPc),
          expected: pcName(rootPc) + q.detector, snrDb, room, detuneCents: 0, label: "" };
        const g = `noise snr${snrDb}${room ? "+room" : ""}`;
        cases.push({ ...base, timbre: "piano", voicing: "close-0", register: "mid",
          notes: closeVoicing(rootPc, q, 0, "mid"), group: g });
        const gv = guitarVoicing(rootPc, q, "E");
        if (guitarPlayable(gv, q.offsets, rootPc)) cases.push({ ...base, timbre: "guitar", voicing: "guitar-E", register: "-",
          notes: gv, group: g });
      }
    }
  }
  // Global tuning offset sweep (instrument not at A440).
  for (const detuneCents of [20, 35, 45]) {
    for (const rootPc of QUICK ? [0, 7] : [...Array(12).keys()]) {
      for (const q of QUALITIES) {
        if (!guitarPlayable(guitarVoicing(rootPc, q, "E"), q.offsets, rootPc)) continue;
        cases.push({ sr: 48000, rootPc, quality: q.id, played: pcSetOf(q.offsets, rootPc),
          expected: pcName(rootPc) + q.detector, snrDb: 30, room: false, detuneCents, label: "",
          timbre: "guitar", voicing: "guitar-E", register: "-", notes: guitarVoicing(rootPc, q, "E"),
          group: `detune +${detuneCents}c` });
      }
    }
  }
  cases.forEach((c, i) => {
    c.label = `${pcName(c.rootPc)}${c.quality} ${c.timbre} ${c.voicing} ${c.register} ${c.sr}`;
    void i;
  });
  return cases;
}

/** A barre shape may drop the fifth (normal practice) but no other chord tone. */
function guitarPlayable(notes: number[], offsets: number[], rootPc: number): boolean {
  const have = new Set(notes.map((n) => n % 12));
  return offsets.every((o) => o % 12 === 7 || have.has((rootPc + o) % 12));
}

function synthCase(c: Case, seed: number): Float32Array {
  const strum = c.timbre === "guitar" ? 0.012 : 0.003;
  const notes: NoteSpec[] = c.notes.map((midi, i) => ({
    midi, onset: ONSET + i * strum, gain: 1,
    cents: c.detuneCents + (c.timbre === "guitar" ? 4 : 2) * gaussLite(seed + i),
  }));
  let x = renderNotes(notes, { sampleRate: c.sr, duration: DUR, timbre: c.timbre, seed });
  const from = Math.round(ONSET * c.sr);
  normalise(x, CHORD_DBFS, from);
  if (c.room) x = addRoom(x, c.sr, seed + 7);
  addNoise(x, FLOOR_DBFS, "white", seed + 1);
  addNoise(x, CHORD_DBFS - c.snrDb, "pink", seed + 2);
  return x;
}

function gaussLite(seed: number): number {
  // Deterministic ~N(0,1) from a seed.
  let s = 0;
  let a = (seed * 2654435761) >>> 0;
  for (let i = 0; i < 4; i++) { a = (a * 1664525 + 1013904223) >>> 0; s += a / 4294967296; }
  return (s - 2) * 1.73;
}

// ---------------------------------------------------------------- template space for expected mode

const tplOffsets = new Map(CHORD_TEMPLATES.map((t) => [t.symbolSuffix, t.offsets]));

interface Target { name: string; root: number; quality: string; pcs: number[]; key: string; vec: Float64Array; hvec: Float64Array }
/**
 * Prototype (harness only): a harmonic template. Each chord tone contributes
 * its first 6 partials at 0.6^(h-1) (Gomez-style HPCP weighting), so the
 * template already expects the fifth/third that partials 3 and 5 add.
 */
const HARM = [0, 12, 19, 24, 28, 31];
function harmonicVec(pcs: number[]): Float64Array {
  const v = new Float64Array(12);
  for (const p of pcs) HARM.forEach((iv, h) => { v[(p + iv) % 12] += Math.pow(0.6, h); });
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  for (let i = 0; i < 12; i++) v[i] /= n;
  return v;
}
function makeTarget(root: number, quality: string, pcs: number[]): Target {
  const vec = new Float64Array(12);
  for (const p of pcs) vec[p] = 1 / Math.sqrt(pcs.length);
  return { name: pcName(root) + quality, root, quality, pcs, key: setKey(pcs), vec, hvec: harmonicVec(pcs) };
}
const ALL_TARGETS: Target[] = [];
for (let r = 0; r < 12; r++) for (const q of QUALITIES) ALL_TARGETS.push(makeTarget(r, q.id, pcSetOf(q.offsets, r)));
/**
 * Non-chord explanations used only as competitors by the "top" rules: single
 * notes and every two-note set. If one of these explains the frame as well as
 * the target does, the frame is not evidence of the chord.
 */
const COMPETITORS: Target[] = [];
for (let a = 0; a < 12; a++) {
  COMPETITORS.push(makeTarget(a, "(note)", [a]));
  for (let b = a + 1; b < 12; b++) COMPETITORS.push(makeTarget(a, `(dyad+${b - a})`, [a, b]));
}

function cos(ch: number[], v: Float64Array): number {
  let d = 0, n = 0;
  for (let i = 0; i < 12; i++) { d += ch[i] * v[i]; n += ch[i] * ch[i]; }
  return n === 0 ? 0 : d / Math.sqrt(n);
}

/** Best min-score over any K consecutive frames (the "sustained" score). */
function sustained(scores: number[]): { value: number; at: number } {
  let best = 0, at = -1;
  for (let i = 0; i + K <= scores.length; i++) {
    let m = Infinity;
    for (let j = i; j < i + K; j++) m = Math.min(m, scores[j]);
    if (m > best) { best = m; at = i + K - 1; }
  }
  return { value: best, at };
}

type Rule = "cos" | "cos+top" | "cos+tones" | "cos+top+tones" | "hcos+top" | "hcos+best";
const RULES: Rule[] = ["cos", "cos+top", "cos+tones", "cos+top+tones", "hcos+top", "hcos+best"];
interface FrameBest { bin: Map<string, number>; harm: Map<string, number> }
const TONE_MIN = 0.2; // every target pitch class >= 20% of the strongest chroma bin

function frameScore(rule: Rule, ch: number[], t: Target, fb: FrameBest): number {
  const harm = rule.startsWith("h");
  const s = cos(ch, harm ? t.hvec : t.vec);
  if (rule.includes("tones")) for (const p of t.pcs) if (ch[p] < TONE_MIN) return 0;
  if (rule.includes("top")) {
    // the target must also be (within 0.02 of) the best-scoring *different* pitch set
    let other = 0;
    for (const [k, v] of harm ? fb.harm : fb.bin) if (k !== t.key && v > other) other = v;
    if (s < other - 0.02) return 0;
  }
  if (rule.includes("best")) {
    // strict: the target must be the single best explanation (chords, notes and dyads)
    let other = 0;
    for (const [k, v] of harm ? fb.harm : fb.bin) if (k !== t.key && v > other) other = v;
    if (s <= other) return 0;
  }
  return s;
}

function frameBests(chroma: number[]): FrameBest {
  const bin = new Map<string, number>();
  const harm = new Map<string, number>();
  for (const t of [...ALL_TARGETS, ...COMPETITORS]) {
    const s = cos(chroma, t.vec);
    if (s > (bin.get(t.key) ?? -1)) bin.set(t.key, s);
    const h = cos(chroma, t.hvec);
    if (h > (harm.get(t.key) ?? -1)) harm.set(t.key, h);
  }
  return { bin, harm };
}

/** Frame-level open-ended argmax over the 15-quality vocabulary (binary vs harmonic templates). */
function argmaxKey(fb: Map<string, number>): string {
  let best = "", bv = -1;
  for (const t of ALL_TARGETS) { const v = fb.get(t.key)!; if (v > bv + 1e-9) { bv = v; best = t.key; } }
  return best;
}

interface ExpectedScore { genuine: Record<Rule, number>; genuineScores: Record<Rule, number[]>; times: number[];
  argmaxBin: number; argmaxHarm: number; impostors: Array<{ target: Target; rel: string; v: Record<Rule, number> }> }

function expectedScores(frames: FrameRecord[], played: Target): ExpectedScore {
  const post = frames.filter((f) => f.t >= ONSET);
  // per frame: best score per distinct pitch-set over the vocabulary
  const bests = post.map((f) => frameBests(f.chroma));
  const score = (t: Target, rule: Rule) => sustained(post.map((f, i) => frameScore(rule, f.chroma, t, bests[i])));
  const genuine = {} as Record<Rule, number>;
  const genuineScores = {} as Record<Rule, number[]>;
  for (const r of RULES) {
    genuineScores[r] = post.map((f, i) => frameScore(r, f.chroma, played, bests[i]));
    genuine[r] = sustained(genuineScores[r]).value;
  }
  const sus = post.map((f, i) => i).filter((i) => post[i].t >= ONSET + 0.3);
  const argmaxBin = sus.filter((i) => argmaxKey(bests[i].bin) === played.key).length / Math.max(1, sus.length);
  const argmaxHarm = sus.filter((i) => argmaxKey(bests[i].harm) === played.key).length / Math.max(1, sus.length);
  const impostors: ExpectedScore["impostors"] = [];
  const pSet = new Set(played.pcs);
  for (const t of ALL_TARGETS) {
    if (t.key === played.key || t.name === played.name) continue;
    const tSub = t.pcs.every((p) => pSet.has(p));
    const pSub = played.pcs.every((p) => t.pcs.includes(p));
    const rel = tSub ? "target⊂played" : pSub ? "played⊂target" : t.root === played.root ? "same-root" : "other";
    const v = {} as Record<Rule, number>;
    for (const r of RULES) v[r] = score(t, r).value;
    impostors.push({ target: t, rel, v });
  }
  return { genuine, genuineScores, times: post.map((f) => f.t - ONSET), argmaxBin, argmaxHarm, impostors };
}

// ---------------------------------------------------------------- reporting helpers

const pct = (a: number, b: number) => (b === 0 ? "  n/a" : `${((100 * a) / b).toFixed(1).padStart(5)}%`);
const median = (xs: number[]) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const quant = (xs: number[], q: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : NaN; };
/** Seconds from onset to the first K consecutive frames scoring >= th. */
function firstAccept(e: ExpectedScore, rule: Rule, th: number): number {
  const s = e.genuineScores[rule];
  let run = 0;
  for (let i = 0; i < s.length; i++) { run = s[i] >= th ? run + 1 : 0; if (run >= K) return e.times[i]; }
  return NaN;
}
const ms = (s: number) => (Number.isFinite(s) ? `${Math.round(s * 1000)}ms` : "—");
const out: string[] = [];
const log = (s = "") => { out.push(s); };

function symbolPcs(sym: { root: number; symbolSuffix: string }): number[] {
  return pcSetOf(tplOffsets.get(sym.symbolSuffix) ?? [], sym.root);
}

// ---------------------------------------------------------------- the run

it("chordl-listen accuracy harness", async () => {
  if (process.env.EVAL_ONLY && process.env.EVAL_ONLY !== "accuracy") return;
  const t0 = Date.now();
  const cases = buildCases();
  interface Res { c: Case; first: string | null; firstPcs: number[] | null; firstAt: number; correctAt: number;
    events: number; frameAcc: number; exp: ExpectedScore }
  const results: Res[] = [];
  let ffts = 0;
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const sig = synthCase(c, 1000 + i * 31);
    const run = await runListener(sig, c.sr);
    ffts += run.ffts;
    const after = run.events.filter((e) => e.t >= ONSET);
    const first = after[0];
    const correct = after.find((e) => toChordSymbol(e.chord) === c.expected);
    const sustain = run.frames.filter((f) => f.t >= ONSET + 0.3);
    const frameAcc = sustain.filter((f) => f.top && toChordSymbol(f.top) === c.expected).length / Math.max(1, sustain.length);
    const playedTarget = makeTarget(c.rootPc, c.quality, c.played);
    results.push({
      c, first: first ? toChordSymbol(first.chord) : null, firstPcs: first ? symbolPcs(first.chord) : null,
      firstAt: first ? first.t - ONSET : NaN, correctAt: correct ? correct.t - ONSET : NaN,
      events: after.length, frameAcc, exp: expectedScores(run.frames, playedTarget),
    });
  }

  log(`# chordl-listen harness — ${cases.length} chord cases, ${ffts} analyser frames, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  log(`listener: fftSize 8192, smoothing 0.5, frame >= 60ms on a 60Hz rAF (=66.7ms), confirmFrames 3, minConfidence 0.86 (ListenOverlay/useFollowAlong config)`);
  log(`chord level ${CHORD_DBFS} dBFS RMS, white floor ${FLOOR_DBFS} dBFS, pink noise at SNR (default 30 dB)`);
  log();

  // ---- open-ended identification
  const isEquiv = (r: Res) => {
    if (!r.firstPcs) return false;
    const a = setKey(r.firstPcs), b = setKey(r.c.played);
    if (a === b) return true;
    // extended chords: detector can only ever name a subset
    return r.c.played.length > 4 && r.firstPcs.every((p) => r.c.played.includes(p));
  };
  const groups = [...new Set(results.map((r) => r.c.group))];
  log("## Open-ended identification (first stable chord after onset)");
  log("strict = detector string == expected (what ListenOverlay shows / SequenceFollower matches);");
  log("same-notes = detected template has the played pitch-class set (credits Am7-for-C6, Ddim7-for-Bdim7, Gsus4-for-Csus2).");
  log();
  log("| group | sr | n | strict | same-notes | nothing | wrong | median t | p90 t | frame-acc |");
  log("|---|---|---|---|---|---|---|---|---|---|");
  for (const g of groups) {
    for (const sr of [44100, 48000]) {
      const rs = results.filter((r) => r.c.group === g && r.c.sr === sr);
      if (!rs.length) continue;
      const strict = rs.filter((r) => r.first === r.c.expected).length;
      const eq = rs.filter((r) => r.first === r.c.expected || isEquiv(r)).length;
      const none = rs.filter((r) => r.first === null).length;
      log(`| ${g} | ${sr / 1000}k | ${rs.length} | ${pct(strict, rs.length)} | ${pct(eq, rs.length)} | ${pct(none, rs.length)} | ${pct(rs.length - eq - none, rs.length)} | ${ms(median(rs.map((r) => r.correctAt)))} | ${ms(quant(rs.map((r) => r.correctAt), 0.9))} | ${pct(rs.reduce((s, r) => s + r.frameAcc, 0), rs.length)} |`);
    }
  }
  const main = results.filter((r) => !r.c.group.startsWith("noise") && !r.c.group.startsWith("detune"));
  const mStrict = main.filter((r) => r.first === r.c.expected).length;
  const mEq = main.filter((r) => r.first === r.c.expected || isEquiv(r)).length;
  log();
  log(`**Main grid (30 dB SNR, both rates): strict ${pct(mStrict, main.length)}, same-notes ${pct(mEq, main.length)}, n=${main.length}; median time-to-correct ${ms(median(main.map((r) => r.correctAt)))}, p90 ${ms(quant(main.map((r) => r.correctAt), 0.9))}; median emissions per held chord ${median(main.map((r) => r.events))}**`);
  log();

  // ---- per quality
  log("## Per quality (main grid, strict / same-notes)");
  log("| quality | n | strict | same-notes | top confusions (expected -> got, interval from played root) |");
  log("|---|---|---|---|---|");
  for (const q of [...QUALITIES.map((x) => x.id), ...EXTENDED.map((x) => x.id + "(jazz)")]) {
    const jazz = q.endsWith("(jazz)");
    const id = jazz ? q.replace("(jazz)", "") : q;
    const rs = main.filter((r) => r.c.quality === id && (jazz ? r.c.voicing === "jazz" : r.c.voicing !== "jazz"));
    if (!rs.length) continue;
    const conf = new Map<string, number>();
    for (const r of rs) {
      if (r.first === r.c.expected) continue;
      let k = "nothing";
      if (r.first) {
        const m = r.first.match(/^([A-G]#?)(.*)$/)!;
        const pcIdx = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].indexOf(m[1]);
        k = `${m[2] || "maj"}@+${(pcIdx - r.c.rootPc + 12) % 12}`;
      }
      conf.set(k, (conf.get(k) ?? 0) + 1);
    }
    const top = [...conf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${pct(v, rs.length).trim()}`).join(", ");
    log(`| ${q || "maj"} | ${rs.length} | ${pct(rs.filter((r) => r.first === r.c.expected).length, rs.length)} | ${pct(rs.filter((r) => r.first === r.c.expected || isEquiv(r)).length, rs.length)} | ${top} |`);
  }
  log();

  // ---- per voicing
  log("## Per voicing / register (main grid, strict)");
  const vkeys = [...new Set(main.map((r) => `${r.c.timbre} ${r.c.voicing.replace(/-[0-3]$/, (m) => (m === "-0" ? " root" : " inv"))} ${r.c.register}`))];
  log("| voicing | n | strict | same-notes |");
  log("|---|---|---|---|");
  for (const k of vkeys.sort()) {
    const rs = main.filter((r) => `${r.c.timbre} ${r.c.voicing.replace(/-[0-3]$/, (m) => (m === "-0" ? " root" : " inv"))} ${r.c.register}` === k);
    log(`| ${k} | ${rs.length} | ${pct(rs.filter((r) => r.first === r.c.expected).length, rs.length)} | ${pct(rs.filter((r) => r.first === r.c.expected || isEquiv(r)).length, rs.length)} |`);
  }
  log();

  // ---- prototype: harmonic templates, frame-level argmax
  log("## Prototype: frame-level open-ended argmax, binary vs harmonic templates (no stabilizer; same-notes scoring)");
  log("| group | n | binary templates | harmonic templates |");
  log("|---|---|---|---|");
  for (const g of groups) {
    const rs = results.filter((r) => r.c.group === g);
    log(`| ${g} | ${rs.length} | ${pct(rs.reduce((a, r) => a + r.exp.argmaxBin, 0), rs.length)} | ${pct(rs.reduce((a, r) => a + r.exp.argmaxHarm, 0), rs.length)} |`);
  }
  log();

  // ---- expected-chord mode ROC
  log("## Expected-chord mode (score the step's own pitch-class set; accept after K=3 sustained frames)");
  log("Genuine = the chord played is the target (its real pitch set, so add9/9/13 are scorable).");
  log("Impostor FAR is per (played, target) pair with a different pitch set; split by relation.");
  log("Rules: cos = cosine >= θ; +top = and the target is within 0.02 of the best-scoring *other* pitch set that frame (chords in the 15-quality vocabulary, single notes, all dyads); +best = the target must strictly beat all of them; +tones = every target pitch class >= 0.2 of the chroma max; h = harmonic templates (prototype).");
  log();
  const genuineSet = main;
  const rels = ["same-root", "played⊂target", "target⊂played", "other"];
  for (const rule of RULES) {
    log(`### rule: ${rule}`);
    log(`| θ | TAR (main) | TAR (snr10+room) | FAR same-root | FAR played⊂target | FAR target⊂played | FAR other | t-accept median / p90 |`);
    log("|---|---|---|---|---|---|---|---|");
    const noisy = results.filter((r) => r.c.group === "noise snr10+room");
    for (const th of [0.8, 0.84, 0.86, 0.88, 0.9, 0.92, 0.94]) {
      const tar = genuineSet.filter((r) => r.exp.genuine[rule] >= th).length;
      const tarN = noisy.filter((r) => r.exp.genuine[rule] >= th).length;
      const fars = rels.map((rel) => {
        let a = 0, n = 0;
        for (const r of genuineSet) for (const im of r.exp.impostors) if (im.rel === rel) { n++; if (im.v[rule] >= th) a++; }
        return pct(a, n);
      });
      const ta = genuineSet.map((r) => firstAccept(r.exp, rule, th));
      log(`| ${th} | ${pct(tar, genuineSet.length)} | ${pct(tarN, noisy.length)} | ${fars.join(" | ")} | ${ms(median(ta))} / ${ms(quant(ta, 0.9))} |`);
    }
    log();
  }
  // worst genuine misses + worst impostor pairs at the recommended operating point
  const REC_RULE: Rule = (process.env.EVAL_RULE as Rule) ?? "hcos+top";
  const REC_TH = Number(process.env.EVAL_TH ?? 0.88);
  const miss = new Map<string, number>();
  const tot = new Map<string, number>();
  for (const r of genuineSet) {
    const k = `${r.c.quality || "maj"} ${r.c.voicing.startsWith("close") ? (r.c.voicing === "close-0" ? "root" : "inv") : r.c.voicing} ${r.c.register}`;
    tot.set(k, (tot.get(k) ?? 0) + 1);
    if (r.exp.genuine[REC_RULE] < REC_TH) miss.set(k, (miss.get(k) ?? 0) + 1);
  }
  log(`### ${REC_RULE} @ ${REC_TH}: worst genuine-reject cells`);
  log([...miss.entries()].sort((a, b) => b[1] / tot.get(b[0])! - a[1] / tot.get(a[0])!).slice(0, 12)
    .map(([k, v]) => `${k}: ${v}/${tot.get(k)}`).join("; "));
  const fa = new Map<string, number>();
  const faTot = new Map<string, number>();
  for (const r of genuineSet) for (const im of r.exp.impostors) {
    if (im.rel === "other") continue;
    const k = `play ${r.c.quality || "maj"} → target ${im.target.quality || "maj"}@+${(im.target.root - r.c.rootPc + 12) % 12}`;
    faTot.set(k, (faTot.get(k) ?? 0) + 1);
    if (im.v[REC_RULE] >= REC_TH) fa.set(k, (fa.get(k) ?? 0) + 1);
  }
  log(`### ${REC_RULE} @ ${REC_TH}: worst false-accept pairs (non-'other')`);
  log([...fa.entries()].sort((a, b) => b[1] / faTot.get(b[0])! - a[1] / faTot.get(a[0])!).slice(0, 12)
    .map(([k, v]) => `${k}: ${pct(v, faTot.get(k)!).trim()}`).join("; "));
  log();

  // ---- false positives
  log("## False positives (real ChordListener, 48 kHz)");
  log("| scenario | duration | chords emitted | rate | what | expected-mode false unlocks (recommended rule, same-root targets) |");
  log("|---|---|---|---|---|---|");
  const fp = async (name: string, sig: Float32Array, sr: number, rootForExpected: number | null) => {
    const run = await runListener(sig, sr);
    const secs = sig.length / sr;
    const what = [...new Set(run.events.map((e) => toChordSymbol(e.chord)))].slice(0, 6).join(" ");
    let unlock = "—";
    if (rootForExpected != null) {
      const tg = ALL_TARGETS.filter((t) => t.root === rootForExpected);
      const frames = run.frames;
      const bests = frames.map((f) => frameBests(f.chroma));
      const hits = tg.filter((t) => sustained(frames.map((f, i) => frameScore(REC_RULE, f.chroma, t, bests[i]))).value >= REC_TH);
      unlock = hits.length ? hits.map((t) => t.name).join(" ") : "none";
    }
    log(`| ${name} | ${secs.toFixed(0)}s | ${run.events.length} | ${(run.events.length / (secs / 60)).toFixed(1)}/min | ${what} | ${unlock} |`);
    return run.events.length;
  };
  const sr = 48000;
  const len = 10 * sr;
  { const x = new Float32Array(len); addNoise(x, -75, "white", 11); await fp("quiet room (white -75 dBFS)", x, sr, null); }
  { const x = new Float32Array(len); addNoise(x, -50, "pink", 12); await fp("room tone (pink -50 dBFS)", x, sr, null); }
  { const x = new Float32Array(len); addNoise(x, -35, "pink", 13); await fp("fan/AC (pink -35 dBFS)", x, sr, null); }
  { const x = new Float32Array(len); addNoise(x, -60, "pink", 14); addHum(x, 50, -45, sr); await fp("50 Hz mains hum -45 dBFS", x, sr, 7); }
  { const x = new Float32Array(len); addNoise(x, -60, "pink", 15); addHum(x, 60, -45, sr); await fp("60 Hz mains hum -45 dBFS", x, sr, 11); }
  const noteRun = async (name: string, timbre: Timbre, sets: (pc: number) => number[], reg: Register, perRoot = true) => {
    let emitted = 0, n = 0, unlocks = 0, unlockTargets = new Map<string, number>();
    const what = new Map<string, number>();
    for (let pc = 0; pc < 12; pc++) {
      const notes = sets(pc).map((m, i) => ({ midi: m, onset: ONSET + i * 0.01, cents: 0 }));
      const x = renderNotes(notes, { sampleRate: sr, duration: DUR, timbre, seed: 500 + pc });
      normalise(x, CHORD_DBFS, Math.round(ONSET * sr));
      addNoise(x, FLOOR_DBFS, "white", 600 + pc);
      addNoise(x, CHORD_DBFS - 30, "pink", 700 + pc);
      const run = await runListener(x, sr);
      n++;
      emitted += run.events.length;
      for (const e of run.events) {
        const m = toChordSymbol(e.chord).replace(/^[A-G]#?/, "");
        const k = `${m || "maj"}@+${(e.chord.root - pc + 12) % 12}`;
        what.set(k, (what.get(k) ?? 0) + 1);
      }
      if (perRoot) {
        const tg = ALL_TARGETS.filter((t) => t.root === pc);
        const bests = run.frames.map((f) => frameBests(f.chroma));
        const hits = tg.filter((t) => sustained(run.frames.map((f, i) => frameScore(REC_RULE, f.chroma, t, bests[i]))).value >= REC_TH);
        if (hits.length) unlocks++;
        for (const h of hits) unlockTargets.set(h.quality || "maj", (unlockTargets.get(h.quality || "maj") ?? 0) + 1);
      }
    }
    const w = [...what.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k}×${v}`).join(" ");
    const u = unlocks ? `${unlocks}/${n} roots (${[...unlockTargets.entries()].map(([k, v]) => `${k}×${v}`).join(" ")})` : `0/${n}`;
    log(`| ${name} | 12×${DUR - ONSET}s | ${emitted} | ${(emitted / n).toFixed(2)}/note | ${w || "—"} | ${u} |`);
  };
  for (const reg of ["low", "mid", "high"] as Register[]) {
    await noteRun(`single piano note (${reg})`, "piano", (pc) => [rootMidi(pc, reg)], reg);
  }
  await noteRun("single guitar note (low E/A strings)", "guitar", (pc) => [40 + ((pc - 4 + 12) % 12)], "low");
  await noteRun("sung/hummed note w/ vibrato", "voice", (pc) => [rootMidi(pc, "low")], "low");
  await noteRun("piano octave (R + R8va, mid)", "piano", (pc) => [rootMidi(pc, "mid"), rootMidi(pc, "mid") + 12], "mid");
  await noteRun("power chord (R 5 R8va, guitar)", "guitar", (pc) => { const r = 40 + ((pc - 4 + 12) % 12); return [r, r + 7, r + 12]; }, "low");
  await noteRun("major-third dyad (R 3, piano mid)", "piano", (pc) => [rootMidi(pc, "mid"), rootMidi(pc, "mid") + 4], "mid");
  await noteRun("minor-third dyad (R b3, piano mid)", "piano", (pc) => [rootMidi(pc, "mid"), rootMidi(pc, "mid") + 3], "mid");
  log();

  // ---- progression / stabilizer behaviour
  log("## Stabilizer behaviour on a progression (piano, mid, 48 kHz, legato, 1.0 s per chord)");
  {
    const prog: Array<[number, string]> = [[0, ""], [9, "m"], [5, ""], [7, "7"], [0, ""], [0, ""]];
    const notes: NoteSpec[] = [];
    prog.forEach(([pc, q], i) => {
      const qq = QUALITIES.find((x) => x.id === q)!;
      for (const m of closeVoicing(pc, qq, 0, "mid")) notes.push({ midi: m, onset: ONSET + i * 1.0, gain: 1 });
    });
    // piano notes ring on — emulate the pedal-up release: render each chord separately with a 1s window
    const total = ONSET + prog.length * 1.0 + 0.6;
    const x = new Float32Array(Math.round(total * sr));
    prog.forEach(([pc, q], i) => {
      const qq = QUALITIES.find((x2) => x2.id === q)!;
      const seg = renderNotes(closeVoicing(pc, qq, 0, "mid").map((m) => ({ midi: m, onset: ONSET + i * 1.0 })),
        { sampleRate: sr, duration: total, timbre: "piano", seed: 900 + i });
      const s0 = Math.round((ONSET + i * 1.0) * sr), s1 = Math.round((ONSET + (i + 1) * 1.0 - 0.05) * sr);
      for (let k = s0; k < x.length; k++) {
        const rel = k < s1 ? 1 : Math.exp(-(k - s1) / (0.03 * sr)); // damper
        x[k] += seg[k] * rel;
      }
    });
    normalise(x, CHORD_DBFS, Math.round(ONSET * sr));
    addNoise(x, FLOOR_DBFS, "white", 77);
    addNoise(x, CHORD_DBFS - 30, "pink", 78);
    const run = await runListener(x, sr);
    log(`played: C (0.4s) Am (1.4s) F (2.4s) G7 (3.4s) C (4.4s) C re-struck (5.4s)`);
    log(`emitted: ${run.events.map((e) => `${toChordSymbol(e.chord)}@${e.t.toFixed(2)}s`).join(", ")}`);
    const restruck = run.events.some((e) => e.t >= ONSET + 5.0);
    log(`re-struck C emitted again: ${restruck ? "yes" : "NO"}`);
    void notes;
  }

  const text = out.join("\n");
  if (process.env.EVAL_OUT) writeFileSync(process.env.EVAL_OUT, text + "\n");
  process.stdout.write(text + "\n");
}, 3_600_000);
