# chordl-listen review (2026-10-22)

> **Status (2026-10-23): the findings below are addressed** on
> `review/chordl-listen`. All 9 `it.fails` are now passing `it` tests. What
> changed, by finding:
>
> | finding | fix | pinned by |
> |---|---|---|
> | C1 follow-along double gate | `FOLLOW_ALONG_DEFAULTS` (follower `confirmFrames` 1, default 1); the follower matches by pitch-class set | `known-issues.test.ts`, `FollowAlongOverlay.test.tsx` |
> | C2 stabiliser never releases | `releaseFrames` (6) + `onRelease`; `restrike()` on a new onset re-emits a chord struck again legato | `known-issues.test.ts`, `pipeline.test.ts` |
> | C3 open-ended is the wrong tool | expected-chord mode, `ExpectedChordDetector` + `useExpectedChord` (see DESIGN.md) | `expectedChord.test.ts`, `useExpectedChord.test.tsx` |
> | I1 naming ties | sus2 before sus4; exact ties go to the reading rooted on the detected bass (C6, Gsus4, Bdim7, Eaug); `CHORD_QUALITIES` covers the catalogue for expected mode | `known-issues.test.ts`, `pipeline.test.ts` |
> | I2 sharp-only roots | `parseChordSymbol` / `spellChord` / `spellPitchClass`; `toChordSymbol(c, { spelling: "pop" })`, used by ListenOverlay | `chordSymbol.test.ts` |
> | I3 harmonics as chord tones | multi-pitch detection with harmonic suppression and onset-gated note tracking; the listener needs ≥ 3 heard pitch classes | `pitch.test.ts`, `pipeline.test.ts` |
> | I4 tuning | `TuningEstimator` (circular mean of peak deviations) shifts the semitone grid | `pitch.test.ts`, `pipeline.test.ts` |
> | I5 low register | interpolated peak picking instead of the bin fold; sub-octave preference for weak-fundamental bass | `pitch.test.ts` |
> | I6 lifecycle | `unlock()`, non-blocking resume + `onStatus("suspended")` + `audio-suspended` after `resumeTimeoutMs`, `track-ended`, `interrupted`, caught `close()`, typed `ListenError` codes | `listener-lifecycle.test.ts` |
> | I7 self-playback | `PlaybackGate`, `suppressWhile`, `setPlaybackActive`, 350 ms tail; ringing after playback cannot start an attempt | `listener-lifecycle.test.ts`, `expectedChord.test.ts` |
> | I8 hysteresis | `holdMargin`, subset hold, `dropoutFrames` | `known-issues.test.ts` |
> | Minor | README rewritten (follow-along is wired; options, `onFrame`, errors; `silenceFloorDb` units); `smoothingTimeConstant` exposed; templates precomputed | |
>
> Open-ended and expected-mode numbers before/after are in DESIGN.md
> ("Evaluation"). The original review follows unchanged.

Scope: every file in `packages/chordl-listen` and its consumers in chordl-react
(`ListenOverlay`, `FollowAlongOverlay`, `useFollowAlong`, `sequenceFromChords`).
The question behind it: is this ready to unlock chord-pathway steps on
chords.creativeranges.org (pathways spec, "Unlock")? Production code is
unchanged. This pass adds tests and an offline harness:

- `harness/` drives the real `ChordListener`, unmodified, over synthetic audio.
  The fakes are a mic, an AudioContext, rAF at 60 Hz, and an AnalyserNode that
  follows the Web Audio spec (Blackman window, 1/N scaling, time smoothing,
  dB). The audio is piano (inharmonicity, weak bass fundamentals, unison
  beating, hammer noise), guitar (pluck comb, strum, intonation error) and a
  sung voice, with pink noise, a room and detuning added. Run it with
  `pnpm --filter @pepperhorn/chordl-listen eval` (about 11 min;
  `EVAL_QUICK=1` takes about 1.5 min).
- `test/known-issues.test.ts`, `test/listener-lifecycle.test.ts` and
  `test/pipeline.test.ts` hold 9 `it.fails` tests. Each one asserts the
  behaviour we want, so it passes today and flips once its defect is fixed.

## Harness headline (6,876 chord cases, 199k analyser frames, 44.1 + 48 kHz)

