/**
 * Live microphone chord listener.
 *
 * Wires the pipeline together: mic -> AnalyserNode FFT -> chroma -> template
 * match -> stabilizer -> "chord changed" callbacks. The UI decides what to do
 * with the events (show the current chord, or accumulate unique chords for a
 * record session); this class only produces a stable stream.
 *
 * Lifecycle (REVIEW I6):
 * - `unlock()` creates and resumes the AudioContext synchronously; call it
 *   from the click / tap handler so iOS Safari lets audio run. `start()` reuses
 *   that context.
 * - `start()` never hangs on a context that will not resume: it resolves once
 *   the mic is wired, reports `onStatus("suspended")`, and raises an
 *   `audio-suspended` error if the context is still not running after
 *   `resumeTimeoutMs`.
 * - A mic track ending (permission revoked, device unplugged, another app
 *   taking it) stops the listener with a `track-ended` error. An interrupted
 *   or suspended context mid-session is resumed, or reported as `interrupted`.
 * - Errors are `ListenError`s with a `code`; DOMException names are kept.
 *
 * Self-playback (REVIEW I7): frames are ignored while `suppressWhile()` is
 * true or `setPlaybackActive(true)` is set, plus `playbackTailMs`.
 */
import { matchChord } from "./templateMatch.js";
import { FrameAnalyzer } from "./frameAnalyzer.js";
import type { FrameAnalysis, FrameAnalyzerOptions } from "./frameAnalyzer.js";
import type { ChordCandidate } from "./templateMatch.js";
import { ChordStabilizer } from "./stabilizer.js";
import type { StabilizerConfig } from "./stabilizer.js";
import { ListenError, classifyMicError } from "./errors.js";
import { PlaybackGate } from "./playbackGate.js";

export type ListenerStatus = "starting" | "running" | "suspended" | "stopped" | "error";

export interface ChordListenerOptions extends StabilizerConfig {
  /** AnalyserNode FFT size (power of two). Larger = finer low-freq resolution. Default 8192. */
  fftSize?: number;
  /**
   * Frames whose loudest in-band AnalyserNode bin is below this (per-bin dB,
   * not dBFS: a full-scale sine reads about -13.6) are treated as silence. Default -70.
   */
  silenceFloorDb?: number;
  /** Minimum ms between analysis frames. Default 60. */
  frameIntervalMs?: number;
  /** AnalyserNode smoothingTimeConstant. Default 0.5. */
  smoothingTimeConstant?: number;
  /** How long a suspended AudioContext may stay suspended after start() before an error. Default 3000 ms. */
  resumeTimeoutMs?: number;
  /** Polled every frame; while true (and for playbackTailMs after) detection is ignored. */
  suppressWhile?: () => boolean;
  /** Keep ignoring detection this long after the app's playback stops. Default 350 ms. */
  playbackTailMs?: number;
  /**
   * A frame only names a chord when the pitch detector hears at least this
   * many distinct pitch classes (salience >= 0.2). Single notes, sung notes
   * and dyads then stay silent instead of reading as triads (REVIEW I3).
   * Default 3; 0 disables.
   */
  minPitchClasses?: number;
  /** Re-emit the held chord when it is struck again (an onset), even without silence. Default true. */
  reemitOnOnset?: boolean;
  /** Advanced analysis options (peaks, tuning, pitch, onset). */
  analysis?: Omit<FrameAnalyzerOptions, "silenceFloorDb">;
  /** Fired once each time a new stable chord is confirmed. */
  onChord?: (chord: ChordCandidate) => void;
  /**
   * Fired every analyzed frame with the raw top candidate (or null), the
   * chroma, and the full frame analysis (notes heard, bass, tuning, onset).
   * Feed `analysis` to an ExpectedChordDetector for expected-chord mode.
   */
  onFrame?: (candidate: ChordCandidate | null, chroma: number[], analysis: FrameAnalysis) => void;
  /** Fired once when the held chord is released after sustained silence. */
  onRelease?: () => void;
  /**
   * Fired when starting the microphone fails (start() also rejects with the
   * same error) and for errors after start: track ended, context interrupted.
   */
  onError?: (err: ListenError) => void;
  /** Lifecycle status changes, for "Tap to start" / "Mic lost" UI. */
  onStatus?: (status: ListenerStatus) => void;
}

type TimeProvider = () => number;

type Ctx = AudioContext & { onstatechange: (() => void) | null };

export class ChordListener {
  private readonly opts: Required<
    Pick<ChordListenerOptions, "fftSize" | "silenceFloorDb" | "frameIntervalMs" | "smoothingTimeConstant" | "resumeTimeoutMs">
  > &
    Pick<ChordListenerOptions, "onChord" | "onFrame" | "onError" | "onRelease" | "onStatus">;
  private readonly stabilizer: ChordStabilizer;
  private readonly gate: PlaybackGate;
  private readonly analyzer: FrameAnalyzer;
  private readonly minPitchClasses: number;
  private readonly reemitOnOnset: boolean;
  private timeDomain: Float32Array | null = null;

