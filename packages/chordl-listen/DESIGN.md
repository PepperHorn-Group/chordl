# Expected-chord mode: design, defaults and evaluation

The question behind it: a pathway step asks the learner to play a known chord
("C major", maybe "C/E" with E in the bass). Did they? REVIEW.md showed that
open-ended identification (name the chord, compare strings) is the wrong tool:
C6 is always named Am7, sus2 is renamed sus4, harmonics turn single notes into
triads, and an untuned guitar fails. Expected-chord mode asks a narrower
question with two independent detectors and fuses them.

## Pipeline

```
AnalyserNode spectrum (or PCM via PcmAnalyzer) ─▶ FrameAnalyzer
   peaks (parabolic interpolation, local noise-floor gate)
   tuning estimate (amplitude-weighted circular mean of peak deviations)
   ├─▶ chroma (tuning-compensated, peaks ≤ 2 kHz)          ─▶ 1. Chord ID
   ├─▶ multi-pitch notes, bass (harmonic suppression)       ─▶ 2. Pitch detection
   ├─▶ spectral-flux onsets, onset-gated note tracking
   └─▶ MPM single-note pitch (time domain, when one note dominates)
ExpectedChordDetector: attempt window + fusion ─▶ ExpectedChordResult, onMatch
```

### 1. Chord ID: "what chord do I hear?"

Each frame's chroma is scored by cosine against **harmonic templates**: each
chord tone contributes its first 6 partials at 0.6^(h-1) (0, +12, +19, +24,
+28, +31 semitones), so the template already expects the fifth and third that
partials 3 and 5 add. The vocabulary is every catalogue quality
(`CHORD_QUALITIES`, 25 qualities) on 12 roots, plus every single note and every
dyad as "not a chord" competitors.

- The expected score is the best over the acceptable sets: required tones plus
  any subset of the optional ones (the perfect 5th of a 7th-or-larger chord, the
  9th of a 13th).
- `expectedRank` counts distinct pitch sets that beat it (ties count as top);
  `margin` = expected score minus the best *other* set.
- Chord ID agrees when score ≥ `threshold` (0.88) and margin ≥ -`margin`
  (0.02), either on `sustainFrames` consecutive frames that also pass the pitch
  check (block), or on the chroma integrated over the window (which is what
  makes a broken chord identifiable at all).
- `detectedChord` is the open-ended reading of the current frame (null when a
  note or dyad explains it best), spelled for the expected chord's key, with 3
  alternatives. `chordId.best` is the window's reading.

### 2. Pitch detection: "which notes do I hear?"

`detectPitches` is iterative harmonic-sum estimation with spectral-smoothness
suppression (after Klapuri 2006), on tuning-compensated semitone candidates
E1-E7:

- salience = Σ g(h)·residual amplitude at partial h (h ≤ 10, tolerance 35 + 4h
  cents), g(h) = (f0 + 52) / (h·f0 + 320); a candidate needs a peak at its
  fundamental.
- Bottom-up: each iteration accepts the *lowest* candidate within 25% of the
  best salience, so a note claims its own partials before they can pose as
  notes. A sub-octave with a clear fundamental replaces the winner
  (weak-fundamental piano bass).
- Partials 1-2 of an accepted note are removed; from partial 3 up only what the
  note's own envelope predicts (the larger neighbouring partial), so a G4 played
  over C3's 3rd partial survives as its excess.
- A candidate sitting on partial 3-8 of a found note must keep half that note's
  fundamental amplitude (piano unison beating can swell a partial).
- Notes are **tracked**: a note enters only within 4 frames of a spectral-flux
  onset, when its own fundamental rises ≥ 6 dB, or as an octave correction of a
  tracked note; it leaves after 2 frames undetected. A partial that swells
  mid-decay never becomes a note.
- When one note dominates, MPM on the time-domain block confirms its octave.

### Fusion over the attempt window