| | result |
|---|---|
| Open-ended, strict (shown symbol == expected symbol) | **57.2%** (main grid, 30 dB SNR) |
| Open-ended, same notes (detected template has the played pitch set) | **88.8%** |
| Median / p90 time from onset to the correct stable chord | **267 ms / 600 ms** |
| Silence, room tone, fan at -35 dBFS, 50/60 Hz hum | **0 false chords per minute** |
| A single sung note | **12/12 reported as a major triad** |
| A third dyad (C+E, C+Eb) | **12/12 and 11/12 reported as the full triad** |
| Tuning offset +20 / +35 / +45 cents | strict 39% / 12% / 1% |
| Expected-chord mode (recommended rule, below) | **TAR 95.7% (97.5% at 10 dB SNR + room), same-root FAR 0.1%, median accept 267 ms** |

Worst open-ended confusions (main grid):

- `6` becomes `m7@+9` 93% of the time. C6 is always named Am7.
- `m6` becomes `m7b5@+9` 94%.
- `sus2` becomes `sus4@+7` 99.7%. Csus2 is always named Gsus4.
- `dim7` gets the played root only 24% of the time, and `aug` 33%. The root
  defaults to the lowest pitch-class index.
- `add9` becomes `sus4@+7` 46%.
- `9` becomes `m7b5@+4` 39%.
- `maj` becomes `maj7@+0` 17%. Partial 3 of E and partial 5 of G both land on B.
- The low register is the weakest (root position low: 48% strict). That comes
  from FFT bin leakage (I5).

Rows by voicing are in the harness output. Exploded triads score 62.5% strict
and 90% same-notes, about the same as close voicings.

## Critical

**C1. Follow-along never advances on a held chord.** The confirmation gate is
applied twice.
`chordl-react/src/follow/useFollowAlong.ts:61,69,100` and
`src/follow/sequenceFollower.ts:43-49`.
- Failure: `ChordListener.onChord` fires once per *new* stable chord
  (`stabilizer.ts:61-66`). `useFollowAlong` feeds those events into a
  `SequenceFollower` with `confirmFrames = 2`, which needs two agreeing
  events. A held G7 produces one event, so the cursor never moves. A G7, then
  a misread, then G7 again also fails, because the misread resets
  `pendingMatch` (`sequenceFollower.ts:36-39`).
- Why tests miss it: `FollowAlongOverlay.test.tsx:58` fires `detect()` twice
  per chord. A real listener never does that.
- Pinned by: `known-issues.test.ts` "a held chord advances the follower…".
- Fix: stabilizer events are already debounced, so feed the follower with
  `confirmFrames: 1` from `useFollowAlong`. Alternatively, drive the follower
  from `onFrame` candidates, which is what its "frames" naming assumes.
  Either way, add an integration test that wires stabilizer → follower.

**C2. The stabilizer never releases, so a re-struck chord is never reported
again.** `src/detect/stabilizer.ts:45-50,62`.
- Failure: silence and low-confidence frames keep `emitted`, and a chord only
  fires when it differs from `emitted`. In the harness, C, Am, F, G7, C was
  followed by C struck again at 5.4 s, and that second C was never emitted.
  For unlocks, the pathway's "play it again" / practice steps can never detect
  a second attempt at the same chord. `current()` also stays stale
  indefinitely: ListenOverlay shows it, and `startRecording` seeds the
  recording with it (`ListenOverlay.tsx:100-104`).
- Pinned by: `known-issues.test.ts` "re-emits a chord that is struck again
  after silence" and "forgets the held chord after sustained silence".
- Fix: add `releaseFrames` (for example 6 frames, about 400 ms, of null or
  below-threshold frames). Release then clears `emitted` and fires an
  `onRelease`. Also add hysteresis (C3).

