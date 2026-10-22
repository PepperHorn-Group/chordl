/**
 * Drive the real `ChordListener` (unmodified) over a synthetic buffer.
 *
 * Installs fakes for exactly the browser surface the listener touches —
 * `navigator.mediaDevices.getUserMedia`, `window.AudioContext`,
 * `requestAnimationFrame`, `performance.now` — and steps a simulated 60 Hz
 * display clock. The AudioContext's analyser is a spec-faithful
 * `FakeAnalyser` reading the buffer up to the simulated "now", so frame
 * pacing (rAF throttled to `frameIntervalMs`), smoothing, the silence gate,
 * chroma, matching and the stabilizer all run as they would in a browser.
 */
import { ChordListener } from "../src/detect/chordListener.js";
import type { ChordListenerOptions } from "../src/detect/chordListener.js";
import type { ChordCandidate } from "../src/detect/templateMatch.js";
import { FakeAnalyser } from "./fakeAnalyser.js";
import type { FrameAnalysis } from "../src/detect/frameAnalyzer.js";

export interface FrameRecord {
  t: number; // seconds
  top: ChordCandidate | null;
  chroma: number[];
  analysis?: FrameAnalysis;
}

export interface ChordEvent {
  t: number;
  chord: ChordCandidate;
}

export interface RunResult {
  frames: FrameRecord[];
  events: ChordEvent[];
  ffts: number;
}

let currentSignal: Float32Array = new Float32Array(0);
let currentRate = 48000;
let currentAnalyser: FakeAnalyser | null = null;
let nowMs = 0;
let rafCb: ((t: number) => void) | null = null;
let installed = false;

class FakeAudioContext {
  state = "running";
  sampleRate = currentRate;
  async resume() { this.state = "running"; }
  async close() { this.state = "closed"; }
  createMediaStreamSource() { return { connect() {} }; }
  createAnalyser() {
    currentAnalyser = new FakeAnalyser(currentSignal);
    return currentAnalyser;
  }
}

function install(): void {
  if (installed) return;
  installed = true;
  const g = globalThis as Record<string, unknown>;
  g.window = globalThis;
  g.AudioContext = FakeAudioContext;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      },
    },
  });
  g.requestAnimationFrame = (cb: (t: number) => void) => { rafCb = cb; return 1; };
  g.cancelAnimationFrame = () => { rafCb = null; };
  Object.defineProperty(globalThis, "performance", {
    configurable: true,
    value: { now: () => nowMs },
  });
}

export interface RunOptions extends Omit<ChordListenerOptions, "onChord" | "onFrame" | "onError"> {
  /** Display refresh rate driving rAF. Default 60. */
  refreshHz?: number;
}

export async function runListener(
  signal: Float32Array,
  sampleRate: number,
  options: RunOptions = {},
): Promise<RunResult> {
  install();
  currentSignal = signal;
  currentRate = sampleRate;
  nowMs = 0;
  rafCb = null;
  const frames: FrameRecord[] = [];
  const events: ChordEvent[] = [];
  const { refreshHz = 60, ...listenerOpts } = options;
  const listener = new ChordListener({
    confirmFrames: 3,
    minConfidence: 0.86, // what ListenOverlay / useFollowAlong pass
    ...listenerOpts,
    onFrame: (top, chroma, analysis) => frames.push({ t: nowMs / 1000, top, chroma: chroma.slice(), analysis }),
    onChord: (chord) => events.push({ t: nowMs / 1000, chord }),
  });
  await listener.start();
  const analyser = currentAnalyser!;
  const durMs = (signal.length / sampleRate) * 1000;
  const tick = 1000 / refreshHz;
  for (let t = tick; t <= durMs; t += tick) {
    nowMs = t;
    analyser.cursor = Math.floor((t / 1000) * sampleRate);
    const cb = rafCb;
    rafCb = null;
    cb?.(t);
  }
  listener.stop();
  return { frames, events, ffts: analyser.computed };
}
