// chordl-listen — live microphone chord identification.
//
// Pipeline: mic -> chroma (FFT template) -> template match -> stabilizer ->
// chord symbol handed to chordl's resolver. See README for the design and the
// forward-only score follower for page turning (wired via chordl-react's
// FollowAlongOverlay).

// Detection
export { CHORD_TEMPLATES, PITCH_CLASSES, templateVector } from "./detect/templates.js";
export type { ChordTemplate } from "./detect/templates.js";
export { matchChord } from "./detect/templateMatch.js";
export type { MatchOptions } from "./detect/templateMatch.js";
export type { ChordCandidate } from "./detect/templateMatch.js";
export { chromaFromSpectrum, chromaFromPeaks, spectrumLoudness } from "./detect/chroma.js";
export { pickPeaks, freqToMidi, midiToFreq } from "./detect/peaks.js";
export type { SpectralPeak, PeakOptions } from "./detect/peaks.js";
export { estimateTuningCents, TuningEstimator } from "./detect/tuning.js";
export type { TuningEstimatorOptions } from "./detect/tuning.js";
export { detectPitches } from "./detect/pitch.js";
export type { PitchFrame, PitchNote, PitchOptions } from "./detect/pitch.js";
export { mpmPitch } from "./detect/mono.js";
export type { MonoPitch, MonoOptions } from "./detect/mono.js";
export { fft } from "./dsp/fft.js";
export { OnsetDetector } from "./detect/onset.js";
export type { OnsetOptions, OnsetResult } from "./detect/onset.js";
export { FrameAnalyzer } from "./detect/frameAnalyzer.js";
export type { FrameAnalysis, FrameAnalyzerOptions, AnalyzeInput } from "./detect/frameAnalyzer.js";
export type { ChromaOptions } from "./detect/chroma.js";
export { ChordStabilizer } from "./detect/stabilizer.js";
export type { StabilizerConfig, StabilizerResult } from "./detect/stabilizer.js";
export { ChordListener } from "./detect/chordListener.js";
export type { ChordListenerOptions, ListenerStatus } from "./detect/chordListener.js";
export { ListenError, classifyMicError } from "./detect/errors.js";
export type { ListenErrorCode } from "./detect/errors.js";
export { PlaybackGate } from "./detect/playbackGate.js";
export type { PlaybackGateOptions } from "./detect/playbackGate.js";

// Resolve
export { toChordSymbol } from "./resolve/toChordSymbol.js";
export type { ToChordSymbolOptions } from "./resolve/toChordSymbol.js";
export {
  CHORD_QUALITIES, parseChordSymbol, spellChord, spellPitchClass, spellInChord, pitchClassName,
  noteNameToPitchClass, samePitchClassSet,
} from "./resolve/chordSymbol.js";
export type { ChordQuality, ChordTone, ParsedChord, RootSpelling, SpellContext } from "./resolve/chordSymbol.js";

// Follow (page turning — driven by FollowAlongOverlay in chordl-react)
export { SequenceFollower, FOLLOW_ALONG_DEFAULTS } from "./follow/sequenceFollower.js";
export type { ExpectedChord, FollowerConfig, FollowResult } from "./follow/types.js";

// Expected-chord mode (two-detector fusion; see DESIGN.md)
export { ExpectedChordDetector, EXPECTED_CHORD_DEFAULTS } from "./expected/expectedChord.js";
export type {
  ExpectedChordSpec, ExpectedChordInput, ExpectedChordOptions, ExpectedChordResult, ExpectedStatus,
  PlayMode, Agreement, HeardNote, HeardPitchClass, DetectedChord,
} from "./expected/expectedChord.js";
export { vocabulary, harmonicTemplate } from "./expected/vocabulary.js";
export type { VocabEntry, VocabChord } from "./expected/vocabulary.js";
export { PcmAnalyzer } from "./dsp/pcmAnalyzer.js";
export type { PcmAnalyzerOptions, PcmFrame } from "./dsp/pcmAnalyzer.js";
