/**
 * Known defects and characterised behaviour found in the REVIEW.md pass.
 *
 * `it.fails` tests assert the behaviour we *want*; they pass today because the
 * assertion fails. When a fix lands, vitest reports them as unexpectedly
 * passing — flip them to `it` then. Plain `it` tests pin current behaviour
 * that is by design but surprising (symmetric chords, tie-breaks).
 */
import { describe, it, expect } from "vitest";
import { ChordStabilizer, FOLLOW_ALONG_DEFAULTS, SequenceFollower, matchChord, toChordSymbol } from "../src";
import type { ChordCandidate } from "../src";

function chromaFor(root: number, offsets: number[]): number[] {
  const v = new Array(12).fill(0);
  for (const off of offsets) v[(root + off) % 12] = 1;
  return v;
}
const top = (root: number, offsets: number[]) => toChordSymbol(matchChord(chromaFor(root, offsets), 1)[0]);
const cand = (rootName: string, symbolSuffix: string, root = 0): ChordCandidate => ({
  root, rootName, quality: symbolSuffix || "maj", label: "", symbolSuffix, confidence: 0.99,
});

describe("follow-along: stabilizer and follower double-gate (REVIEW C1)", () => {
  const sequence = [{ chord: "C", page: 1 }, { chord: "G7", page: 1 }, { chord: "F", page: 2 }];
  const wire = () => {
    const stab = new ChordStabilizer(FOLLOW_ALONG_DEFAULTS.listener);
    const follower = new SequenceFollower({ sequence, ...FOLLOW_ALONG_DEFAULTS.follower });
    let advanced = false;
    const feed = (c: ChordCandidate | null) => {
      const { stable, changed } = stab.update(c);
      if (changed && stable) advanced = follower.onChordDetected(toChordSymbol(stable)).advanced || advanced;
    };
    return { feed, advanced: () => advanced, follower };
  };

  it("a held chord advances the follower with useFollowAlong's config", () => {
    // useFollowAlong: ChordListener -> onChord (already debounced) -> SequenceFollower.
    const w = wire();
    for (let i = 0; i < 30; i++) w.feed(cand("G", "7", 7)); // ~2 s of G7 at 66.7 ms/frame
    expect(w.advanced()).toBe(true);
  });

  it("G7, a misread, then G7 again still advances", () => {
    const w = wire();
    for (let i = 0; i < 4; i++) w.feed(cand("G", "7", 7));
    for (let i = 0; i < 4; i++) w.feed(cand("D", "m", 2));
    for (let i = 0; i < 4; i++) w.feed(cand("G", "7", 7));
    expect(w.follower.position).toBe(1);
  });

  it("matches enharmonic spellings by pitch class (Bb7 expected, A#7 detected)", () => {
    const f = new SequenceFollower({ sequence: [{ chord: "F", page: 1 }, { chord: "Bb7", page: 1 }] });
    expect(f.onChordDetected("A#7").advanced).toBe(true);
  });
});

