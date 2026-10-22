/**
 * Expected-chord mode: two detectors (chord ID + pitch detection) fused over
 * an attempt window. Fed raw PCM through the AnalyserNode-equivalent front-end.
 */
import { describe, it, expect } from "vitest";
import { ExpectedChordDetector } from "../src";
import type { ExpectedChordResult, ExpectedChordOptions, ExpectedChordInput } from "../src";
import { addNoise, normalise, renderNotes } from "../harness/synth";
import type { NoteSpec, Timbre } from "../harness/synth";
import { SR } from "./helpers";

function signal(notes: NoteSpec[], timbre: Timbre, duration: number, seed = 1, damp = false): Float32Array {
  let x: Float32Array;
  if (!damp) x = renderNotes(notes, { sampleRate: SR, duration, timbre, seed });
  else {
    // each note released (damper) after `gain`-encoded length: use 0.45 s
    x = new Float32Array(Math.round(duration * SR));
    notes.forEach((n, i) => {
      const seg = renderNotes([n], { sampleRate: SR, duration, timbre, seed: seed + i });
      const off = Math.round((n.onset + 0.45) * SR);
      for (let k = 0; k < x.length; k++) x[k] += k < off ? seg[k] : seg[k] * Math.exp(-(k - off) / (0.03 * SR));
    });
  }
  normalise(x, -24, Math.round(notes[0].onset * SR), Math.round((notes[0].onset + 1) * SR));
  addNoise(x, -75, "white", seed + 1);
  addNoise(x, -54, "pink", seed + 2);
  return x;
}
const block = (midis: number[], cents = 0): NoteSpec[] => midis.map((midi) => ({ midi, onset: 0.4, cents }));
const arp = (midis: number[], step: number): NoteSpec[] => midis.map((midi, i) => ({ midi, onset: 0.4 + i * step }));

function run(expected: ExpectedChordInput, x: Float32Array, opts: ExpectedChordOptions = {}, hook?: (d: ExpectedChordDetector, tMs: number) => void) {
  const matches: ExpectedChordResult[] = [];
  const d = new ExpectedChordDetector(expected, { ...opts, onMatch: (r) => matches.push(r) });
  const results: ExpectedChordResult[] = [];
  const chunk = 1024;
  for (let i = 0; i < x.length; i += chunk) {
    hook?.(d, (i / SR) * 1000);
    results.push(...d.processPcm(x.subarray(i, i + chunk), SR));
  }
  return { matches, results, last: results[results.length - 1], best: results.find((r) => r.status === "matched") ?? results[results.length - 1] };
}

describe("ExpectedChordDetector: block chords", () => {
  it("matches a block C major with both detectors agreeing", () => {
    const { matches, best } = run("C", signal(block([60, 64, 67]), "piano", 2));
    expect(matches).toHaveLength(1);
    expect(best.status).toBe("matched");
    expect(best.agreement).toBe("agree");
    expect(best.mode).toBe("block");
    expect(best.style.block).toBeGreaterThanOrEqual(60);
    expect(best.style.block + best.style.broken).toBe(100);
    expect(best.matchConfidence).toBeGreaterThanOrEqual(80);
    expect(Number.isInteger(best.matchConfidence)).toBe(true);
    expect(best.detectedChord?.symbol).toBe("C");
    expect(best.chordId.expectedRank).toBe(1);
    expect(best.missing).toEqual([]);
    expect(best.timeToMatchMs).toBeLessThan(600);
  });

  it("reports the notes heard now and over the attempt, spelled for the expected chord", () => {
    const { best } = run("Bbmaj7", signal(block([58, 62, 65, 69]), "piano", 2));
    expect(best.status).toBe("matched");
    expect(best.notes.map((n) => n.name).sort()).toEqual(["A4", "Bb3", "D4", "F4"]);
    expect(best.notes.every((n) => n.confidence >= 0 && n.confidence <= 100 && Number.isInteger(n.confidence))).toBe(true);
    expect(best.heardNotes.map((n) => n.spelled)).toContain("Bb");
    expect(best.detectedChord?.symbol).toBe("Bbmaj7");
    expect(best.detectedChord?.alternatives.length).toBeGreaterThan(0);
  });

  it("matches a +40 cent detuned G major (tuning compensation)", () => {
    const { best } = run("G", signal(block([55, 59, 62, 67], 40), "guitar", 2));
    expect(best.status).toBe("matched");
  });

  it("matches a low-register A minor root position", () => {
    const { best } = run("Am", signal(block([45, 48, 52]), "piano", 2));
    expect(best.status).toBe("matched");
  });
});

