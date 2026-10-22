import { FakeAnalyser } from "../harness/fakeAnalyser";
import { addNoise, normalise, renderNotes } from "../harness/synth";
import type { NoteSpec, Timbre } from "../harness/synth";

export const SR = 48000;
export const N = 8192;

/** Render notes (all struck at 0.4 s unless given) with a little noise. */
export function render(notes: Array<number | NoteSpec>, timbre: Timbre, opts: { seed?: number; duration?: number; cents?: number } = {}): Float32Array {
  const seed = opts.seed ?? 1;
  const specs = notes.map((n) => (typeof n === "number" ? { midi: n, onset: 0.4, cents: opts.cents ?? 0 } : { cents: opts.cents ?? 0, ...n }));
  const x = renderNotes(specs, { sampleRate: SR, duration: opts.duration ?? 2, timbre, seed });
  normalise(x, -24, Math.round(0.4 * SR));
  addNoise(x, -75, "white", seed + 1);
  addNoise(x, -54, "pink", seed + 2);
  return x;
}

/** The AnalyserNode spectrum (dB) and time-domain block at time `t` seconds. */
export function frameAt(x: Float32Array, t: number, smoothing = 0): { spectrum: Float32Array; time: Float32Array } {
  const a = new FakeAnalyser(x);
  a.fftSize = N;
  a.smoothingTimeConstant = smoothing;
  a.cursor = Math.round(t * SR);
  const spectrum = new Float32Array(N / 2);
  a.getFloatFrequencyData(spectrum);
  const time = new Float32Array(N);
  a.getFloatTimeDomainData(time);
  return { spectrum, time };
}

export const pcsOf = (midis: number[]) => [...new Set(midis.map((m) => ((m % 12) + 12) % 12))].sort((a, b) => a - b);
