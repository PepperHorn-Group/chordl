import { chordSpelling } from "../src/catalogue";
import { describe, expect, it } from "vitest";
import { explodedVoicing, handsWindow, HANDS_WINDOW } from "../src/hands";
import { keyIndicesFor } from "../src/keyboard-window";
import { ROOTS, chordTypeById } from "../src/catalogue";
import { slashChordsForBass } from "../src/slash";

/** Names and semitones, the shape every case below asserts. */
function shape(chord: string) {
  const v = explodedVoicing(chord);
  if (!v) return undefined;
  return { lh: v.lh.map((t) => t.name), rh: v.rh.map((t) => t.name), semis: v.rh.map((t) => t.semitone) };
}

describe("explodedVoicing", () => {
  it("C", () => expect(shape("C")).toEqual({ lh: ["C"], rh: ["E", "G"], semis: [4, 7] }));
  it("Cm", () => expect(shape("Cm")).toEqual({ lh: ["C"], rh: ["Eb", "G"], semis: [3, 7] }));
  it("Cdim", () => expect(shape("Cdim")?.rh).toEqual(["Eb", "Gb"]));
  it("Caug", () => expect(shape("Caug")?.rh).toEqual(["E", "G#"]));
  it("Csus4", () => expect(shape("Csus4")?.rh).toEqual(["F", "G"]));
  it("Csus2", () => expect(shape("Csus2")?.rh).toEqual(["D", "G"]));
  it("C6", () => expect(shape("C6")?.rh).toEqual(["E", "A"]));
  it("C7", () => expect(shape("C7")).toEqual({ lh: ["C"], rh: ["E", "Bb"], semis: [4, 10] }));
  it("Cmaj7", () => expect(shape("Cmaj7")?.rh).toEqual(["E", "B"]));
  it("Cm7", () => expect(shape("Cm7")?.rh).toEqual(["Eb", "Bb"]));
  it("Cm7b5", () => expect(shape("Cm7b5")?.rh).toEqual(["Eb", "Bb"]));
  it("Cdim7 takes the catalogue's spelling of the 7th", () => {
    const seventh = chordSpelling("Cdim7")[3];
    expect(shape("Cdim7")?.rh).toEqual(["Eb", seventh]);
  });
  it("C/E", () => expect(shape("C/E")).toEqual({ lh: ["E"], rh: ["G", "C"], semis: [3, 8] }));
  it("C/G", () => expect(shape("C/G")).toEqual({ lh: ["G"], rh: ["C", "E"], semis: [5, 9] }));
  it("C/D keeps the normal pair over a foreign bass", () =>
    expect(shape("C/D")).toEqual({ lh: ["D"], rh: ["E", "G"], semis: [2, 5] }));
  // Slash chords X/B: the bass, the 3rd of X (or its sus tone) and the 5th of
  // X, or X's 7th (6th on a 6 chord) instead of the 5th. A bass that is one of
  // those two gives its R.H. place to X's root, so no tone is doubled.
  it("D/F# gives the 3rd's place to the root", () =>
    expect(shape("D/F#")).toEqual({ lh: ["F#"], rh: ["A", "D"], semis: [3, 8] }));
  it("Cmaj7/B gives the 7th's place to the root", () =>
    expect(shape("Cmaj7/B")).toEqual({ lh: ["B"], rh: ["C", "E"], semis: [1, 5] }));
  it("Am7/G gives the 7th's place to the root", () =>
    expect(shape("Am7/G")).toEqual({ lh: ["G"], rh: ["A", "C"], semis: [2, 5] }));
  it("C7/E gives the 3rd's place to the root and keeps the 7th", () =>
    expect(shape("C7/E")).toEqual({ lh: ["E"], rh: ["Bb", "C"], semis: [6, 8] }));
  it("C7/G keeps the 3rd and the 7th over the 5th", () =>
    expect(shape("C7/G")).toEqual({ lh: ["G"], rh: ["Bb", "E"], semis: [3, 9] }));
  it("Cm7/G keeps the 3rd and the 7th over the 5th", () =>
    expect(shape("Cm7/G")?.rh).toEqual(["Bb", "Eb"]));
  it("C6/G keeps the 3rd and the 6th", () => expect(shape("C6/G")?.rh).toEqual(["A", "E"]));
  it("C6/A gives the 6th's place to the root", () => expect(shape("C6/A")?.rh).toEqual(["C", "E"]));
  it("Fsus4/G takes the sus tone for the 3rd", () =>
    expect(shape("Fsus4/G")).toEqual({ lh: ["G"], rh: ["Bb", "C"], semis: [3, 5] }));
  it("Fsus4/Bb gives the sus tone's place to the root", () =>
    expect(shape("Fsus4/Bb")?.rh).toEqual(["C", "F"]));
  it("Cdim7/A gives the 7th's place to the root", () =>
    expect(shape("Cdim7/A")).toMatchObject({ lh: ["A"], rh: ["C", "Eb"] }));
  it("Caug/Ab spells the bass as written", () =>
    expect(shape("Caug/Ab")).toEqual({ lh: ["Ab"], rh: ["C", "E"], semis: [4, 8] }));
  it.each(["Cadd9/E", "C9/E", "Cadd9/D", "C9/Bb"])(
    "%s is undefined: the 3rd and 5th/7th would leave out the 9th that names it", (c) =>
      expect(explodedVoicing(c)).toBeUndefined());
  it("C7/D keeps the normal pair over a foreign bass", () =>
    expect(shape("C7/D")).toEqual({ lh: ["D"], rh: ["E", "Bb"], semis: [2, 8] }));
  it("Bb7", () => expect(shape("Bb7")).toMatchObject({ lh: ["Bb"], rh: ["D", "Ab"] }));
  it("carries the sharp identity alongside the display name", () =>
    expect(explodedVoicing("Bb")?.lh[0]).toEqual({ name: "Bb", pc: "A#", semitone: 0 }));
  it.each(["C9", "C5", "Cadd9", "H", ""])("%j is undefined", (c) =>
    expect(explodedVoicing(c)).toBeUndefined());
  it.each(["C", "Cm", "Cdim", "Caug", "Csus2", "Csus4", "C6", "Cm6", "C7", "Cmaj7", "Cm7", "Cm7b5", "Cdim7",
    "CmMaj7", "C/E", "C/G", "C/D", "C7/D", "Bb7", "F#m7", "Ab/C", "G/B", "C7/E", "Cmaj7/B", "Am7/G",
    "D/F#", "Fsus4/G"])("%s puts the R.H. in the octave above the bass", (c) => {
    const v = explodedVoicing(c)!;
    expect(v.lh).toHaveLength(1);
    expect(v.rh).toHaveLength(2);
    for (const t of v.rh) expect(t.semitone).toBeGreaterThanOrEqual(1);
    for (const t of v.rh) expect(t.semitone).toBeLessThanOrEqual(11);
  });
  it("exports the window", () => expect(HANDS_WINDOW).toEqual({ whiteKeys: 14, minContextKeys: 3 }));
});

