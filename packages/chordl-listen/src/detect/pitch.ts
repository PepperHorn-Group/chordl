/**
 * Multi-pitch detection: "which notes do I hear?" (REVIEW I3, I5).
 *
 * Iterative harmonic-sum estimation with spectral-smoothness suppression
 * (after Klapuri 2006):
 *
 * 1. Every semitone candidate (tuning-compensated) gets a salience: the
 *    weighted sum of the residual peak amplitudes found at its first
 *    `harmonics` partials, g(h) = (f0 + 52) / (h·f0 + 320). A candidate needs
 *    a peak at its fundamental (so a "missing-fundamental" ghost an octave
 *    below a chord cannot win).
 * 2. The lowest candidate within `pickRatio` of the most salient one is
 *    accepted as a note (bottom-up, so a note claims its own partials first).
 * 3. Its partials are removed from the residual spectrum. Partials 1-2 go
 *    entirely; from partial 3 up only the amount the note's own spectral
 *    envelope predicts (the larger neighbouring partial) is removed. A G4
 *    played over a C3 sits on C3's 3rd partial; it is larger than the
 *    envelope predicts, so the excess survives as G4.
 * 4. Repeat until the best salience falls below `minRelSalience` of the first.
 *
 * Partials 3 and 5 of every note land on its fifth and major third; without
 * step 3 a sung D reads as D major and a C+E dyad as C major.
 */
import type { SpectralPeak } from "./peaks.js";
import { freqToMidi, midiToFreq } from "./peaks.js";

export interface PitchNote {
  /** MIDI note number (tuning-compensated). */
  midi: number;
  /** Pitch class 0..11. */
  pc: number;
  /** Deviation of the measured fundamental from the (compensated) semitone, cents. */
  cents: number;
  /** Measured fundamental frequency, Hz. */
  freq: number;
  /** Salience relative to the strongest note this frame, 0..1. */
  salience: number;
  /** Raw harmonic-sum salience (linear amplitude units). */
  rawSalience: number;
}

export interface PitchFrame {
  /** Detected notes, strongest first. */
  notes: PitchNote[];
  /** Per pitch class: the summed salience of its notes, normalised to max 1. */
  pcSalience: number[];
  /** The lowest note with salience >= bassMinSalience, or null. */
  bass: PitchNote | null;
}

export interface PitchOptions {
  /** Reference offset in cents (from TuningEstimator). Default 0. */
  tuningCents?: number;
  /** Lowest candidate MIDI note. Default 28 (E1). */
  minMidi?: number;
  /** Highest candidate MIDI note. Default 100 (E7). */
  maxMidi?: number;
  /** Partials summed per candidate. Default 10. */
  harmonics?: number;
  /** Stop when the best remaining salience is below this fraction of the first. Default 0.1. */
  minRelSalience?: number;
  /** At most this many notes. Default 8. */
  maxNotes?: number;
  /** Each iteration takes the lowest candidate within this ratio of the best salience. Default 0.25. */
  pickRatio?: number;
  /** A note on partial 3..8 of a lower note needs this fraction of that note's fundamental left. Default 0.5. */
  coincidentRatio?: number;
  /** Bass = lowest note at least this salient (relative). Default 0.2. */
  bassMinSalience?: number;
}

function nearestPeak(peaks: SpectralPeak[], f: number, tolCents: number): number {
  // peaks are sorted by frequency
  let lo = 0;
  let hi = peaks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (peaks[mid].freq < f) lo = mid + 1;
    else hi = mid;
  }
  let best = -1;
  let bestDist = tolCents;
  for (const i of [lo - 1, lo, lo + 1]) {
    if (i < 0 || i >= peaks.length) continue;
    const d = Math.abs(1200 * Math.log2(peaks[i].freq / f));
    if (d <= bestDist) { bestDist = d; best = i; }
  }
  return best;
}

const weight = (f0: number, h: number) => (f0 + 52) / (h * f0 + 320);

interface Match { h: number; idx: number }

