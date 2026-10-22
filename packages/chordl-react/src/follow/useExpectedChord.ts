/**
 * React hook: "is the learner playing the chord we asked for?"
 *
 * Wires the live mic (ChordListener, frame analyses via `onFrame`) into one
 * {@link ExpectedChordDetector} per mount and exposes the latest result for a
 * practice UI. Changing `expected` starts a new attempt without restarting the
 * mic; `isPlaying` suppresses detection while the app's own audio sounds (plus
 * `playbackTailMs`), so a demo playback never matches itself.
 *
 * @example
 * ```tsx
 * function Practice({ chord }: { chord: string }) {
 *   const [on, setOn] = useState(false);
 *   const { status, result, matched, reset, unlock } = useExpectedChord({
 *     expected: chord,          // "C", "Bbmaj7", { symbol: "C/E" }, { pitchClasses: [0, 4, 7] }
 *     active: on,
 *     onMatch: () => playDing(),
 *   });
 *   return (
 *     <div className="expected-chord">
 *       <button className="btn-mic" onClick={() => { unlock(); setOn(true); }}>Listen</button>
 *       {status === "denied" && <p>Allow the microphone to continue.</p>}
 *       <p>{matched ? "Nice!" : result?.missingNames.join(", ")}</p>
 *       <button className="btn-retry" onClick={reset}>Try again</button>
 *     </div>
 *   );
 * }
 * ```
 *
 * The mic listener is injectable (`createListener`) so the wiring can be tested
 * without real audio. Detector tuning options are read once, at mount.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChordListener, ExpectedChordDetector } from "@pepperhorn/chordl-listen";
import type {
  ExpectedChordInput, ExpectedChordOptions, ExpectedChordResult, FrameAnalysis,
} from "@pepperhorn/chordl-listen";
import { isPermissionDenied } from "./isPermissionDenied";

export type ExpectedChordMicStatus = "idle" | "listening" | "denied" | "error";

/** Minimal surface the hook needs from a frame-producing mic listener — real or faked. */
export interface ExpectedChordListener {
  start(): Promise<void>;
  stop(): void;
  unlock?(): void;
}

export interface UseExpectedChordOptions
  extends Omit<ExpectedChordOptions, "onMatch" | "onUpdate" | "suppressWhile"> {
  /** The chord to listen for: "C", "Bbmaj7", { symbol: "C/E" }, { pitchClasses: [...] }. */
  expected: ExpectedChordInput;
  /** Whether the mic is on. */
  active: boolean;
  /** True while the app's own audio plays; detection is ignored (plus playbackTailMs). */
  isPlaying?: boolean;
  /** Fired once per attempt, on the frame the chord matches. */
  onMatch?: (result: ExpectedChordResult) => void;
  /** Throttle React state updates (ms of frame time, default 100); the detector still sees every frame. */
  updateIntervalMs?: number;
  /** Inject a listener (tests); defaults to a real {@link ChordListener} feeding `onFrame`. */
  createListener?: (
    onFrame: (analysis: FrameAnalysis) => void,
    onError: (e: Error) => void,
  ) => ExpectedChordListener;
}

export interface ExpectedChordState {
  /** Mic status. */
  status: ExpectedChordMicStatus;
  /** Latest detector result (status, matchConfidence, style, mode, notes, missing, ...); null before any frame of this attempt. */
  result: ExpectedChordResult | null;
  /** The expected chord has matched in this attempt. */
  matched: boolean;
  /** Last error message, if any. */
  errorMsg: string;
  /** Start a new attempt (re-arms onMatch). */
  reset(): void;
  /** Call from a click/tap handler before or while activating (iOS AudioContext unlock). */
  unlock(): void;
}