- **Attempt**: starts at an onset; evidence older than `windowMs` (4 s) slides
  out; `silenceResetMs` (1 s) of silence, or any frame of app playback, ends the
  attempt and re-arms `onMatch`. Sound that is already ringing when listening
  resumes (the tail of the app's own playback) cannot start an attempt.
- **Evidence**: a pitch class (and a MIDI note) counts only in runs of ≥
  `toneFrames` (2) consecutive frames at salience ≥ 0.2, so the onset frame's
  half-filled window and hammer noise never count. `firstAt` is the start of
  the first such run.
- **Wrong notes**: a non-chord tone is *extra* when its summed salience reaches
  `extraRatio` (0.5) of the weakest heard required tone (at least half the mean
  required tone). A clear wrong note (≥ 3 frames, mean salience ≥ 0.3) stays
  extra for the rest of the attempt; a frame with an unconfirmed non-chord tone
  waits one frame before matching.
- **Block**: every required tone present and no extra in `sustainFrames` (3)
  consecutive frames.
- **Broken / arpeggio / one at a time**: every required tone heard (≥ 2 frames)
  within the window, no extra.
- **Bass / inversion**: the window's bass is its lowest sustained note. With a
  bass in the expectation (`"C/E"`, `{ bass }`, or the lowest of `notes`) and
  `requireBass` (default), the bass must match.
- **Match**: pitch check passes, and either chord ID agrees (`agree`) or
  `acceptPitchOnly` (default true; `pitch-only`). Chord ID alone (`id-only`)
  never matches: template scores tolerate a missing tone (REVIEW.md measured
  23% FAR for chord-ID-only when the played chord is a superset of the target,
  and partial chords score high), so every required tone must actually be heard.
- **Ambiguity**: when the pitch set matches but chord ID names the same notes
  differently (C6 heard as Am7, Csus2 as Gsus4), the expectation wins and
  `messages` says so (`chordId.sameNotes`).

### Confidence (`confidence` 0..1, `matchConfidence` = round(100 × confidence))

```
coverage = mean over required tones r of min(1, frames_r / toneFrames)
purity   = 1 - clamp01(max over extras x of evidence_x / mean required evidence)
P        = coverage × purity × (bass ok ? 1 : 0.5)                  pitch evidence
I        = clamp01((s - 0.70) / 0.30) × clamp01(0.5 + m / 0.10)     identification
           (s, m) = expected score and margin: per-frame when block ID is
           sustained, otherwise on the window's integrated chroma
confidence = clamp01(0.5·P + 0.5·I + 0.15·[agree] - 0.15·[disagree])
```

Agreement of the two detectors raises it, disagreement lowers it; pitch-only
and id-only add nothing. A pitch-only match typically reports 50-70; an agreed
block chord 85-100.

### Style (`style.block` + `style.broken` = 100) and `mode`

`block%` = the share of heard tones (chord tones and wrong notes alike) whose
first confirmed run started within `blockSpreadMs` (100 ms, about 1.5 frames)
of the earliest; a single tone so far reads as broken. `mode` is the argmax with a band: block ≥ 60, mixed 41-59,
otherwise broken; broken is refined to `single-notes` when fewer than 35% of
the frames with a chord tone held two chord tones together.

## Defaults (`EXPECTED_CHORD_DEFAULTS`)

| option | default | why |
|---|---|---|
| `windowMs` | 4000 | a slow one-note-at-a-time triad (3 × 700 ms) fits with room |
| `silenceResetMs` | 1000 | gaps between broken notes (≤ 500 ms) keep the attempt |
| `threshold` | 0.88 | REVIEW.md's ROC: flat between 0.80 and 0.90, headroom for noise |
| `margin` | 0.02 | the expected set may trail the best other set by this |
| `sustainFrames` | 3 | about 200 ms of a block chord |
| `toneFrames` | 2 | a run of 2 frames (133 ms) per tone |
| `minToneSalience` | 0.2 | relative to the frame's strongest note |
| `extraRatio` | 0.5 | |
| `blockSpreadMs` | 100 | strums (12 ms/string) are block; 250 ms arpeggios are not |
| `requireBass` | true | only applies when a bass is given |
| `acceptPitchOnly` | true | guitar block chords are pitch-only about 60% of the time |
| `playbackTailMs` | 350 | sampler release plus room |

Listener-side defaults that matter here: fftSize 8192, smoothing 0.5, frames
≥ 60 ms on rAF (66.7 ms at 60 Hz), silence floor -70 dB (AnalyserNode per-bin).

## Evaluation

Run with `pnpm eval` (both harnesses, about 10 + 3.5 min) or
`EVAL_ONLY=expected pnpm eval` (about 3.5 min). Synthetic audio, framed like an
AnalyserNode (fftSize 8192, smoothing 0.5, 66.7 ms frames, 48 kHz), chords at
-24 dBFS RMS with pink noise at 30 dB SNR unless noted. Expected-chord mode harness: 2523 cases, 188 s.

"Before" is two things: **open-ended** = the pre-review listener (bin chroma,
13 templates, sharp roots, old stabiliser) with an exact string match against
the expected chord, which is what an unlock built on ListenOverlay /
`sequenceFromChords` would have done; **review rule** = REVIEW.md's
recommended expected rule (harmonic templates, target within 0.02 of the best
other set, θ 0.88, 3 frames) on the pre-review chroma. Time is from the first
note's onset to the match.

### Targets


| set | n | after | before (open-ended) | before (review rule) | after median time (ms) | target |
|---|---|---|---|---|---|---|
| TAR block (all block groups incl. low register, detuned guitar, noisy) | 1092 | **98.2%** | 63.5% | 90.9% | 200 | >= 95% |
| TAR broken / arpeggio / one-at-a-time | 612 | **99.0%** | 63.2% | 64.5% | 933 | >= 90% |
| TAR arpeggio + broken only | 528 | **98.9%** | 73.3% | 74.8% | 800 | >= 90% |
| TAR one note at a time | 84 | **100.0%** | 0.0% | 0.0% | 1533 | >= 90% |
| FAR near misses (one tone off, relative, C6/Am7 with bass, inversion) | 552 | **0.2%** | 8.3% | 4.3% | 200 | <= 1% |
| FAR silence / noise | 15 | **0.0%** | 0.0% | 0.0% | — | <= 1% |
| FAR partial (2 of 3) | 144 | **0.0%** | 29.9% | 0.0% | — | low |
| FAR single note / sung / power chord | 36 | **0.0%** | 36.1% | 5.6% | — | low |
| FAR app playback | 12 | **0.0%** | 100.0% | 100.0% | — | 0% |
| FAR superset (policy: not credited) | 48 | **0.0%** | 54.2% | 70.8% | — | policy |

All four targets are met on this synthetic set: TAR 98.2% block (≥ 95%), 98.9%
arpeggio/broken and 100% one-at-a-time (≥ 90%), FAR 0.2% near misses and 0%
silence/noise (≤ 1%). The only false accept is a C6-with-C-bass target
answered by an Am7 voicing with A2 in the bass, where the weak A2 fundamental
was most likely read an octave up so that C3 became the bass (1 of 12). The noise FAR rests on
15 attempts (90 s of audio, 5 noise types) plus the open-ended harness's 50 s:
no event at all, so it is 0 per minute rather than a tight percentage.

### Style classification (mode at match vs how it was played)


| played | n matched | block | broken | single-notes | mixed |
|---|---|---|---|---|---|
| block | 1072 | 99.6% | 0.1% | 0.0% | 0.3% |
| broken | 522 | 0.2% | 83.7% | 16.1% | 0.0% |
| single-notes | 84 | 0.0% | 0.0% | 100.0% | 0.0% |

"broken" includes the random-order-with-gaps group, whose notes are damped
before the next one sounds; `single-notes` is the right refinement there (the
16%). `style.broken` is > 50 for all of them.

### Per group

#### Genuine attempts (TAR, higher is better)
| group | n | after | before (open-ended) | before (review rule) | after time median / p90 | before (review) time | mode at match | agreement (agree / pitch-only / id-only) |
|---|---|---|---|---|---|---|---|---|
| block: piano mid root | 168 | **100.0%** | 68.5% | 98.2% | 133 / 200 | 267 | block 168 | 155 / 13 / 0 |
| block: piano mid 1st inv | 168 | **100.0%** | 67.9% | 100.0% | 133 / 200 | 200 | block 168 | 160 / 8 / 0 |
| block: piano high root | 168 | **100.0%** | 67.9% | 95.2% | 133 / 133 | 200 | block 168 | 140 / 28 / 0 |
| block: guitar E shape | 168 | **94.6%** | 56.5% | 95.2% | 200 / 267 | 267 | block 155, mixed 3, broken 1 | 76 / 83 / 0 |
| low register: piano close root | 84 | **95.2%** | 65.5% | 100.0% | 200 / 200 | 267 | block 80 | 65 / 15 / 0 |
| low register: exploded triad | 72 | **94.4%** | 72.2% | 98.6% | 133 / 200 | 267 | block 68 | 60 / 8 / 0 |
| block: 10 dB SNR + room | 48 | **100.0%** | 97.9% | 97.9% | 200 / 200 | 267 | block 48 | 40 / 8 / 0 |
| arpeggio up (piano, 250 ms, ringing) | 84 | **100.0%** | 100.0% | 100.0% | 667 / 933 | 800 | broken 84 | 0 / 84 / 0 |
| arpeggio down (piano, 250 ms, ringing) | 84 | **100.0%** | 97.6% | 85.7% | 667 / 933 | 800 | broken 84 | 0 / 84 / 0 |
| broken: random order, 150 ms gaps | 84 | **100.0%** | 0.0% | 0.0% | 1133 / 1667 | — | single-notes 84 | 9 / 75 / 0 |
| one note at a time, slowly (700 ms) | 84 | **100.0%** | 0.0% | 0.0% | 1533 / 2267 | — | single-notes 84 | 0 / 84 / 0 |
| arpeggio up (guitar, 180 ms, ringing) | 84 | **92.9%** | 89.3% | 100.0% | 733 / 800 | 800 | broken 78 | 8 / 70 / 0 |
| detuned -40 c (guitar block) | 48 | **95.8%** | 25.0% | 56.3% | 200 / 267 | 333 | block 46 | 15 / 31 / 0 |
| detuned -40 c (piano arpeggio) | 48 | **100.0%** | 89.6% | 95.8% | 933 / 933 | 1000 | broken 47, block 1 | 1 / 47 / 0 |
| detuned -20 c (guitar block) | 48 | **97.9%** | 85.4% | 89.6% | 200 / 267 | 333 | block 47 | 23 / 24 / 0 |
| detuned -20 c (piano arpeggio) | 48 | **100.0%** | 100.0% | 100.0% | 933 / 933 | 1000 | broken 48 | 1 / 47 / 0 |
| detuned +20 c (guitar block) | 48 | **100.0%** | 75.0% | 91.7% | 200 / 267 | 333 | block 48 | 25 / 23 / 0 |
| detuned +20 c (piano arpeggio) | 48 | **100.0%** | 100.0% | 100.0% | 933 / 933 | 1000 | broken 48 | 2 / 46 / 0 |
| detuned +40 c (guitar block) | 48 | **100.0%** | 0.0% | 0.0% | 200 / 200 | — | block 48 | 27 / 21 / 0 |
| detuned +40 c (piano arpeggio) | 48 | **100.0%** | 14.6% | 27.1% | 933 / 933 | 1000 | broken 48 | 0 / 48 / 0 |
| inversion: C/E played as C/E | 12 | **100.0%** | 100.0% | 100.0% | 133 / 200 | 200 | block 12 | 12 / 0 / 0 |
| user plays after app playback | 12 | **100.0%** | 0.0% | 100.0% | 133 / 133 | 0 | block 12 | 10 / 2 / 0 |

#### Same notes, different name (accept rate; the expectation should win)
| group | n | after | before (open-ended) | before (review rule) | after time median / p90 | before (review) time | mode at match | agreement (agree / pitch-only / id-only) |
|---|---|---|---|---|---|---|---|---|
| same notes: C6 expected, Am7 voicing played | 12 | **100.0%** | 0.0% | 100.0% | 133 / 200 | 267 | block 12 | 12 / 0 / 0 |

#### Impostors (FAR, lower is better)
| group | n | after | before (open-ended) | before (review rule) | after time median / p90 | before (review) time | mode at match | agreement (agree / pitch-only / id-only) |
|---|---|---|---|---|---|---|---|---|
| near miss: one tone off (block) | 336 | **0.0%** | 3.6% | 0.0% | — / — | — | — | — |
| near miss: one tone off (arpeggio) | 144 | **0.0%** | 15.3% | 0.0% | — / — | — | — | — |
| near miss: relative minor / major (block) | 24 | **0.0%** | 0.0% | 0.0% | — / — | — | — | — |
| near miss: relative minor / major (arpeggio) | 24 | **0.0%** | 0.0% | 0.0% | — / — | — | — | — |
| near miss: C6 with C bass expected, Am7 played | 12 | **8.3%** | 0.0% | 100.0% | 200 / 200 | 267 | block 1 | 1 / 0 / 0 |
| near miss: C/E expected, root position played | 12 | **0.0%** | 100.0% | 100.0% | — / — | 267 | — | — |
| superset (C expected, Cmaj7/C7/Cadd9 played) | 48 | **0.0%** | 54.2% | 70.8% | — / — | 667 | — | — |
| partial: 2 of 3 tones (block) | 72 | **0.0%** | 31.9% | 0.0% | — / — | — | — | — |
| partial: 2 of 3 tones (arpeggio) | 72 | **0.0%** | 27.8% | 0.0% | — / — | — | — | — |
| single note / sung note / power chord | 36 | **0.0%** | 36.1% | 5.6% | — / — | 333 | — | — |
| app playback (suppressed) | 12 | **0.0%** | 100.0% | 100.0% | — / — | 267 | — | — |
| silence / noise | 15 | **0.0%** | 0.0% | 0.0% | — / — | — | — | — |

**Genuine misses (26):** block: guitar E shape sus4 ×5; arpeggio up (guitar, 180 ms, ringing) sus4 ×4; low register: exploded triad maj ×2; block: guitar E shape maj7 ×2; detuned -40 c (guitar block) 7 ×2; arpeggio up (guitar, 180 ms, ringing) maj7 ×2; low register: piano close root sus2 ×1; detuned -20 c (guitar block) 7 ×1; block: guitar E shape dim ×1; block: guitar E shape m7b5 ×1; low register: exploded triad sus2 ×1; low register: exploded triad m ×1

**False accepts (1):** near miss: C6 with C bass expected, Am7 played 6 ×1

Why genuine attempts missed (final state): missing 1 tone(s) ×17, extra tone heard ×9

Most misses are guitar voicings where a string's comb-filter null (pluck
position) leaves one tone too weak for two frames, and exploded low triads
whose weak-fundamental root is read an octave up while its 5th partial poses
as a wrong note. Both show up as "missing 1 tone" or "extra tone".