**C3. Open-ended identification is the wrong tool for unlocks.** It is not a
code bug. As-is, the spec's "a match to the step's chord" would fail on whole
families. `src/detect/templates.ts:25-39`, `templateMatch.ts:65`.
- Failure: with exact string matching (the approach `sequenceFromChords`
  takes), a step's chord matches as follows:
  - **Never**: C6 (named Am7), Cm6 (named Am7b5), Csus2 (named Gsus4).
  - **About 1 time in 3 or 4**: Bdim7 (named Ddim7) and E+ (named C+). Only
    the root at the lowest pitch-class index matches.
  - **Never as such**: add9 and 9 have no template. Cadd9 ties C and Csus2,
    and the triad wins.
  - **About 40%** for add9 and 9 even after `normalizeToDetectorSymbol`
    degrades them.
  - Sharp roots (A#, D#), which the chord library never spells (I2).
- Fix: add an expected-chord mode (see "Expected-chord mode" below). It scores
  the step's own pitch-class set, so these ambiguities stop mattering.

## Important

**I1. The template set and tie-breaks don't match the catalogue.**
`templates.ts:25-39`.
- Missing qualities: `add9`, `9`, `maj9`, `m9`, `7sus4`, `mMaj7`, `7#5`,
  `maj7#5`, `5`, `6/9`, `13`. All of them are in chordl-cards `catalogue.ts`,
  and HANDS_QUALITIES includes `mMaj7`/`7#5`/`maj7#5`.
- Without a power-chord template, guitar power chords become `sus4@+7` (4/12).
- `sus4` is ordered before `sus2`, so every sus2 is renamed.
- The README claim that ties go to "the simpler / more common quality"
  (`README.md:21-23`) is not what the order gives. Am7 over C6 is arguable;
  Gsus4 over Csus2 is not.
- The README's "a rootless `Am7` and `C6`" is wrong: they are the same four
  notes with the root present.
- Fix:
  - Add the catalogue qualities.
  - Make tie-breaks root-aware once bass detection exists (Improvements).
  - Until then, prefer the reading whose root is the strongest low-frequency
    pitch class.
  - Keep `spellings.ts` in chordl-voicings, which copies this table with a
    different order, generated from one shared source.

**I2. Spelling handoff: always-sharp roots.** `templates.ts:42-44` and
`toChordSymbol.ts:11-13`.
- chordl-core resolves every detector symbol to the right pitch set. I checked
  all 156 and found 0 mismatches.
- But the user-facing symbol is `A#maj7` / `D#m`. The chord library's 15 roots
  exclude A#/D#, and ListenOverlay saves that literal string to the board
  (`ListenOverlay.tsx:192`).
- Fix: make `toChordSymbol` return pitch classes plus a suggested spelling
  (prefer flats for Bb/Eb/Ab, and key-aware when a target or key is known).
- Unlocks must compare by pitch class, never by string.

**I3. Harmonics read as chord tones. Single notes and dyads are reported as
triads.** `chroma.ts:59-64`.
- Failure: partials 3 and 5 of any note fall on its fifth and major third.
  - A sung or hummed note produced a major triad 12/12 times.
  - A C+E dyad produced C 12/12, and C+Eb produced Cm 11/12.
  - A low piano note produced maj 3/12.
  - Major triads read as maj7 17% of the time.
- For unlocks this is the main false-accept path: a beginner playing two of
  three notes, or singing along, gets credit.
- Pinned by: `pipeline.test.ts`, two `it.fails`.
- Fix:
  - Use harmonic-aware templates or HPCP-style harmonic summation
    (Improvements). The harness prototype cuts dyad and sung-note false
    unlocks to 1-2/12.
  - Add "not a chord" competitors: single notes and dyads. A frame only counts
    for a chord that beats them.

**I4. No tuning compensation.** `chroma.ts:15-17,61`.
- Failure: A440 is fixed and each bin rounds to the nearest semitone. Strict
  accuracy falls to 39%, 12% and 1% at +20, +35 and +45 cents, with "nothing
  detected" at 31-92%.
- An untuned home guitar or an old piano is common among beginners.
- Fix: estimate the tuning offset. Take the magnitude-weighted circular mean
  of peak deviations, using parabolic peak interpolation, over a few seconds
  or from a calibration note. Then shift the reference. Or use 36-bin chroma
  and fold with the offset.

**I5. Low-register resolution.** `chordListener.ts:53`, `chroma.ts:59-61`.
- At fftSize 8192, a bin is 5.4-5.9 Hz and the Blackman main lobe is
  ±3 bins (about ±17 Hz). A semitone at A2 is 6.5 Hz.
- Failure: each low partial smears across ±2-3 pitch classes. A pure 110 Hz
  sine puts more than 15% of its chroma outside A (`pipeline.test.ts`). Root
  position in the low register is the worst piano cell (48% strict, 81%
  same-notes). Weak piano bass fundamentals make it worse.
- Fix, any of:
  - Pick spectral peaks with quadratic interpolation instead of summing every
    bin.
  - Down-weight bins below about 130 Hz for pitch-class evidence, but keep
    them for bass detection.
  - Use a log-frequency (CQT-like) resampling.
- fftSize 16384 also works, at the cost of a 340 ms window.

**I6. AudioContext and getUserMedia lifecycle gaps.** `chordListener.ts:73-130`.
- (a) `await this.ctx.resume()` (line 93) runs after `await getUserMedia`,
  outside the user-gesture call stack. Both overlays start from a
  `useEffect`, never from the click. If resume stays pending (an iOS/Safari
  risk; not verified on device), `start()` never settles and the UI shows
  "Requesting microphone…" forever. Pinned by `listener-lifecycle.test.ts`.
  Fix: have a "Tap to start" button that creates and resumes the context
  synchronously inside the click handler, before awaiting getUserMedia. Also
  add a 3 s timeout that rejects with a typed error.
- (b) There is no `track.onended` handling (line 87). Revoked permission, an
  unplugged headset, or another app taking the mic all leave
  `isRunning === true` while the listener hears silence. Pinned.
- (c) There is no `ctx.onstatechange` handling. iOS `interrupted`/`suspended`
  (a phone call, backgrounding) stalls silently. Pinned.
- (d) rAF pacing (lines 141-149) stops when the tab is hidden or the screen
  locks, and nothing tells the UI.
- (e) `ctx.close()` (line 128) returns a promise that is not caught. A
  rejection becomes an unhandled rejection.
- (f) Errors are reported twice: `onError` and then a rethrow (lines 108-110).
  Consumers paper over this with `.catch(() => {})`.
- (g) Consumers classify "denied" by regex on `err.message`
  (`ListenOverlay.tsx:72`, `useFollowAlong.ts:108`). Use `err.name`
  (`NotAllowedError`, `NotFoundError`, `NotReadableError`) instead; messages
  differ across browsers.

**I7. Your own playback unlocks the step.** Spec risk, `chordListener.ts:81-83`.
- Echo cancellation is (rightly) off. If the card player sounds the chord
  while listening, the mic hears a perfect rendition and the step unlocks.
- Fix: the unlock flow must mute or ignore detection while app audio plays,
  plus about 300 ms of tail. Or record `method: "detected"` only when no app
  audio played in the window.

**I8. The stabilizer has no hysteresis, so held chords flicker into duplicate
events.** `stabilizer.ts:54-66`.
- Harness: a held G7 emitted `G7@3.67, G@4.13, G7@4.33` as its 7th decayed.
  One low-confidence frame restarts confirmation (pinned in
  `known-issues.test.ts`).
- Fix: a challenger must beat the held chord's current score by a margin (for
  example 0.03) for N frames. Treat a subset of the held chord (G after G7) as
  "still held".