/** Detect the notes in one frame's peaks (sorted by frequency, as pickPeaks returns). */
export function detectPitches(peaks: SpectralPeak[], options: PitchOptions = {}): PitchFrame {
  const {
    tuningCents = 0, minMidi = 28, maxMidi = 100, harmonics = 10,
    minRelSalience = 0.1, maxNotes = 8, bassMinSalience = 0.2, pickRatio = 0.25, coincidentRatio = 0.5,
  } = options;
  const pcSalience = new Array(12).fill(0);
  if (!peaks.length) return { notes: [], pcSalience, bass: null };
  const residual = peaks.map((p) => p.amp);
  const maxF = peaks[peaks.length - 1].freq * 1.03;
  const notes: Array<PitchNote & { fundAmp: number }> = [];
  const taken = new Set<number>();
  let first = 0;

  let topAmp = 0;
  for (const p of peaks) if (p.amp > topAmp) topAmp = p.amp;

  const evaluate = (m: number): { sal: number; matches: Match[] } | null => {
    const f0 = midiToFreq(m, tuningCents);
    if (f0 > maxF) return null;
    const fund = nearestPeak(peaks, f0, 45);
    if (fund < 0 || residual[fund] <= 0) return null;
    // A fundamental sitting on partial 3..8 of a note already found is only a
    // note if what is left of it is strong next to that note's fundamental
    // (beating partials can exceed the smoothness envelope).
    for (const n of notes) {
      const h = Math.round(peaks[fund].freq / n.freq);
      if (h < 3 || h > 8) continue;
      if (Math.abs(1200 * Math.log2(peaks[fund].freq / (h * n.freq))) > 30) continue;
      if (residual[fund] < coincidentRatio * n.fundAmp) return null;
    }
    let sal = 0;
    const matches: Match[] = [];
    const used = new Set<number>();
    for (let h = 1; h <= harmonics; h++) {
      const f = h * f0;
      if (f > maxF) break;
      const idx = h === 1 ? fund : nearestPeak(peaks, f, 35 + 4 * h);
      if (idx < 0 || used.has(idx) || residual[idx] <= 0) continue;
      used.add(idx);
      matches.push({ h, idx });
      sal += weight(f0, h) * residual[idx];
    }
    return { sal, matches };
  };

  for (let iter = 0; iter < maxNotes; iter++) {
    // Bottom-up: the lowest candidate within `pickRatio` of the most salient
    // one goes first, so a note's own 3rd/5th partials are removed before
    // they can be mistaken for notes when its fundamental beats down.
    const evals: Array<{ m: number; sal: number; matches: Match[] }> = [];
    let maxSal = 0;
    for (let m = minMidi; m <= maxMidi; m++) {
      if (taken.has(m)) continue;
      const r = evaluate(m);
      if (!r) continue;
      evals.push({ m, ...r });
      if (r.sal > maxSal) maxSal = r.sal;
    }
    let best = -1;
    let bestSal = 0;
    let bestMatches: Match[] = [];
    for (const e of evals) {
      if (e.sal >= pickRatio * maxSal) { best = e.m; bestSal = e.sal; bestMatches = e.matches; break; }
    }
    // Weak-fundamental bass (piano below about C3): the octave above can
    // out-score the real note on its even partials. Prefer the sub-octave when
    // it has a clear fundamental peak of its own; an octave-below peak is not
    // a partial of the winner, so it must be a note.
    while (best >= 0 && best - 12 >= minMidi && !taken.has(best - 12)) {
      const sub = evaluate(best - 12);
      if (!sub || sub.sal < 0.5 * bestSal) break;
      const subFund = residual[sub.matches[0].idx];
      if (subFund < 0.03 * topAmp || subFund < 0.15 * peaks[bestMatches[0].idx].amp) break;
      best -= 12;
      bestSal = sub.sal;
      bestMatches = sub.matches;
    }
    if (best < 0) break;
    if (iter === 0) first = maxSal;
    else if (maxSal < minRelSalience * first) break;

    const fundIdx = bestMatches[0].idx;
    const freq = peaks[fundIdx].freq;
    notes.push({
      midi: best,
      pc: ((best % 12) + 12) % 12,
      cents: 100 * (freqToMidi(freq, tuningCents) - best),
      freq,
      salience: 0,
      rawSalience: bestSal,
      fundAmp: peaks[fundIdx].amp,
    });
    taken.add(best);
    // Remove this note's partials from the residual (spectral smoothness).
    const amps = new Map<number, number>(bestMatches.map((x) => [x.h, residual[x.idx]]));
    const a1 = amps.get(1) ?? 0;
    for (const { h, idx } of bestMatches) {
      if (h <= 2) { residual[idx] = 0; continue; }
      const envelope = Math.max(amps.get(h - 1) ?? 0, amps.get(h + 1) ?? 0, a1 / h);
      residual[idx] = Math.max(0, residual[idx] - envelope);
    }
  }

  let top = 0;
  for (const n of notes) top = Math.max(top, n.rawSalience);
  notes.sort((a, b) => b.rawSalience - a.rawSalience);
  for (const n of notes) {
    n.salience = top > 0 ? n.rawSalience / top : 0;
    pcSalience[n.pc] += n.salience;
  }
  const max = Math.max(...pcSalience);
  if (max > 0) for (let i = 0; i < 12; i++) pcSalience[i] /= max;
  let bass: PitchNote | null = null;
  for (const n of notes) if (n.salience >= bassMinSalience && (!bass || n.midi < bass.midi)) bass = n;
  return { notes: notes.map(({ fundAmp: _f, ...n }) => n), pcSalience, bass: bass ? (({ fundAmp: _g, ...b }) => b)(bass as PitchNote & { fundAmp: number }) : null };
}
