/**
 * Offline instrument synthesis for the accuracy harness.
 *
 * Not a sampler — just spectra that carry the features chroma detection is
 * sensitive to: a harmonic series (whose 3rd and 5th partials land on the
 * fifth and major third of every note), string inharmonicity, partial-
 * dependent decay, weak fundamentals in the piano bass, unison beating, a
 * hammer/pick transient, strum spread, intonation error, and room noise.
 */

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gauss(r: () => number): number {
  const u = Math.max(1e-12, r());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

export type Timbre = "piano" | "guitar" | "sine" | "voice";

export interface NoteSpec {
  midi: number;
  /** Onset, seconds from buffer start. */
  onset: number;
  /** Peak amplitude scale for this note (pre-normalisation). */
  gain?: number;
  /** Intonation error in cents. */
  cents?: number;
}

export interface RenderOptions {
  sampleRate: number;
  duration: number;
  timbre: Timbre;
  seed: number;
  /** Partials above this are skipped (they never reach the 55..2000 Hz chroma band). */
  maxPartialHz?: number;
}

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

interface Partial { f: number; amp: number; tau: number; phase: number }

function partialsFor(note: NoteSpec, timbre: Timbre, r: () => number, maxHz: number): Partial[] {
  const f0 = midiHz(note.midi) * Math.pow(2, (note.cents ?? 0) / 1200);
  const out: Partial[] = [];
  const jitter = () => Math.pow(10, (gauss(r) * 2.5) / 20); // ~±2.5 dB per partial
  if (timbre === "sine") {
    out.push({ f: f0, amp: 1, tau: 4, phase: r() * 6.283 });
    return out;
  }
  if (timbre === "piano") {
    const B = Math.min(0.004, 2.5e-4 * Math.pow(2, ((note.midi - 60) / 12) * 0.9));
    const tau1 = Math.max(0.6, 3.2 * Math.pow(2, -(note.midi - 48) / 20));
    const tilt = 1.0 + 0.3 * r();
    for (let n = 1; n <= 24; n++) {
      const f = n * f0 * Math.sqrt(1 + B * n * n);
      if (f > maxHz) break;
      let amp = Math.pow(n, -tilt) * jitter();
      // Weak fundamental (and 2nd partial) in the bass: soundboard can't radiate it.
      if (note.midi < 48) { if (n === 1) amp *= 0.35; if (n === 2) amp *= 0.7; }
      else if (note.midi < 55 && n === 1) amp *= 0.6;
      const tau = tau1 / (1 + 0.25 * (n - 1));
      // Unison strings: two slightly detuned copies -> beating.
      const d = (0.3 + r() * 1.2) / 1200;
      const phase = r() * 6.283;
      out.push({ f: f * Math.pow(2, d), amp: amp * 0.5, tau, phase });
      out.push({ f: f * Math.pow(2, -d), amp: amp * 0.5, tau: tau * 0.9, phase: phase + r() });
    }
    return out;
  }
  if (timbre === "guitar") {
    const p = 0.12 + r() * 0.13; // pluck position from the bridge
    const B = 6e-5;
    const tau1 = Math.max(0.5, 2.4 * Math.pow(2, -(note.midi - 40) / 24));
    for (let n = 1; n <= 24; n++) {
      const f = n * f0 * Math.sqrt(1 + B * n * n);
      if (f > maxHz) break;
      // Plucked string: |sin(n pi p)| comb, steeper rolloff, body boost 90..250 Hz.
      let amp = (Math.abs(Math.sin(n * Math.PI * p)) / Math.pow(n, 1.1)) * jitter();
      if (f > 90 && f < 250) amp *= 1.6;
      const tau = tau1 / (1 + 0.45 * (n - 1));
      out.push({ f, amp, tau, phase: r() * 6.283 });
    }
    return out;
  }
  // voice: sung/hummed tone, vibrato handled per-sample below; formant-ish envelope.
  for (let n = 1; n <= 20; n++) {
    const f = n * f0;
    if (f > maxHz) break;
    const formant = Math.exp(-Math.pow((f - 700) / 500, 2)) + 0.5 * Math.exp(-Math.pow((f - 1200) / 300, 2));
    out.push({ f, amp: (0.3 + formant) / n, tau: 1e9, phase: r() * 6.283 });
  }
  return out;
}

/** Render notes into a mono buffer (not yet level-normalised). */
export function renderNotes(notes: NoteSpec[], opts: RenderOptions): Float32Array {
  const { sampleRate: sr, duration, timbre, seed } = opts;
  const maxHz = Math.min(opts.maxPartialHz ?? 2600, sr / 2.2);
  const len = Math.round(duration * sr);
  const buf = new Float64Array(len);
  const r = rng(seed);
  for (const note of notes) {
    const gain = note.gain ?? 1;
    const start = Math.max(0, Math.round(note.onset * sr));
    const attack = Math.round((timbre === "voice" ? 0.06 : 0.004) * sr);
    const env = (i: number) => (i < attack ? i / attack : 1);
    for (const p of partialsFor(note, timbre, r, maxHz)) {
      const w = (2 * Math.PI * p.f) / sr;
      const decay = Math.exp(-1 / (p.tau * sr));
      if (timbre === "voice") {
        // 5 Hz, ±20 cent vibrato: phase-accumulate.
        let ph = p.phase;
        for (let i = start, k = 0; i < len; i++, k++) {
          const vib = Math.pow(2, (20 * Math.sin((2 * Math.PI * 5 * k) / sr)) / 1200);
          ph += w * vib;
          buf[i] += gain * p.amp * env(k) * Math.sin(ph);
        }
        continue;
      }
      // Recursive damped oscillator: z <- z * (decay * e^{iw}).
      const cr = decay * Math.cos(w);
      const ci = decay * Math.sin(w);
      let zr = Math.cos(p.phase) * p.amp * gain;
      let zi = Math.sin(p.phase) * p.amp * gain;
      for (let i = start, k = 0; i < len; i++, k++) {
        buf[i] += (k < attack ? k / attack : 1) * zi;
        const nr = zr * cr - zi * ci;
        zi = zr * ci + zi * cr;
        zr = nr;
      }
    }
    if (timbre === "piano" || timbre === "guitar") {
      // Hammer / pick transient: ~15 ms decaying noise burst, -22 dB.
      const n = Math.round(0.015 * sr);
      for (let k = 0; k < n && start + k < len; k++) {
        buf[start + k] += gain * 0.08 * (r() * 2 - 1) * Math.exp(-k / (0.004 * sr));
      }
    }
  }
  return Float32Array.from(buf);
}

export function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

export const dbToLin = (db: number) => Math.pow(10, db / 20);

/** Scale `x` in place so its RMS over [from, to) equals `targetDbfs`. */
export function normalise(x: Float32Array, targetDbfs: number, from = 0, to = x.length): void {
  const cur = rms(x, from, to);
  if (cur === 0) return;
  const g = dbToLin(targetDbfs) / cur;
  for (let i = 0; i < x.length; i++) x[i] *= g;
}

/** Add white (+ optional pink) noise at an absolute RMS level in dBFS. */
export function addNoise(x: Float32Array, dbfs: number, kind: "white" | "pink", seed: number): void {
  const r = rng(seed);
  const n = new Float32Array(x.length);
  // Paul Kellet's economy pink filter.
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n.length; i++) {
    const w = r() * 2 - 1;
    if (kind === "white") { n[i] = w; continue; }
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    n[i] = b0 + b1 + b2 + w * 0.1848;
  }
  normalise(n, dbfs);
  for (let i = 0; i < x.length; i++) x[i] += n[i];
}

