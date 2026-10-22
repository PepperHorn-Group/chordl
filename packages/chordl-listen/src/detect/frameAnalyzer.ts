/**
 * One analysis pass per audio frame, shared by the open-ended listener and
 * expected-chord mode.
 *
 *   spectrum (dB) ─▶ peaks ─▶ tuning estimate ─┬▶ chroma (chord ID input)
 *                                               └▶ multi-pitch notes + bass
 *   spectrum      ─▶ spectral-flux onset
 *   time domain   ─▶ MPM single-note pitch (only when one note dominates)
 *
 * Stateful only in the tuning estimate and the onset detector's history.
 * Node-testable: feed it AnalyserNode-style dB spectra (or use `PcmAnalyzer`
 * for raw PCM).
 */
import { chromaFromPeaks, spectrumLoudness } from "./chroma.js";
import { pickPeaks } from "./peaks.js";
import type { PeakOptions, SpectralPeak } from "./peaks.js";
import { TuningEstimator } from "./tuning.js";
import type { TuningEstimatorOptions } from "./tuning.js";
import { detectPitches } from "./pitch.js";
import type { PitchFrame, PitchOptions } from "./pitch.js";
import { OnsetDetector } from "./onset.js";
import type { OnsetOptions } from "./onset.js";
import { mpmPitch } from "./mono.js";
import type { MonoPitch } from "./mono.js";

export interface FrameAnalysis {
  /** Frame time, ms. */
  t: number;
  /** Loudest in-band AnalyserNode bin, dB. */
  loudnessDb: number;
  /** Below the silence floor (nothing else is computed). */
  silent: boolean;
  /** Ignored because the app's own audio is playing (nothing else is computed). */
  suppressed: boolean;
  /** Current tuning-offset estimate, cents. */
  tuningCents: number;
  peaks: SpectralPeak[];
  /** Tuning-compensated peak chroma (unit max); harmonics included. Chord-ID input. */
  chroma: number[];
  /**
   * Multi-pitch result (harmonics suppressed), restricted to tracked notes: a
   * note enters only near an onset (a global spectral-flux onset in the last
   * `entryFrames` frames, or its own fundamental rising by `noteRiseDb`), and
   * stays while it keeps being detected. A partial that swells mid-decay
   * (piano unison beating) never becomes a note.
   */
  pitches: PitchFrame;
  /** The untracked per-frame multi-pitch result. */
  rawPitches: PitchFrame;
  /** A note or chord started this frame. */
  onset: boolean;
  flux: number;
  /** Single-note pitch from the time domain, when one note dominates and it is clear. */
  mono: MonoPitch | null;
}

export interface FrameAnalyzerOptions {
  /** Silence floor on the loudest in-band bin (AnalyserNode dB). Default -70. */
  silenceFloorDb?: number;
  /** Chroma uses peaks up to this frequency. Default 2000 Hz. */
  chromaMaxHz?: number;
  peaks?: PeakOptions;
  tuning?: TuningEstimatorOptions;
  pitch?: Omit<PitchOptions, "tuningCents">;
  onset?: OnsetOptions;
  /** MPM clarity needed to trust the single-note pitch. Default 0.85. */
  monoClarity?: number;
  /** Frames after a global onset during which new notes may enter. Default 4 (the 8192 window needs ~170 ms to fill). */
  entryFrames?: number;
  /** A note may also enter when its fundamental rose this much since the last frame. Default 6 dB. */
  noteRiseDb?: number;
  /** A tracked note is dropped after this many frames undetected. Default 2. */
  noteHoldFrames?: number;
}

const EMPTY_PITCHES: PitchFrame = { notes: [], pcSalience: new Array(12).fill(0), bass: null };

export interface AnalyzeInput {
  spectrumDb: Float32Array;
  sampleRate: number;
  fftSize: number;
  /** Frame time, ms. */
  t: number;
  /** Most recent time-domain samples (AnalyserNode.getFloatTimeDomainData), optional. */
  timeDomain?: Float32Array;
  /** The app's own playback is active: skip analysis. */
  suppressed?: boolean;
}

export class FrameAnalyzer {
  private readonly tuning: TuningEstimator;
  private readonly onsets: OnsetDetector;
  private readonly o: FrameAnalyzerOptions;
  private prevSpectrum: Float32Array | null = null;
  private sinceOnset = Infinity;
  /** midi -> frames since last detected */
  private tracked = new Map<number, number>();

  constructor(options: FrameAnalyzerOptions = {}) {
    this.o = options;
    this.tuning = new TuningEstimator(options.tuning);
    this.onsets = new OnsetDetector(options.onset);
  }