#### Sample result: block C major, piano mid, at match (expected "C")
```json
{
  "t": 533.3333333333334,
  "status": "matched",
  "matchConfidence": 91,
  "confidence": 0.912,
  "mode": "block",
  "style": {"block":100,"broken":0},
  "notes": [{"name":"C4","pc":0,"midi":60,"spelled":"C","confidence":100},{"name":"E4","pc":4,"midi":64,"spelled":"E","confidence":79},{"name":"G4","pc":7,"midi":67,"spelled":"G","confidence":44}],
  "heardNotes": [{"name":"C4","pc":0,"midi":60,"spelled":"C","confidence":50,"firstAt":0,"frames":2},{"name":"E4","pc":4,"midi":64,"spelled":"E","confidence":40,"firstAt":0,"frames":2},{"name":"G4","pc":7,"midi":67,"spelled":"G","confidence":22,"firstAt":0,"frames":2}],
  "heard": [{"pc":0,"name":"C","confidence":50,"firstAt":0,"frames":2,"role":"required"},{"pc":4,"name":"E","confidence":40,"firstAt":0,"frames":2,"role":"required"},{"pc":7,"name":"G","confidence":22,"firstAt":0,"frames":2,"role":"required"}],
  "missing": [],
  "missingNames": [],
  "extra": [],
  "extraNames": [],
  "bass": {"pc":0,"name":"C","midi":60},
  "chordId": {"best":"C","expectedRank":1,"margin":0.011,"score":0.957,"sameNotes":true},
  "detectedChord": {"symbol":"C","root":0,"quality":"maj","confidence":96,"pitchClasses":[0,4,7],"alternatives":[{"symbol":"Abmaj7#5","confidence":88},{"symbol":"Cmaj7","confidence":87},{"symbol":"C7","confidence":87}]},
  "agreement": "agree",
  "messages": [],
  "suppressed": false,
  "elapsedMs": 67,
  "timeToMatchMs": 67
}
```