export function useExpectedChord(options: UseExpectedChordOptions): ExpectedChordState {
  const {
    expected, active, isPlaying = false, onMatch, updateIntervalMs = 100, createListener, ...detectorOptions
  } = options;

  const [status, setStatus] = useState<ExpectedChordMicStatus>("idle");
  const [result, setResult] = useState<ExpectedChordResult | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  // Latest values kept in refs so the listener / detector closures are stable.
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const onMatchRef = useRef(onMatch);
  onMatchRef.current = onMatch;
  const intervalRef = useRef(updateIntervalMs);
  intervalRef.current = updateIntervalMs;
  const createRef = useRef(createListener);
  createRef.current = createListener;
  const activeRef = useRef(active);
  activeRef.current = active;

  // Throttle bookkeeping (frame time of the last pushed result, and its status).
  const lastPush = useRef<{ t: number; status: string | null }>({ t: -Infinity, status: null });

  const fail = useCallback((err: Error) => {
    setStatus(isPermissionDenied(err) ? "denied" : "error");
    setErrorMsg(err.message);
  }, []);

  // One detector per mount; options are read once.
  const detectorRef = useRef<ExpectedChordDetector | null>(null);
  const initRef = useRef({ expected, detectorOptions });
  const getDetector = useCallback((): ExpectedChordDetector | null => {
    if (detectorRef.current) return detectorRef.current;
    try {
      detectorRef.current = new ExpectedChordDetector(initRef.current.expected, {
        ...initRef.current.detectorOptions,
        suppressWhile: () => isPlayingRef.current,
        onMatch: (r) => onMatchRef.current?.(r),
      });
    } catch (e) {
      fail(e as Error);
    }
    return detectorRef.current;
  }, [fail]);

  const startAttempt = useCallback(() => {
    lastPush.current = { t: -Infinity, status: null };
    setResult(null);
  }, []);

  // Changing the expected chord (by value, not identity) starts a new attempt.
  const expectedKey = useMemo(() => JSON.stringify(expected), [expected]);
  const appliedKey = useRef(expectedKey);
  useEffect(() => {
    if (appliedKey.current === expectedKey) return;
    appliedKey.current = expectedKey;
    const detector = detectorRef.current;
    try {
      if (detector) detector.setExpected(expected);
      else initRef.current = { ...initRef.current, expected };
    } catch (e) {
      fail(e as Error);
    }
    startAttempt();
    // expectedKey stands in for `expected`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expectedKey, fail, startAttempt]);

  const onFrame = useCallback((analysis: FrameAnalysis) => {
    if (!activeRef.current) return;
    const detector = getDetector();
    if (!detector) return;
    const r = detector.update(analysis);
    const last = lastPush.current;
    if (r.status !== last.status || r.t - last.t >= intervalRef.current) {
      lastPush.current = { t: r.t, status: r.status };
      setResult(r);
    }
  }, [getDetector]);

  // The listener is created lazily (by unlock() or activation) and reused.
  const listenerRef = useRef<ExpectedChordListener | null>(null);
  const getListener = useCallback((): ExpectedChordListener => {
    if (!listenerRef.current) {
      const factory = createRef.current;
      listenerRef.current = factory
        ? factory(onFrame, (e) => { if (activeRef.current) fail(e); })
        : new ChordListener({
          onFrame: (_c, _chroma, a) => onFrame(a),
          onError: (e) => { if (activeRef.current) fail(e); },
          suppressWhile: () => isPlayingRef.current,
          playbackTailMs: initRef.current.detectorOptions.playbackTailMs,
        });
    }
    return listenerRef.current;
  }, [onFrame, fail]);

  useEffect(() => {
    if (!active) {
      setStatus("idle");
      return;
    }
    getDetector();
    setErrorMsg("");
    let cancelled = false;
    const listener = getListener();
    listener
      .start()
      .then(() => { if (!cancelled) setStatus("listening"); })
      .catch(() => { /* onError already handled */ });
    return () => {
      cancelled = true;
      listener.stop();
    };
  }, [active, getDetector, getListener]);

  // Drop the listener on unmount.
  useEffect(() => () => { listenerRef.current = null; }, []);

  const reset = useCallback(() => {
    detectorRef.current?.reset();
    startAttempt();
  }, [startAttempt]);

  const unlock = useCallback(() => { getListener().unlock?.(); }, [getListener]);

  return { status, result, matched: result?.status === "matched", errorMsg, reset, unlock };
}