  analyze(input: AnalyzeInput): FrameAnalysis {
    const { spectrumDb, sampleRate, fftSize, t } = input;
    const loudnessDb = spectrumLoudness(spectrumDb, sampleRate, fftSize);
    const silent = loudnessDb < (this.o.silenceFloorDb ?? -70);
    const base = {
      t, loudnessDb, silent, suppressed: !!input.suppressed, tuningCents: this.tuning.value,
      peaks: [] as SpectralPeak[], chroma: new Array(12).fill(0), pitches: EMPTY_PITCHES, rawPitches: EMPTY_PITCHES,
      onset: false, flux: 0, mono: null,
    };
    if (silent) {
      this.onsets.update(spectrumDb, sampleRate, fftSize, true);
      this.tracked.clear();
      this.prevSpectrum = null;
      return base;
    }
    if (input.suppressed) {
      // Keep the onset detector's history running through the app's playback
      // so its ringing tail is not an onset when suppression ends; no note
      // may enter until a real onset.
      this.onsets.update(spectrumDb, sampleRate, fftSize, false);
      this.tracked.clear();
      this.sinceOnset = Infinity;
      if (!this.prevSpectrum || this.prevSpectrum.length !== spectrumDb.length) this.prevSpectrum = new Float32Array(spectrumDb.length);
      this.prevSpectrum.set(spectrumDb);
      return base;
    }
    const { onset, flux } = this.onsets.update(spectrumDb, sampleRate, fftSize, false);
    const peaks = pickPeaks(spectrumDb, sampleRate, fftSize, this.o.peaks);
    const tuningCents = this.tuning.update(peaks);
    const chroma = chromaFromPeaks(peaks, tuningCents, this.o.chromaMaxHz ?? 2000);
    const pitches = detectPitches(peaks, { ...this.o.pitch, tuningCents });
    let mono: MonoPitch | null = null;
    const [n0, n1] = pitches.notes;
    if (input.timeDomain && n0 && (!n1 || n1.salience < 0.35)) {
      const m = mpmPitch(input.timeDomain, sampleRate);
      if (m && m.clarity >= (this.o.monoClarity ?? 0.85)) {
        mono = m;
        const midi = Math.round(m.midi - tuningCents / 100);
        // Same pitch class, different octave: trust the time domain.
        if (((midi % 12) + 12) % 12 === n0.pc && midi !== n0.midi) {
          n0.midi = midi;
          pitches.bass = null;
          for (const n of pitches.notes) if (n.salience >= 0.2 && (!pitches.bass || n.midi < pitches.bass.midi)) pitches.bass = n;
        }
      }
    }
    const tracked = this.track(pitches, onset, spectrumDb, sampleRate, fftSize);
    return { ...base, tuningCents, peaks, chroma, pitches: tracked, rawPitches: pitches, onset, flux, mono };
  }

  private track(p: PitchFrame, onset: boolean, spectrumDb: Float32Array, sampleRate: number, fftSize: number): PitchFrame {
    const entry = this.o.entryFrames ?? 4;
    const rise = this.o.noteRiseDb ?? 6;
    const hold = this.o.noteHoldFrames ?? 2;
    this.sinceOnset = onset ? 0 : this.sinceOnset + 1;
    const open = this.sinceOnset < entry;
    const binHz = sampleRate / fftSize;
    const prev = this.prevSpectrum;
    const keep: PitchFrame["notes"] = [];
    const seen = new Set<number>();
    for (const n of p.notes) {
      seen.add(n.midi);
      // Admitted: already tracked, near an onset, or an octave correction of a
      // tracked note (a weak-fundamental bass resolves once the window fills).
      let ok = this.tracked.has(n.midi) || open || this.tracked.has(n.midi + 12) || this.tracked.has(n.midi - 12);
      if (!ok && prev) {
        const bin = Math.round(n.freq / binHz);
        let before = -Infinity;
        let now = -Infinity;
        for (let k = bin - 2; k <= bin + 2; k++) {
          if (k < 0 || k >= spectrumDb.length) continue;
          if (prev[k] > before) before = prev[k];
          if (spectrumDb[k] > now) now = spectrumDb[k];
        }
        ok = now - before >= rise;
      }
      if (ok) { keep.push(n); this.tracked.set(n.midi, 0); }
    }
    for (const [m, age] of this.tracked) {
      if (seen.has(m)) continue;
      if (age + 1 >= hold) this.tracked.delete(m);
      else this.tracked.set(m, age + 1);
    }
    if (!this.prevSpectrum || this.prevSpectrum.length !== spectrumDb.length) this.prevSpectrum = new Float32Array(spectrumDb.length);
    this.prevSpectrum.set(spectrumDb);
    if (keep.length === p.notes.length) return p;
    const top = keep.reduce((a, n) => Math.max(a, n.rawSalience), 0);
    const notes = keep.map((n) => ({ ...n, salience: top > 0 ? n.rawSalience / top : 0 }));
    const pcSalience = new Array(12).fill(0);
    for (const n of notes) pcSalience[n.pc] += n.salience;
    const max = Math.max(...pcSalience);
    if (max > 0) for (let i = 0; i < 12; i++) pcSalience[i] /= max;
    let bass: PitchFrame["bass"] = null;
    for (const n of notes) if (n.salience >= 0.2 && (!bass || n.midi < bass.midi)) bass = n;
    return { notes, pcSalience, bass };
  }

  reset(): void {
    this.tuning.reset();
    this.onsets.reset();
    this.tracked.clear();
    this.prevSpectrum = null;
    this.sinceOnset = Infinity;
  }
}