/** Mains hum: fundamental + odd/even harmonics, at an absolute RMS level. */
export function addHum(x: Float32Array, hz: number, dbfs: number, sampleRate: number): void {
  const h = new Float32Array(x.length);
  const amps = [1, 0.6, 0.5, 0.3, 0.25, 0.15];
  for (let i = 0; i < h.length; i++) {
    let s = 0;
    for (let k = 0; k < amps.length; k++) s += amps[k] * Math.sin((2 * Math.PI * hz * (k + 1) * i) / sampleRate);
    h[i] = s;
  }
  normalise(h, dbfs);
  for (let i = 0; i < x.length; i++) x[i] += h[i];
}

/**
 * Cheap room: a handful of early reflections plus a sparse exponentially
 * decaying tail (RT60 ~ 0.4 s), mixed at `wet`.
 */
export function addRoom(x: Float32Array, sampleRate: number, seed: number, wet = 0.35): Float32Array {
  const r = rng(seed);
  const taps: Array<[number, number]> = [];
  for (const ms of [7, 13, 19, 29, 37]) taps.push([Math.round((ms / 1000) * sampleRate), 0.5 * (0.6 + 0.4 * r())]);
  const rt = 0.4;
  for (let k = 0; k < 120; k++) {
    const t = 0.04 + r() * 0.5;
    taps.push([Math.round(t * sampleRate), (r() * 2 - 1) * 0.35 * Math.exp((-6.9 * t) / rt)]);
  }
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = x[i];
  for (const [d, g] of taps) {
    const gg = g * wet;
    for (let i = d; i < x.length; i++) y[i] += gg * x[i - d];
  }
  return y;
}
