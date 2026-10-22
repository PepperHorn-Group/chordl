/**
 * ChordListener lifecycle against a fake browser (REVIEW I-lifecycle items).
 * `it.fails` = desired behaviour the listener does not have yet.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { ChordListener } from "../src";

type Listener = () => void;

class FakeTrack {
  stopped = false;
  private listeners = new Map<string, Listener[]>();
  stop() { this.stopped = true; }
  addEventListener(type: string, fn: Listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener() {}
  set onended(fn: Listener | null) { if (fn) this.addEventListener("ended", fn); }
  fire(type: string) { for (const fn of this.listeners.get(type) ?? []) fn(); }
}

class FakeCtx {
  static resumeNeverSettles = false;
  static last: FakeCtx | null = null;
  state = "suspended";
  sampleRate = 48000;
  closed = 0;
  private listeners = new Map<string, Listener[]>();
  constructor() { FakeCtx.last = this; }
  resume() {
    if (FakeCtx.resumeNeverSettles) return new Promise<void>(() => {});
    this.state = "running";
    return Promise.resolve();
  }
  close() { this.closed++; this.state = "closed"; return Promise.resolve(); }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createAnalyser() {
    return { fftSize: 2048, smoothingTimeConstant: 0.8, frequencyBinCount: 4096, getFloatFrequencyData() {} };
  }
  addEventListener(type: string, fn: Listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener() {}
  set onstatechange(fn: Listener | null) { if (fn) this.addEventListener("statechange", fn); }
  fire(type: string) { for (const fn of this.listeners.get(type) ?? []) fn(); }
}

let track: FakeTrack;
let gumResolve: (() => void) | null = null;
let deferGum = false;

beforeEach(() => {
  track = new FakeTrack();
  FakeCtx.resumeNeverSettles = false;
  deferGum = false;
  const g = globalThis as Record<string, unknown>;
  g.window = globalThis;
  g.AudioContext = FakeCtx;
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => {};
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => new Promise((res) => {
          const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
          if (deferGum) gumResolve = () => res(stream); else res(stream);
        }),
      },
    },
  });
});

const settledWithin = (p: Promise<unknown>, ms: number) =>
  Promise.race([p.then(() => true, () => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

describe("ChordListener lifecycle", () => {
  it("stop() during the permission prompt releases the mic once granted", async () => {
    deferGum = true;
    const l = new ChordListener();
    const p = l.start();
    l.stop();
    gumResolve!();
    await p;
    expect(track.stopped).toBe(true);
    expect(l.isRunning).toBe(false);
  });

  it("stop() closes the AudioContext and stops the tracks", async () => {
    const l = new ChordListener();
    await l.start();
    l.stop();
    expect(track.stopped).toBe(true);
    expect(FakeCtx.last!.closed).toBe(1);
  });

  it.fails("start() settles (rejects or resolves) when AudioContext.resume() never settles — iOS outside a user gesture", async () => {
    FakeCtx.resumeNeverSettles = true;
    const l = new ChordListener();
    expect(await settledWithin(l.start(), 200)).toBe(true);
  });

  it.fails("reports when the mic track ends (permission revoked, device unplugged, another app takes the mic)", async () => {
    const errors: Error[] = [];
    const l = new ChordListener({ onError: (e) => errors.push(e) });
    await l.start();
    track.fire("ended");
    expect(errors.length + (l.isRunning ? 0 : 1)).toBeGreaterThan(0);
  });

  it.fails("recovers or reports when the AudioContext is interrupted/suspended mid-session (iOS call, tab backgrounded)", async () => {
    const errors: Error[] = [];
    const l = new ChordListener({ onError: (e) => errors.push(e) });
    await l.start();
    const ctx = FakeCtx.last!;
    ctx.state = "interrupted";
    ctx.fire("statechange");
    // either it tried to resume, or it told the UI
    expect(ctx.state === "running" || errors.length > 0).toBe(true);
  });
});
