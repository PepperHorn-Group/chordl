# @pepperhorn/chordl-listen

Live microphone chord identification, plus an expected-chord mode that answers
"is the learner playing the chord we asked for?". Detected chords are plain
symbols handed to chordl's resolver for spelling.

## Pipeline

```
mic ─▶ AnalyserNode FFT ─▶ FrameAnalyzer ─┬▶ chroma ─▶ template match ─▶ stabilizer ─▶ onChord
                                          ├▶ notes heard (multi-pitch), bass, tuning, onsets
                                          └▶ ExpectedChordDetector (chord ID + pitch fusion)
```

- **`FrameAnalyzer`** (one pass per frame): interpolated spectral peaks (no
  low-register bin leakage), a running tuning-offset estimate (an untuned
  guitar at +40 cents still reads correctly), iterative harmonic-sum
  multi-pitch detection with harmonic suppression (a sung note is one note, not
  a major triad), onset-gated note tracking, spectral-flux onsets, and MPM for
  single notes.
- **`matchChord`** correlates the chroma against every (root × quality)
  template. Pitch-class-identical readings (C6 / Am7, Csus2 / Gsus4, aug and
  dim7 roots) tie exactly; the tie goes to the reading rooted on the detected
  bass, then to the simpler quality.
- **`ChordStabilizer`** turns frames into "chord changed" events: confirmation,
  hysteresis (a decaying G7 that reads G stays G7), release after silence, and a
  re-emit when the same chord is struck again.
- **`toChordSymbol`** formats a candidate (`"Dm7"`). Pass
  `{ spelling: "pop" }` for the chord library's spelling (Bb, Eb, Ab).
- **`parseChordSymbol` / `spellChord` / `spellPitchClass`** map symbols with
  flats, slash basses and the catalogue qualities to pitch classes and back.
  Compare chords by pitch class (`samePitchClassSet`), never by string.

## Open-ended listening

```ts
import { ChordListener, toChordSymbol } from "@pepperhorn/chordl-listen";

const listener = new ChordListener({
  onChord: (chord) => console.log("heard", toChordSymbol(chord, { spelling: "pop" })),
  onRelease: () => console.log("silence"),
  onFrame: (top, chroma, analysis) => meter(analysis.pitches.notes),
  onError: (err) => (err.code === "permission-denied" ? showHowToAllow() : showError(err)),
  onStatus: (s) => (s === "suspended" ? showTapToStart() : undefined),
  suppressWhile: () => player.isPlaying, // ignore the app's own audio (+350 ms tail)
});
button.onclick = () => { listener.unlock(); listener.start(); }; // unlock inside the gesture (iOS)
listener.stop();
```

Options: `confirmFrames` (3), `minConfidence` (0.85), `releaseFrames` (6),
`holdMargin` (0.03), `dropoutFrames` (1), `minPitchClasses` (3: notes and
dyads are not chords), `reemitOnOnset` (true), `fftSize` (8192),
`silenceFloorDb` (-70, AnalyserNode per-bin dB, not dBFS: a full-scale sine
reads about -13.6), `frameIntervalMs` (60), `smoothingTimeConstant` (0.5),
`resumeTimeoutMs` (3000), `playbackTailMs` (350).

Errors are `ListenError`s with a `code`: `permission-denied`, `no-device`,
`device-busy`, `unsupported`, `audio-suspended`, `interrupted`, `track-ended`,
`unknown`. The DOMException `name` is kept.

## Expected-chord mode

```ts
import { ChordListener, ExpectedChordDetector } from "@pepperhorn/chordl-listen";

const detector = new ExpectedChordDetector("Bbmaj7", {
  onMatch: (r) => unlockStep({ confidence: r.matchConfidence, mode: r.mode }),
  onUpdate: (r) => render(r.notes, r.missingNames, r.detectedChord?.symbol),
});
const listener = new ChordListener({ onFrame: (_c, _chroma, analysis) => detector.update(analysis) });
```

The expected chord can be a symbol (`"C"`, `"F#m7b5"`, `"C/E"`), or
`{ pitchClasses, root, bass, notes }` from chordl's resolver. Node and workers
can feed `detector.processPcm(samples, sampleRate)` or
`detector.processSpectrum(...)` directly. React: `useExpectedChord` in
`@pepperhorn/chordl-react`. The design, the confidence formula, the defaults
and the evaluation are in [DESIGN.md](./DESIGN.md).

## Score follow-along

`SequenceFollower` implements forward-only sequence alignment for automatic page
turning, wired by chordl-react's `useFollowAlong` / `FollowAlongOverlay`
(`FOLLOW_ALONG_DEFAULTS`). It is not beat tracking. Chords match by pitch-class
set, and one debounced `onChord` event advances the cursor.

## Evaluation

`pnpm eval` runs two offline harnesses over synthetic audio through the real
code: `harness/accuracy.eval.ts` (open-ended identification) and
`harness/expected.eval.ts` (expected-chord TAR/FAR per playing style, before vs
after). `EVAL_QUICK=1` uses fewer roots; `EVAL_ONLY=accuracy|expected` runs one.

## Notes / limitations

- Single source (one instrument or mic). No source separation.
- Synthetic audio is an upper bound; record real phone-mic piano and guitar
  before trusting thresholds in production.
- Tuning offsets near ±50 cents are inherently ambiguous (A+50 is Bb-50).
