/**
 * Known defects and characterised behaviour found in the REVIEW.md pass.
 *
 * `it.fails` tests assert the behaviour we *want*; they pass today because the
 * assertion fails. When a fix lands, vitest reports them as unexpectedly
 * passing — flip them to `it` then. Plain `it` tests pin current behaviour
 * that is by design but surprising (symmetric chords, tie-breaks).
 */
import { describe, it, expect } from "vitest";
import { ChordStabilizer, SequenceFollower, matchChord, toChordSymbol } from "../src";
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
  it.fails("a held chord advances the follower with useFollowAlong's config", () => {
    // useFollowAlong: ChordListener(confirmFrames 3) -> onChord -> SequenceFollower(confirmFrames 2).
    // onChord fires once per *new* stable chord, so the follower's second
    // agreeing "frame" never arrives while the chord is held.
    const stab = new ChordStabilizer({ confirmFrames: 3, minConfidence: 0.86 });
    const follower = new SequenceFollower({
      sequence: [{ chord: "C", page: 1 }, { chord: "G7", page: 1 }, { chord: "F", page: 2 }],
      confirmFrames: 2,
    });
    let advanced = false;
    for (let i = 0; i < 30; i++) { // ~2 s of G7 at 66.7 ms/frame
      const { stable, changed } = stab.update(cand("G", "7", 7));
      if (changed && stable) advanced = follower.onChordDetected(toChordSymbol(stable)).advanced || advanced;
    }
    expect(advanced).toBe(true);
  });
});

describe("ChordStabilizer release (REVIEW C2)", () => {
  it.fails("re-emits a chord that is struck again after silence", () => {
    const s = new ChordStabilizer({ confirmFrames: 3 });
    const C = cand("C", "");
    for (let i = 0; i < 3; i++) s.update(C);
    for (let i = 0; i < 15; i++) s.update(null); // 1 s of silence
    let again = false;
    for (let i = 0; i < 3; i++) again = s.update(C).changed || again;
    expect(again).toBe(true);
  });

  it.fails("forgets the held chord after sustained silence", () => {
    const s = new ChordStabilizer({ confirmFrames: 3 });
    for (let i = 0; i < 3; i++) s.update(cand("C", ""));
    for (let i = 0; i < 60; i++) s.update(null); // 4 s
    expect(s.current()).toBeNull();
  });

  it("one low-confidence frame restarts the confirmation run (no hysteresis)", () => {
    const s = new ChordStabilizer({ confirmFrames: 3 });
    s.update(cand("C", ""));
    s.update(cand("C", ""));
    s.update(null);
    expect(s.update(cand("C", "")).changed).toBe(false);
  });
});

describe("open-ended naming of pitch-set-ambiguous chords (REVIEW I1)", () => {
  it.fails("Csus2 is named Csus2", () => {
    expect(top(0, [0, 2, 7])).toBe("Csus2");
  });

  it("Csus2 is named Gsus4 today (sus4 precedes sus2 in CHORD_TEMPLATES)", () => {
    expect(top(0, [0, 2, 7])).toBe("Gsus4");
  });

  it("C6 is named Am7, Cm6 is named Am7b5", () => {
    expect(top(0, [0, 4, 7, 9])).toBe("Am7");
    expect(top(0, [0, 3, 7, 9])).toBe("Am7b5");
  });

  it("symmetric chords take the lowest pitch-class index as root, not the played root", () => {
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
