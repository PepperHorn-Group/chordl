/**
 * End-to-end smoke tests: synthetic audio through the real ChordListener via
 * the harness's spec-faithful fake AnalyserNode (harness/driver.ts).
 */
import { describe, it, expect } from "vitest";
import { FakeAnalyser } from "../harness/fakeAnalyser";
import { runListener } from "../harness/driver";
import { addNoise, normalise, renderNotes } from "../harness/synth";
import type { Timbre } from "../harness/synth";
import { chromaFromSpectrum, toChordSymbol } from "../src";

const SR = 48000;

function tone(notes: number[], timbre: Timbre, seed = 1): Float32Array {
  const x = renderNotes(notes.map((midi) => ({ midi, onset: 0.4 })), { sampleRate: SR, duration: 2, timbre, seed });
  normalise(x, -24, Math.round(0.4 * SR));
  addNoise(x, -75, "white", seed + 1);
  addNoise(x, -54, "pink", seed + 2);
  return x;
}

describe("FakeAnalyser mirrors the Web Audio spec", () => {
  it("a full-scale sine peaks at 20*log10(0.42/2) ≈ -13.6 dB (Blackman, 1/N)", () => {
    const n = 8192;
    const f = (100 * SR) / n; // exactly on bin 100
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * f * i) / SR);
    const a = new FakeAnalyser(x);
    a.fftSize = n;
    a.smoothingTimeConstant = 0;
    a.cursor = n;
    const out = new Float32Array(n / 2);
    a.getFloatFrequencyData(out);
    expect(out[100]).toBeCloseTo(20 * Math.log10(0.21), 1);
  });

  it("the legacy bin-sum chroma leaks low notes across pitch classes: a pure A2 sine puts >15% outside A", () => {
    // 8192-pt Blackman main lobe is ±3 bins (±17.6 Hz at 48 kHz); a semitone at 110 Hz is 6.5 Hz.
    const n = 8192;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 110 * i) / SR);
    const a = new FakeAnalyser(x);
    a.fftSize = n;
    a.smoothingTimeConstant = 0;
    a.cursor = n;
    const out = new Float32Array(n / 2);
    a.getFloatFrequencyData(out);
    const c = chromaFromSpectrum(out, SR, n, { method: "bins" });
    const total = c.reduce((s, v) => s + v, 0);
    expect(c.indexOf(1)).toBe(9);
    expect((total - c[9]) / total).toBeGreaterThan(0.15);
  });
});

describe("ChordListener end-to-end on synthetic audio", () => {
  it("names a mid-register piano C major", async () => {
    const { events } = await runListener(tone([60, 64, 67], "piano"), SR);
    expect(events.map((e) => toChordSymbol(e.chord))).toContain("C");
  });

  it("names a guitar-voiced G7 within 500 ms", async () => {
    const { events } = await runListener(tone([43, 47, 50, 55, 59, 65], "guitar"), SR);
    const g7 = events.find((e) => toChordSymbol(e.chord) === "G7");
    expect(g7).toBeDefined();
    expect(g7!.t - 0.4).toBeLessThan(0.5);
  });

  it("names a +40 cent guitar G7 correctly (tuning compensation, REVIEW I4)", async () => {
    const x = renderNotes([43, 47, 50, 55, 59, 65].map((midi, i) => ({ midi, onset: 0.4 + i * 0.012, cents: 40 })),
      { sampleRate: SR, duration: 2, timbre: "guitar", seed: 3 });
    normalise(x, -24, Math.round(0.4 * SR));
    addNoise(x, -54, "pink", 4);
    const { events } = await runListener(x, SR);
    expect(events.map((e) => toChordSymbol(e.chord))).toContain("G7");
  });

  it("names a C6 (C3 E3 G3 A3) as C6, not Am7, when the bass is C (bass-aware ties)", async () => {
    const { events } = await runListener(tone([48, 52, 55, 57], "piano"), SR);
    expect(events.map((e) => toChordSymbol(e.chord))[0]).toBe("C6");
  });

  it("passes the frame analysis (pitches, bass, tuning) to onFrame", async () => {
    const { frames } = await runListener(tone([60, 64, 67], "piano"), SR);
    const late = frames.filter((f) => f.t > 1)[0];
    expect(late.analysis?.pitches.bass?.pc).toBe(0);
  });

  it("stays silent on room noise", async () => {
    const x = new Float32Array(5 * SR);
    addNoise(x, -40, "pink", 9);
    const { events } = await runListener(x, SR);
    expect(events).toHaveLength(0);
  });

  it("does not report a chord for a single sung note (harmonics 3 and 5 read as a major triad) — REVIEW I3", async () => {
    const { events } = await runListener(tone([50], "voice"), SR);
    expect(events).toHaveLength(0);
  });

  it("does not report a full triad for a two-note dyad (C+E) — REVIEW I3", async () => {
    const { events } = await runListener(tone([60, 64], "piano"), SR);
    expect(events.map((e) => toChordSymbol(e.chord))).not.toContain("C");
  });

  it("reports nothing while the app's own playback is sounding (suppressWhile, REVIEW I7)", async () => {
    const { events } = await runListener(tone([60, 64, 67], "piano"), SR, { suppressWhile: () => true });
    expect(events).toHaveLength(0);
  });

  it("re-emits a chord struck again legato (damped 50 ms before the re-strike, REVIEW C2)", async () => {
    const total = 3.2;
    const x = new Float32Array(Math.round(total * SR));
    for (const [i, onset] of [[0, 0.4], [1, 1.6]] as const) {
      const seg = renderNotes([60, 64, 67].map((midi) => ({ midi, onset })), { sampleRate: SR, duration: total, timbre: "piano", seed: 10 + i });
      const s0 = Math.round(onset * SR), s1 = Math.round((onset + 1.15) * SR);
      for (let k = s0; k < x.length; k++) x[k] += seg[k] * (k < s1 ? 1 : Math.exp(-(k - s1) / (0.03 * SR)));
    }
    normalise(x, -24, Math.round(0.4 * SR));
    addNoise(x, -54, "pink", 3);
    const { events } = await runListener(x, SR);
    expect(events.filter((e) => toChordSymbol(e.chord) === "C")).toHaveLength(2);
    const off = await runListener(x, SR, { reemitOnOnset: false });
    expect(off.events.filter((e) => toChordSymbol(e.chord) === "C")).toHaveLength(1);
  });
});
