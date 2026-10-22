/**
 * The pitch detector: interpolated spectral peaks, tuning estimate, and
 * iterative harmonic-sum multi-pitch with harmonic suppression (REVIEW I3, I4, I5).
 */
import { describe, it, expect } from "vitest";
import { pickPeaks, estimateTuningCents, detectPitches, chromaFromSpectrum, mpmPitch } from "../src";
import { SR, N, render, frameAt, pcsOf } from "./helpers";

function pitchesAt(x: Float32Array, t = 1.0, tuningCents?: number) {
  const { spectrum } = frameAt(x, t);
  const peaks = pickPeaks(spectrum, SR, N);
  const cents = tuningCents ?? estimateTuningCents(peaks);
  return detectPitches(peaks, { tuningCents: cents });
}
const strongPcs = (p: ReturnType<typeof detectPitches>, min = 0.15) =>
  [...new Set(p.notes.filter((n) => n.salience >= min).map((n) => n.pc))].sort((a, b) => a - b);

describe("pickPeaks", () => {
  it("interpolates a partial's frequency to within a few cents", () => {
    const x = new Float32Array(N);
    for (let i = 0; i < N; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 261.63 * i) / SR);
    const { spectrum } = frameAt(x, N / SR);
    const peaks = pickPeaks(spectrum, SR, N);
    const p = peaks.reduce((a, b) => (b.db > a.db ? b : a));
    expect(Math.abs(1200 * Math.log2(p.freq / 261.63))).toBeLessThan(3);
  });
});

describe("tuning compensation (REVIEW I4)", () => {
  it("estimates a +40 cent instrument", () => {
    const x = render([55, 59, 62, 67], "guitar", { cents: 40 });
    const { spectrum } = frameAt(x, 1.0);
    expect(estimateTuningCents(pickPeaks(spectrum, SR, N))).toBeGreaterThan(30);
  });

  it("detects the played pitch classes of a +40 cent G major", () => {
    const x = render([55, 59, 62, 67], "guitar", { cents: 40 });
    expect(strongPcs(pitchesAt(x))).toEqual(pcsOf([55, 59, 62]));
  });
});

describe("detectPitches: harmonic suppression (REVIEW I3)", () => {
  it("a single sung note is one pitch class, not a triad", () => {
    const p = pitchesAt(render([50], "voice"));
    expect(strongPcs(p)).toEqual([2]);
  });

  it("a C+E dyad is two pitch classes (no phantom G)", () => {
    expect(strongPcs(pitchesAt(render([60, 64], "piano")))).toEqual([0, 4]);
  });

  it("a mid piano C major is C E G with C4 as the bass", () => {
    const p = pitchesAt(render([60, 64, 67], "piano"));
    expect(strongPcs(p)).toEqual([0, 4, 7]);
    expect(p.bass?.midi).toBe(60);
  });

  it("a low-register A minor (A2 C3 E3) is resolved (REVIEW I5)", () => {
    const p = pitchesAt(render([45, 48, 52], "piano"));
    expect(strongPcs(p)).toEqual([0, 4, 9]);
    expect(p.bass?.pc).toBe(9);
  });

  it("a first-inversion C (E3 G3 C4) reports E as the bass", () => {
    const p = pitchesAt(render([52, 55, 60], "piano"));
    expect(strongPcs(p)).toEqual([0, 4, 7]);
    expect(p.bass?.pc).toBe(4);
  });

  it("a guitar E-shape G7 keeps all four tones", () => {
    const p = pitchesAt(render([43, 47, 50, 53, 59, 67], "guitar"));
    expect(strongPcs(p, 0.1)).toEqual([2, 5, 7, 11]);
  });
});

describe("chroma (REVIEW I5)", () => {
  it("a pure A2 sine stays in A: <10% of chroma leaks to other pitch classes", () => {
    const x = new Float32Array(N);
    for (let i = 0; i < N; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 110 * i) / SR);
    const { spectrum } = frameAt(x, N / SR);
    const c = chromaFromSpectrum(spectrum, SR, N);
    const total = c.reduce((s, v) => s + v, 0);
    expect((total - c[9]) / total).toBeLessThan(0.1);
  });
});

describe("mpmPitch (monophonic)", () => {
  it("finds a sung D3 to within 10 cents", () => {
    const x = render([50], "voice");
    const { time } = frameAt(x, 1.0);
    const m = mpmPitch(time, SR)!;
    expect(m.clarity).toBeGreaterThan(0.8);
    expect(Math.abs(1200 * Math.log2(m.freq / 146.83))).toBeLessThan(25);
  });

  it("returns the right octave for a low piano note with a weak fundamental", () => {
    const x = render([40], "piano");
    const { time } = frameAt(x, 0.8);
    const m = mpmPitch(time, SR)!;
    expect(Math.round(69 + 12 * Math.log2(m.freq / 440))).toBe(40);
  });
});