describe("ChordStabilizer release (REVIEW C2)", () => {
  it("re-emits a chord that is struck again after silence", () => {
    const s = new ChordStabilizer({ confirmFrames: 3 });
    const C = cand("C", "");
    for (let i = 0; i < 3; i++) s.update(C);
    for (let i = 0; i < 15; i++) s.update(null); // 1 s of silence
    let again = false;
    for (let i = 0; i < 3; i++) again = s.update(C).changed || again;
    expect(again).toBe(true);
  });

  it("forgets the held chord after sustained silence", () => {
    const s = new ChordStabilizer({ confirmFrames: 3 });
    for (let i = 0; i < 3; i++) s.update(cand("C", ""));
    for (let i = 0; i < 60; i++) s.update(null); // 4 s
    expect(s.current()).toBeNull();
  });

  it("tolerates one low-confidence frame inside a confirmation run (REVIEW I8)", () => {
    const s = new ChordStabilizer({ confirmFrames: 3 });
    s.update(cand("C", ""));
    s.update(cand("C", ""));
    s.update(null);
    expect(s.update(cand("C", "")).changed).toBe(true);
  });

  it("two low-confidence frames still restart the run", () => {
    const s = new ChordStabilizer({ confirmFrames: 3 });
    s.update(cand("C", ""));
    s.update(cand("C", ""));
    s.update(null);
    s.update(null);
    expect(s.update(cand("C", "")).changed).toBe(false);
  });

  it("re-emits the held chord after restrike() (a legato re-strike with no silence)", () => {
    const s = new ChordStabilizer({ confirmFrames: 2 });
    const C = cand("C", "");
    s.update(C);
    expect(s.update(C).changed).toBe(true);
    s.restrike();
    s.update(C);
    expect(s.update(C).changed).toBe(true);
    expect(s.update(C).changed).toBe(false);
  });

  it("reports the release once, on the frame the held chord is dropped", () => {
    const s = new ChordStabilizer({ confirmFrames: 1, releaseFrames: 4 });
    s.update(cand("C", ""));
    const rel = [0, 1, 2, 3, 4, 5].map(() => s.update(null).released);
    expect(rel).toEqual([false, false, false, true, false, false]);
  });

  it("holds G7 when its 7th decays and the frame reads G (subset hold, REVIEW I8)", () => {
    const s = new ChordStabilizer({ confirmFrames: 2 });
    const g7: ChordCandidate = { ...cand("G", "7", 7), pitchClasses: [7, 11, 2, 5] };
    const g: ChordCandidate = { ...cand("G", "", 7), pitchClasses: [7, 11, 2] };
    s.update(g7);
    expect(s.update(g7).changed).toBe(true);
    for (let i = 0; i < 5; i++) expect(s.update(g).changed).toBe(false);
    expect(s.current()?.symbolSuffix).toBe("7");
  });

  it("a challenger within holdMargin of the held chord does not take over", () => {
    const s = new ChordStabilizer({ confirmFrames: 2, holdMargin: 0.03 });
    const c = { ...cand("C", ""), confidence: 0.95 };
    s.update(c);
    s.update(c);
    const am = { ...cand("A", "m", 9), confidence: 0.96 };
    const heldAlt = { ...c, confidence: 0.94 };
    for (let i = 0; i < 4; i++) expect(s.update(am, [am, heldAlt]).changed).toBe(false);
    expect(s.current()?.rootName).toBe("C");
  });
});

describe("open-ended naming of pitch-set-ambiguous chords (REVIEW I1)", () => {
  it("Csus2 is named Csus2", () => {
    expect(top(0, [0, 2, 7])).toBe("Csus2");
  });

  it("with a known bass, ties go to the chord rooted on the bass (Gsus4 over G, C6 over C, Bdim7 over B)", () => {
    const named = (root: number, offsets: number[], bass: number) =>
      toChordSymbol(matchChord(chromaFor(root, offsets), 1, { bass })[0]);
    expect(named(7, [0, 5, 7], 7)).toBe("Gsus4");
    expect(named(0, [0, 4, 7, 9], 0)).toBe("C6");
    expect(named(11, [0, 3, 6, 9], 11)).toBe("Bdim7");
    expect(named(4, [0, 4, 8], 4)).toBe("Eaug");
  });

  it("C6 is named Am7, Cm6 is named Am7b5", () => {
    expect(top(0, [0, 4, 7, 9])).toBe("Am7");
    expect(top(0, [0, 3, 7, 9])).toBe("Am7b5");
  });

  it("without a bass, symmetric chords take the lowest pitch-class index as root", () => {
    expect(top(11, [0, 3, 6, 9])).toBe("Ddim7"); // B dim7
    expect(top(4, [0, 4, 8])).toBe("Caug"); // E aug
    expect(top(8, [0, 4, 8])).toBe("Caug"); // Ab aug
  });

  it("Cadd9 cannot be named: it ties C with Csus2 and the triad wins", () => {
    const [a, b] = matchChord(chromaFor(0, [0, 2, 4, 7]), 2);
    expect(a.confidence).toBeCloseTo(b.confidence, 9);
    expect(toChordSymbol(a)).toBe("C");
  });

  it("roots are always sharp-spelled (A#, D#), which the chord library never uses", () => {
    expect(top(10, [0, 4, 7, 11])).toBe("A#maj7");
    expect(top(3, [0, 3, 7])).toBe("D#m");
  });
});