describe("ExpectedChordDetector: broken and one-note-at-a-time", () => {
  it("matches an arpeggiated C major (ringing notes) as broken", () => {
    const { best } = run("C", signal(arp([60, 64, 67, 72], 0.3), "piano", 3));
    expect(best.status).toBe("matched");
    expect(best.mode === "broken" || best.mode === "single-notes").toBe(true);
    expect(best.style.broken).toBeGreaterThan(50);
    expect(best.heard.map((h) => h.pc).sort((a, b) => a - b)).toEqual([0, 4, 7]);
    expect(best.heard[0].firstAt).toBeLessThan(best.heard[2].firstAt);
  });

  it("matches C E G played one at a time with damped notes as single notes", () => {
    const { best } = run("C", signal(arp([60, 64, 67], 0.6), "piano", 3, 1, true));
    expect(best.status).toBe("matched");
    expect(best.mode).toBe("single-notes");
  });
});

describe("ExpectedChordDetector: rejects", () => {
  it("does not match two of three tones (partial)", () => {
    const { matches, last } = run("C", signal(block([60, 64]), "piano", 2));
    expect(matches).toHaveLength(0);
    expect(last.status).toBe("partial");
    expect(last.missing).toEqual([7]);
    expect(last.missingNames).toEqual(["G"]);
  });

  it("does not match the relative minor and names what is wrong", () => {
    const { matches, last } = run("C", signal(block([57, 60, 64]), "piano", 2));
    expect(matches).toHaveLength(0);
    expect(last.status).toBe("mismatch");
    expect(last.extra).toContain(9);
    expect(last.missing).toContain(7);
  });

  it("does not match a single sung note for its major triad", () => {
    const { matches } = run("D", signal([{ midi: 50, onset: 0.4 }], "voice", 2));
    expect(matches).toHaveLength(0);
  });

  it("does not match a superset (Cmaj7 played, C expected)", () => {
    const { matches, last } = run("C", signal(block([60, 64, 67, 71]), "piano", 2));
    expect(matches).toHaveLength(0);
    expect(last.extra).toEqual([11]);
  });

  it("does not match C for a Cadd9 whose 9th decays (a wrong note stays wrong for the attempt)", () => {
    const { matches } = run("C", signal(block([60, 64, 67, 74]), "piano", 2.4, 77));
    expect(matches).toHaveLength(0);
  });

  it("stays listening on room noise", () => {
    const x = new Float32Array(3 * SR);
    addNoise(x, -40, "pink", 5);
    const { matches, last } = run("C", x);
    expect(matches).toHaveLength(0);
    expect(last.status).toBe("listening");
  });

  it("ignores the app's own playback (and its tail)", () => {
    const x = signal(block([60, 64, 67]), "piano", 3.5);
    const { matches, last } = run("C", x, {}, (d, t) => d.setPlaybackActive(t >= 300 && t < 1500));
    expect(matches).toHaveLength(0);
    expect(last.status).toBe("listening");
  });

  it("still matches the learner playing after the app's playback ends", () => {
    const notes = [...block([60, 64, 67]), ...block([60, 64, 67]).map((n) => ({ ...n, onset: 2.4 }))];
    const { matches } = run("C", signal(notes, "piano", 4), {}, (d, t) => d.setPlaybackActive(t >= 300 && t < 1600));
    expect(matches).toHaveLength(1);
    expect(matches[0].t).toBeGreaterThan(2400);
  });
});

describe("ExpectedChordDetector: ambiguity and inversions", () => {
  it("accepts Am7 voicing for an expected C6 (same notes) and notes the naming disagreement", () => {
    const { best } = run("C6", signal(block([57, 60, 64, 67]), "piano", 2));
    expect(best.status).toBe("matched");
    expect(best.chordId.sameNotes).toBe(true);
    expect(best.messages.join(" ")).toMatch(/same notes/i);
  });

  it("rejects Am7 voicing when C6 is expected with a C bass", () => {
    const { matches, last } = run({ symbol: "C6", bass: "C" }, signal(block([45, 60, 64, 67]), "piano", 2));
    expect(matches).toHaveLength(0);
    expect(last.inversionMatch).toBe(false);
    expect(last.bass?.name).toBe("A");
  });

  it("matches a first inversion C/E and reports the bass", () => {
    const { best } = run("C/E", signal(block([52, 55, 60]), "piano", 2));
    expect(best.status).toBe("matched");
    expect(best.inversionMatch).toBe(true);
    expect(best.bass?.pc).toBe(4);
  });
});

describe("ExpectedChordDetector: attempts", () => {
  it("fires onMatch once per attempt and re-arms after silence", () => {
    const one = signal(block([60, 64, 67]), "piano", 1.6, 3, true);
    const gap = new Float32Array(Math.round(1.5 * SR));
    addNoise(gap, -75, "white", 9);
    const x = new Float32Array(one.length * 2 + gap.length);
    x.set(one, 0);
    x.set(gap, one.length);
    x.set(one, one.length + gap.length);
    const { matches } = run("C", x);
    expect(matches).toHaveLength(2);
  });

  it("accepts pitch classes from a resolver instead of a symbol", () => {
    const { best } = run({ pitchClasses: [0, 4, 7], root: 0, name: "C" }, signal(block([60, 64, 67]), "piano", 2));
    expect(best.status).toBe("matched");
  });
});