## Minor

- `README.md:45-50` and `follow/types.ts:4` say follow-along is "scaffolded,
  not yet wired". But `index.ts:3-6,23`, `sequenceFollower.ts:15` and
  CHANGELOG say it ships. Pick one.
- README usage omits `onFrame`, `onError`, `current()` and the options.
  `silenceFloorDb` is documented as "dB peak" but means AnalyserNode per-bin
  dB, not dBFS. A full-scale sine reads about -13.6, so -70 equals a sine at
  about -56 dBFS.
- `smoothingTimeConstant` is hard-coded to 0.5 (`chordListener.ts:99`). Spec
  smoothing is applied per `getFloatFrequencyData` call, so its effective time
  constant changes with `frameIntervalMs`. Expose it, or derive it.
- Allocations per frame: `matchChord` builds 156 template vectors, 156
  candidate objects and a sort; `chromaFromSpectrum` makes `new Array(12)`
  plus `Math.max(...)`. That is about 500 objects per frame × 15 fps. It is
  harmless for GC, but templates should be precomputed once (Float32Array)
  and chroma written into a reused buffer. The native FFT dominates CPU; the
  JS side scans about 350 bins.
- `spectrumLoudness` repeats the peak scan `chromaFromSpectrum` already does
  (`chroma.ts:47-52` vs `74-89`).