  private stream: MediaStream | null = null;
  private ctx: Ctx | null = null;
  private analyser: AnalyserNode | null = null;
  private spectrum: Float32Array | null = null;
  private rafId: number | null = null;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFrame = 0;
  private running = false;
  // Bumped by stop(); start() re-reads it after each await so a stop() that
  // lands mid-startup (e.g. overlay closed during the mic-permission prompt)
  // doesn't leave an orphaned stream/context/loop running.
  private startToken = 0;
  private readonly now: TimeProvider;

  constructor(options: ChordListenerOptions = {}) {
    this.opts = {
      fftSize: options.fftSize ?? 8192,
      silenceFloorDb: options.silenceFloorDb ?? -70,
      frameIntervalMs: options.frameIntervalMs ?? 60,
      smoothingTimeConstant: options.smoothingTimeConstant ?? 0.5,
      resumeTimeoutMs: options.resumeTimeoutMs ?? 3000,
      onChord: options.onChord,
      onFrame: options.onFrame,
      onError: options.onError,
      onRelease: options.onRelease,
      onStatus: options.onStatus,
    };
    this.stabilizer = new ChordStabilizer({
      confirmFrames: options.confirmFrames,
      minConfidence: options.minConfidence,
      releaseFrames: options.releaseFrames,
      holdMargin: options.holdMargin,
      dropoutFrames: options.dropoutFrames,
    });
    this.now =
      typeof performance !== "undefined" ? () => performance.now() : () => Date.now();
    this.minPitchClasses = options.minPitchClasses ?? 3;
    this.reemitOnOnset = options.reemitOnOnset ?? true;
    this.analyzer = new FrameAnalyzer({ ...options.analysis, silenceFloorDb: this.opts.silenceFloorDb });
    this.gate = new PlaybackGate({
      suppressWhile: options.suppressWhile,
      tailMs: options.playbackTailMs,
      now: () => this.now(),
    });
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** The AudioContext state ("running", "suspended", ...), or null before start/unlock. */
  get audioState(): string | null {
    return this.ctx?.state ?? null;
  }

  /** Mark the app's own playback as active / stopped (REVIEW I7). */
  setPlaybackActive(active: boolean): void {
    this.gate.setActive(active);
  }

  /**
   * Create and resume the AudioContext synchronously. Call it inside a user
   * gesture (click / tap handler) before `start()`; iOS only lets a context
   * run when it is resumed from a gesture.
   */
  unlock(): void {
    if (!this.ctx || this.ctx.state === "closed") this.ctx = this.createContext();
    if (this.ctx && this.ctx.state !== "running") this.ctx.resume().catch(() => {});
  }

  /** Request the mic and begin analysis. Resolves once wired (or rejects with a ListenError). */
  async start(): Promise<void> {
    if (this.running) return;
    const token = ++this.startToken;
    // If stop() ran while we were awaiting, bail and release anything acquired.
    const abandoned = () => this.startToken !== token;
    this.opts.onStatus?.("starting");
    try {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        throw new ListenError("unsupported", "Microphone access is not available (insecure context or unsupported browser)");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (abandoned()) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.stream = stream;

      if (!this.ctx || this.ctx.state === "closed") this.ctx = this.createContext();
      const ctx = this.ctx!;
      // Do not await resume(): outside a user gesture it may never settle (iOS).
      if (ctx.state !== "running") ctx.resume().catch(() => {});

      const source = ctx.createMediaStreamSource(stream);
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = this.opts.fftSize;
      this.analyser.smoothingTimeConstant = this.opts.smoothingTimeConstant;
      source.connect(this.analyser);
      this.spectrum = new Float32Array(this.analyser.frequencyBinCount);
      this.timeDomain = typeof this.analyser.getFloatTimeDomainData === "function" ? new Float32Array(this.opts.fftSize) : null;
      this.analyzer.reset();

      this.watchTracks(stream);
      this.watchContext(ctx);

      this.stabilizer.reset();
      this.running = true;
      this.lastFrame = 0;
      this.loop();
      if (ctx.state === "running") this.opts.onStatus?.("running");
      else this.awaitResume(ctx);
    } catch (err) {
      const e = classifyMicError(err);
      this.stop();
      this.opts.onStatus?.("error");
      this.opts.onError?.(e);
      throw e;
    }
  }

  /** Stop analysis and release the microphone. */
  stop(): void {
    const wasRunning = this.running;
    this.running = false;
    this.startToken++; // abandon any start() awaiting mid-flight
    if (this.rafId != null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(this.rafId);
    }
    if (this.timerId != null) clearInterval(this.timerId);
    if (this.resumeTimer != null) clearTimeout(this.resumeTimer);
    this.rafId = null;
    this.timerId = null;
    this.resumeTimer = null;
    this.stream?.getTracks().forEach((t) => {
      (t as MediaStreamTrack).onended = null;
      t.stop();
    });
    this.stream = null;
    this.analyser = null;
    this.spectrum = null;
    this.timeDomain = null;
    if (this.ctx) {
      this.ctx.onstatechange = null;
      if (this.ctx.state !== "closed") {
        try {
          const p = this.ctx.close();
          if (p && typeof p.catch === "function") p.catch(() => {});
        } catch { /* already closed */ }
      }
    }
    this.ctx = null;
    if (wasRunning) this.opts.onStatus?.("stopped");
  }

  /** The currently held stable chord, if any. */
  current(): ChordCandidate | null {
    return this.stabilizer.current();
  }

  private createContext(): Ctx | null {
    const w = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined;
    const Ctor = (w?.AudioContext ?? w?.webkitAudioContext) as (new () => AudioContext) | undefined;
    if (!Ctor) throw new ListenError("unsupported", "Web Audio is not available in this browser");
    return new Ctor() as Ctx;
  }

  private watchTracks(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      (track as MediaStreamTrack).onended = () => {
        if (!this.running) return;
        this.fail(new ListenError("track-ended", "The microphone stopped (permission revoked, device unplugged, or taken by another app)"));
      };
    }
  }