describe("handsWindow", () => {
  const roots = ["C", "C#", "Db", "D", "D#", "Eb", "E", "F", "F#", "Gb", "G", "G#", "Ab", "A", "A#", "Bb", "B"];
  const chords = [
    ...roots.flatMap((r) => ["", "m", "7", "m7", "maj7"].map((q) => r + q)),
    "C/E", "C/G", "C/D", "C7/E", "Cmaj7/B", "Am7/G", "D/F#", "Fsus4/G", "C#maj7/B#",
  ];

  it.each(chords)("%s fits the window with the L.H. bass leftmost", (chord) => {
    const { window } = handsWindow(chord);
    expect(window.size).toBe(14);
    expect(window.padLeft).toBeGreaterThanOrEqual(3);
    expect(window.padRight).toBeGreaterThanOrEqual(3);
    const [first, ...rest] = keyIndicesFor(window, "exact");
    for (const i of rest) expect(first).toBeLessThan(i);
  });

  it("voices every catalogue slash chord whose upper chord has an exploded voicing, doubling nothing", () => {
    let n = 0;
    for (const bass of ROOTS) {
      for (const s of slashChordsForBass(bass)) {
        const upper = s.upperRoot + chordTypeById(s.upperType)!.symbol;
        if (!explodedVoicing(upper)) {
          expect(explodedVoicing(s.symbol), s.symbol).toBeUndefined();
          continue;
        }
        const v = explodedVoicing(s.symbol)!;
        expect(v, s.symbol).toBeDefined();
        const pcs = [...v.lh, ...v.rh].map((t) => t.pc);
        expect(new Set(pcs).size, s.symbol).toBe(3);
        const { window } = handsWindow(s.symbol);
        expect(window.padLeft, s.symbol).toBeGreaterThanOrEqual(3);
        expect(window.padRight, s.symbol).toBeGreaterThanOrEqual(3);
        n++;
      }
    }
    expect(n).toBe(13 * 168);
  });

  it("throws naming the chord when the chord has no exploded voicing", () => {
    expect(() => handsWindow("C9")).toThrow('face "keyboard-hands" cannot print "C9"');
  });
});