- Bins are weighted by linear amplitude (`chroma.ts:64`), so the loudest note
  dominates. Log or sqrt compression is the usual chroma choice; not measured
  here.
- Vocabularies are inconsistent. `ChordCandidate.quality` uses ids (`dom7`,
  `min7b5`, `maj6`); `symbolSuffix` uses chordl suffixes; chordl-core reports
  types like `half-diminished`. Consumers and tests sometimes fill `quality`
  with a suffix (`FollowAlongOverlay.test.tsx:11`). Expose one quality id that
  matches chordl-cards' `quality`.
- `sequenceFromChords.ts`:
  - Line 35: `sus` → `sus4` is fine, but `7sus4` falls through to `7` at
    line 53.
  - Lines 44-46: `add9` → triad, yet the detector usually hears Cadd9 as
    Gsus4.
  - The whole degrade map is only as good as C3 allows.
- `tsconfig.json` excludes `test/`, so `lint` never type-checks the tests.
- There is no permission pre-prompt, level meter, or "we hear C E G" feedback
  (see Mic UX).

## Expected-chord mode (recommended for unlocks)

> Superseded by the shipped design in DESIGN.md (two-detector fusion). The
> rule below survives as the chord-ID half and as a "before" column.

Don't identify the chord; ask **"is the step's chord being played?"** Score
each frame's chroma against the target's pitch-class set, which comes from
chordl's resolver. This works for add9, 9, 13, 6 and sus2, and is voicing- and
enharmonic-agnostic by construction.

```ts
// @pepperhorn/chordl-listen
export interface ChordTarget {
  /** Display only, e.g. "Bbmaj7". */
  symbol: string;
  /** Required pitch classes 0..11, from resolveChord(symbol).notes. */
  required: number[];
  /** May be absent without penalty: the perfect 5th; the 9/11 in 13 chords. */
  optional?: number[];
  /** Phase 2: an inversion or slash target, once bass detection exists. */
  bass?: number;
}

export interface ExpectOptions {
  threshold?: number;     // 0.88 with harmonic templates (0.86 with binary)
  margin?: number;        // 0.02: the target must be within this of the best *other* explanation
  sustainFrames?: number; // 3 (≈200 ms at 66.7 ms/frame)
  rearmFrames?: number;   // 6 frames of silence or another chord before the same target can fire again
  timeoutMs?: number;
}

export interface ExpectProgress {
  score: number;          // 0..1, for a fill meter
  missing: number[];      // required pcs below 0.2 of the chroma max ("add the B")
  extra: number[];        // strong non-target pcs ("we hear an F")
}

export class ChordExpecter {
  constructor(target: ChordTarget, opts?: ExpectOptions);
  /** Feed ChordListener.onFrame chroma. Returns a match once sustained. */
  update(chroma: number[]): { progress: ExpectProgress; match?: { confidence: number; frames: number } };
  reset(): void;
}
// The listener gains: listener.expect(target, opts, { onProgress, onMatch }) => () => void
```

Per frame, the score is cosine(chroma, harmonicTemplate(required ∪ optional))
(also try required alone and keep the max). The frame counts when:

1. score ≥ `threshold`, and
2. score ≥ (best score among *other* pitch sets − `margin`). The other sets
   are the 15-quality vocabulary on all 12 roots, every single note, and every
   dyad.

A match is `sustainFrames` counting frames in a row.

Why these numbers (`hcos+top` in the harness; TAR is over 4,896 genuine
chords, FAR over about 880k impostor pairs):

| rule | θ | TAR clean | TAR 10 dB+room | FAR same root | FAR played⊂target (e.g. C for Cmaj7) | FAR target⊂played (e.g. Cmaj7 for C) | median accept |
|---|---|---|---|---|---|---|---|
| binary cosine only | 0.86 | 97.2% | 86.7% | 0.7% | 31.9% | 51.5% | 267 ms |
| binary + top + tones | 0.86 | 95.9% | 85.8% | 0.2% | 4.2% | 21.2% | 267 ms |
| **harmonic + top** | **0.88** | **95.7%** | **97.5%** | **0.1%** | **0.8%** | 23.3% | **267 ms (p90 333)** |
| harmonic + strict best | 0.88 | 93.3% | 94.7% | 0.1% | 0.3% | 14.6% | 267 ms |