#### Sample result: arpeggiated C major (up, ringing), at match (expected "C")
```json
{
  "t": 1066.6666666666667,
  "status": "matched",
  "matchConfidence": 50,
  "confidence": 0.5,
  "mode": "broken",
  "style": {"block":33,"broken":67},
  "notes": [{"name":"E4","pc":4,"midi":64,"spelled":"E","confidence":100},{"name":"C4","pc":0,"midi":60,"spelled":"C","confidence":89},{"name":"G4","pc":7,"midi":67,"spelled":"G","confidence":56}],
  "heardNotes": [{"name":"C4","pc":0,"midi":60,"spelled":"C","confidence":95,"firstAt":0,"frames":9},{"name":"E4","pc":4,"midi":64,"spelled":"E","confidence":85,"firstAt":267,"frames":6},{"name":"G4","pc":7,"midi":67,"spelled":"G","confidence":21,"firstAt":533,"frames":2}],
  "heard": [{"pc":0,"name":"C","confidence":95,"firstAt":0,"frames":10,"role":"required"},{"pc":4,"name":"E","confidence":85,"firstAt":267,"frames":6,"role":"required"},{"pc":7,"name":"G","confidence":21,"firstAt":533,"frames":2,"role":"required"}],
  "missing": [],
  "missingNames": [],
  "extra": [],
  "extraNames": [],
  "bass": {"pc":0,"name":"C","midi":60},
  "chordId": {"best":null,"expectedRank":3,"margin":-0.093,"score":0.863,"sameNotes":false},
  "detectedChord": {"symbol":"C","root":0,"quality":"maj","confidence":98,"pitchClasses":[0,4,7],"alternatives":[{"symbol":"C6","confidence":90},{"symbol":"Abmaj7#5","confidence":89},{"symbol":"Cmaj7","confidence":89}]},
  "agreement": "pitch-only",
  "messages": ["The notes match; chord ID did not confirm it (accepted on pitch evidence)."],
  "suppressed": false,
  "elapsedMs": 600,
  "timeToMatchMs": 600
}
```