  private watchContext(ctx: Ctx): void {
    ctx.onstatechange = () => {
      if (!this.running || this.ctx !== ctx) return;
      const state = ctx.state as string;
      if (state === "running") { this.opts.onStatus?.("running"); return; }
      if (state === "suspended" || state === "interrupted") {
        this.opts.onStatus?.("suspended");
        ctx.resume().catch((err: unknown) => {
          this.opts.onError?.(new ListenError("interrupted", "Audio was interrupted and could not resume", { cause: err }));
        });
        if ((ctx.state as string) === "running") this.opts.onStatus?.("running");
      }
    };
  }

  private awaitResume(ctx: Ctx): void {
    this.opts.onStatus?.("suspended");
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      if (this.running && this.ctx === ctx && ctx.state !== "running") {
        this.opts.onError?.(new ListenError("audio-suspended", "Audio is paused by the browser; tap to start listening"));
      }
    }, this.opts.resumeTimeoutMs);
  }

  private fail(err: ListenError): void {
    this.stop();
    this.opts.onStatus?.("error");
    this.opts.onError?.(err);
  }

  private loop = (): void => {
    if (!this.running) return;
    // Prefer rAF when available (smooth, throttles in background); fall back to
    // setInterval in environments without it.
    if (typeof requestAnimationFrame !== "undefined") {
      this.rafId = requestAnimationFrame(this.loop);
      const t = this.now();
      if (t - this.lastFrame < this.opts.frameIntervalMs) return;
      this.lastFrame = t;
      this.analyzeFrame();
    } else if (this.timerId == null) {
      this.timerId = setInterval(() => this.analyzeFrame(), this.opts.frameIntervalMs);
    }
  };

  private analyzeFrame(): void {
    if (!this.analyser || !this.spectrum) return;
    // getFloatFrequencyData signature varies across TS DOM lib versions.
    (this.analyser.getFloatFrequencyData as (a: Float32Array) => void)(this.spectrum);
    if (this.timeDomain) (this.analyser.getFloatTimeDomainData as (a: Float32Array) => void)(this.timeDomain);
    const analysis = this.analyzer.analyze({
      spectrumDb: this.spectrum,
      sampleRate: this.ctx?.sampleRate ?? 48000,
      fftSize: this.opts.fftSize,
      t: this.now(),
      timeDomain: this.timeDomain ?? undefined,
      suppressed: this.gate.suppressed(),
    });

    let top: ChordCandidate | null = null;
    let ranked: ChordCandidate[] = [];
    if (!analysis.silent && !analysis.suppressed) {
      const heard = new Set(analysis.pitches.notes.filter((n) => n.salience >= 0.2).map((n) => n.pc));
      if (heard.size >= this.minPitchClasses) {
        ranked = matchChord(analysis.chroma, 8, { bass: analysis.pitches.bass?.pc ?? null });
        top = ranked[0] ?? null;
      }
    }

    if (analysis.onset && this.reemitOnOnset) this.stabilizer.restrike();
    this.opts.onFrame?.(top, analysis.chroma, analysis);
    const { stable, changed, released } = this.stabilizer.update(top, ranked);
    if (changed && stable) this.opts.onChord?.(stable);
    if (released) this.opts.onRelease?.();
  }
}