How to read the table:

- θ is flat between 0.80 and 0.90 for the harmonic rule. TAR stays at 96-95%
  and noisy TAR at 99-93%. Pick 0.88 for headroom; above 0.92 noisy TAR falls
  off (84%, then 65%).
- **Binary cosine alone is unsafe.** Playing C credits Cmaj7 32% of the time.
- The "top" competitor check is what makes it safe. Single notes and dyads
  then falsely unlock only 1-2 roots out of 12, down from 9-12/12 with tones
  only.
- The remaining "target⊂played" accepts are a policy question. Playing Cmaj9
  or C6 earns "C". Reject these when the strongest non-target pitch class is
  ≥ 0.5 of max, if the pathway must not credit supersets. Not yet measured.
- Rejects concentrate in the **high register** (9, 6, m7 and add9 voicings
  around C5-C6, up to 1/3 rejected). The harmonic template expects partials
  above the 2 kHz `maxHz` cut-off. Raise `maxHz` to about 4 kHz, or truncate
  the template's harmonics at `maxHz` per note.
- Also gate on the self-playback rule (I7). Re-arm only after a release
  (C2), so one long chord can't complete several steps.
- Record `confidence` = mean score over the sustained frames in
  `chord_progress.confidence`.

The app can prototype this today: `ChordListener.onFrame` already exposes the
chroma.

## Improvements

1. **Harmonic-aware chroma or templates.**
   - Cheap version: the harmonic templates prototyped in the harness, with
     6 partials at 0.6^(h-1).
   - Better: HPCP with harmonic summation and peak picking.
   - Frame-level open-ended accuracy is mixed (exploded 92→98%, guitar 86→89%,
     piano close 85→81%). So use harmonic templates for expected mode, and
     bass-aware matching for open-ended mode.
2. **Bass-note detection.** Take the lowest strong pitch from interpolated
   low-frequency peaks, checked against subharmonic consistency. This is
   needed for inversions and slash chords, and for naming dim7/aug/6/sus2
   roots in open-ended mode. Matching becomes: score =
   0.8 · cosine(upper chroma) + 0.2 · [bass ∈ chord, bonus if = root/target bass].
3. **Calibration step** (2-3 s, on first use or when the overlay opens):
   - Measure a per-bin noise floor and gate at floor + 12 dB instead of a
     fixed -70.
   - Ask for one open string or note to estimate the tuning offset (I4).
   - Show input level.
4. **Mic UX.**
   - Explain before the permission prompt.
   - "Tap to start" (I6a), then a live level meter.
   - Show the heard pitch classes (chroma bars or keyboard highlights) with
     `missing`/`extra` hints.
   - Pause detection during app playback.
   - Give browser-specific recovery for denied, no-device and in-use errors.
   - Fall back to the self-report "I played it".
5. **Voicing-agnostic matching rules** for steps:
   - The required set comes from the chord.
   - Mark the 5th optional; the 9 and 11 are optional in 13ths.
   - Doublings and octave are irrelevant.
   - `voicing` / `inversion` steps only add a bass constraint, once (2)
     exists. Until then, record them as "chord detected, voicing
     self-reported".
6. **Stabilizer v2:** release, hysteresis and subset-hold (C2, I8), with
   `confirmFrames` and `releaseFrames` given in ms rather than frames, so
   timing doesn't depend on rAF rate.
7. **Performance:** precomputed Float32Array templates and reused buffers
   (Minor). Consider an AudioWorklet or `getFloatTimeDomainData` + own FFT
   only if peak interpolation needs phase.
8. **Keep the harness in CI as a regression gate**, using `EVAL_QUICK=1` and
   asserting floor numbers. Add recorded real audio (phone mic, piano and
   guitar) before trusting the thresholds in production. The synthetic
   numbers are an upper bound for clean playing.