### Open-ended listener, before vs after (accuracy.eval.ts, full grid)

| | before | after |
|---|---|---|
| Main grid strict (shown symbol = expected) | 57.2% | 63.4% |
| Main grid same notes | 88.8% | 90.0% |
| Time to correct, median / p90 | 267 / 600 ms | 267 / 400 ms |
| Guitar strict (48k) | 55.7% | 82.2% |
| Exploded triads strict (48k) | 62.5% | 91.7% |
| Detuned +20 / +35 / +45 c strict | 39.4 / 11.7 / 1.1% | 83.3 / 81.7 / 80.0% |
| Single notes, sung notes, octaves, power chords, dyads: chords emitted | 52 over 108 notes (sung note 12/12 as a major triad) | 0 |
| Silence, room tone, fan, hum | 0 / min | 0 / min |
| Progression C Am F G7 C C(re-struck) | C Am F G7 G G7 C (G7 flickers; re-strike missed) | C Am F G7 C C |

Per quality (strict), the trade-offs of bass-aware ties and sus2-before-sus4:
maj 81.6 → 95.8%, dim 86.5 → 97.9%, 6 0 → 28.3%, m6 0 → 29.8%, sus2 0 → 74.3%,
aug 32.6 → 50.0%, dim7 23.8 → 31.5%; but m7 94.0 → 73.8%, m7b5 93.5 → 75.9%
and sus4 98.6 → 38.9%, because those share their notes with 6 / m6 / sus2
chords and an inverted voicing now takes the bass's reading (an Am7 with C in
the bass is named C6). Same-notes accuracy is 87.5-99% for all of them. This is
the ambiguity REVIEW.md C3 describes; expected-chord mode does not depend on it.


## Limits and open questions

- **Synthetic audio only.** The harness models inharmonicity, weak bass
  fundamentals, unison beating, hammer/pick noise, strum spread, intonation
  error, pink noise and a room, but not a real phone mic, AGC, or a real piano.
  Record real audio before trusting thresholds in production.
- **Hand split / voicing octaves** are accepted in the spec but only the bass is
  enforced. `heardNotes` carries octaves, so enforcing a right-hand shape is a
  later policy decision.
- **Supersets** (Cmaj7, C7, Cadd9 played for C) are not credited; a pathway that
  wants "any C-family chord" can pass a reduced required set with `optional`.
- **Tuning beyond ±45 cents** is a semitone ambiguity (A+50 = Bb-50); the
  estimate converges in a few frames and is kept across attempts.
- **Very low bass** (below about A2 on a piano with a weak fundamental) can be
  read an octave high; pitch class is unaffected, but inversion checks there
  are weaker (see the C6/Am7-with-bass row).
- **Two listeners** (open-ended overlay and expected mode) each own an
  analyser; run one at a time, or feed the detector from the listener's
  `onFrame` as `useExpectedChord` does.
