import { describe, it, expect } from "vitest";
import { parseChordSymbol, spellChord, spellPitchClass, samePitchClassSet, toChordSymbol, matchChord } from "../src";

describe("parseChordSymbol (REVIEW I2: flats and spelled chords are accepted)", () => {
  it("parses flat and sharp roots to the same pitch classes", () => {
    expect(parseChordSymbol("Bbmaj7")!.pitchClasses).toEqual([10, 2, 5, 9]);
    expect(parseChordSymbol("A#maj7")!.pitchClasses).toEqual([10, 2, 5, 9]);
    expect(parseChordSymbol("Ebm")!.root).toBe(3);
  });

  it("marks the perfect fifth optional, but not an altered fifth", () => {
    const c = parseChordSymbol("C7")!;
    expect(c.required).toEqual([0, 4, 10]);
    expect(c.optional).toEqual([7]);
    expect(parseChordSymbol("Cdim")!.optional).toEqual([]);
    expect(parseChordSymbol("Caug")!.required).toEqual([0, 4, 8]);
  });

  it("knows the catalogue qualities (add9, 9, 6/9, 13, sus2, 7sus4, mMaj7, 5)", () => {
    expect(parseChordSymbol("Cadd9")!.pitchClasses).toEqual([0, 4, 7, 2]);
    expect(parseChordSymbol("C9")!.pitchClasses).toEqual([0, 4, 7, 10, 2]);
    expect(parseChordSymbol("C6/9")!.pitchClasses).toEqual([0, 4, 7, 9, 2]);
    expect(parseChordSymbol("C13")!.optional).toEqual(expect.arrayContaining([7, 2]));
    expect(parseChordSymbol("Csus2")!.pitchClasses).toEqual([0, 2, 7]);
    expect(parseChordSymbol("C7sus4")!.pitchClasses).toEqual([0, 5, 7, 10]);
    expect(parseChordSymbol("CmMaj7")!.pitchClasses).toEqual([0, 3, 7, 11]);
    expect(parseChordSymbol("C5")!.pitchClasses).toEqual([0, 7]);
    expect(parseChordSymbol("C°7")!.pitchClasses).toEqual([0, 3, 6, 9]);
  });

  it("reads a slash bass", () => {
    const c = parseChordSymbol("C/E")!;
    expect(c.bass).toBe(4);
    expect(c.symbol).toBe("C/E");
  });

  it("returns null for junk", () => {
    expect(parseChordSymbol("H7")).toBeNull();
    expect(parseChordSymbol("Cxyz")).toBeNull();
  });
});

describe("spelling", () => {
  it("spells chord tones by letter (Eb not D#, dim7 with the 6th)", () => {
    expect(spellChord("Cm")).toEqual(["C", "Eb", "G"]);
    expect(spellChord("Ab")).toEqual(["Ab", "C", "Eb"]);
    expect(spellChord("F#")).toEqual(["F#", "A#", "C#"]);
    expect(spellChord("Cdim7")).toEqual(["C", "Eb", "Gb", "A"]);
  });

  it("spells a loose pitch class for a key context", () => {
    expect(spellPitchClass(3)).toBe("Eb");
    expect(spellPitchClass(3, { root: 4, quality: "maj" })).toBe("D#"); // E major
    expect(spellPitchClass(6, { root: 3, quality: "min" })).toBe("Gb"); // Eb minor
  });

  it("toChordSymbol keeps sharp spelling by default and can spell for the chord library", () => {
    const [top] = matchChord([0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0]); // Bb D F
    expect(toChordSymbol(top)).toBe("A#");
    expect(toChordSymbol(top, { spelling: "pop" })).toBe("Bb");
    expect(toChordSymbol(top, { spelling: "flat" })).toBe("Bb");
  });

  it("compares chord symbols by pitch-class set", () => {
    expect(samePitchClassSet("Bb7", "A#7")).toBe(true);
    expect(samePitchClassSet("C6", "Am7")).toBe(true);
    expect(samePitchClassSet("C", "Cmaj7")).toBe(false);
  });
});
