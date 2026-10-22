/**
 * ChordListener lifecycle against a fake browser (REVIEW I-lifecycle items).
 * `it.fails` = desired behaviour the listener does not have yet.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { ChordListener, ListenError, PlaybackGate, classifyMicError } from "../src";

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
  static closeRejects = false;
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
  close() {
    this.closed++;
    this.state = "closed";
    return FakeCtx.closeRejects ? Promise.reject(new Error("close failed")) : Promise.resolve();
  }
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
let gumError: Error | null = null;

beforeEach(() => {
  track = new FakeTrack();
  FakeCtx.resumeNeverSettles = false;
  FakeCtx.closeRejects = false;
  FakeCtx.last = null;
  deferGum = false;
  gumError = null;
  const g = globalThis as Record<string, unknown>;
  g.window = globalThis;
  g.AudioContext = FakeCtx;
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => {};
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => new Promise((res, rej) => {
          if (gumError) { rej(gumError); return; }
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

  it("start() settles (rejects or resolves) when AudioContext.resume() never settles — iOS outside a user gesture", async () => {
    FakeCtx.resumeNeverSettles = true;
    const l = new ChordListener();
    expect(await settledWithin(l.start(), 200)).toBe(true);
  });

  it("reports when the mic track ends (permission revoked, device unplugged, another app takes the mic)", async () => {
    const errors: Error[] = [];
    const l = new ChordListener({ onError: (e) => errors.push(e) });
    await l.start();
    track.fire("ended");
    expect(errors.length + (l.isRunning ? 0 : 1)).toBeGreaterThan(0);
  });

  it("recovers or reports when the AudioContext is interrupted/suspended mid-session (iOS call, tab backgrounded)", async () => {
    const errors: Error[] = [];
    const l = new ChordListener({ onError: (e) => errors.push(e) });
    await l.start();
    const ctx = FakeCtx.last!;
    ctx.state = "interrupted";
    ctx.fire("statechange");
    // either it tried to resume, or it told the UI
    expect(ctx.state === "running" || errors.length > 0).toBe(true);
  });

  it("reports a suspended context instead of hanging, and tells the UI", async () => {
    FakeCtx.resumeNeverSettles = true;
    const statuses: string[] = [];
    const l = new ChordListener({ onStatus: (st) => statuses.push(st) });
    await l.start();
    expect(statuses).toContain("suspended");
  });

  it("unlock() creates and resumes the AudioContext synchronously inside a user gesture, and start() reuses it", async () => {
    const l = new ChordListener();
    l.unlock();
    const ctx = FakeCtx.last!;
    expect(ctx).not.toBeNull();
    await l.start();
    expect(FakeCtx.last).toBe(ctx);
    expect(ctx.state).toBe("running");
  });

  it("classifies permission denial by error name, not message (REVIEW I6g)", async () => {
    const denied = Object.assign(new Error("whatever the browser says"), { name: "NotAllowedError" });
    gumError = denied;
    const errors: Error[] = [];
    const l = new ChordListener({ onError: (e) => errors.push(e) });
    await expect(l.start()).rejects.toBeInstanceOf(ListenError);
    expect((errors[0] as ListenError).code).toBe("permission-denied");
    expect(errors[0].name).toBe("NotAllowedError");
    expect(classifyMicError(Object.assign(new Error("x"), { name: "NotFoundError" })).code).toBe("no-device");
    expect(classifyMicError(Object.assign(new Error("x"), { name: "NotReadableError" })).code).toBe("device-busy");
  });

  it("a rejected AudioContext.close() does not escape as an unhandled rejection (REVIEW I6e)", async () => {
    FakeCtx.closeRejects = true;
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    process.on("unhandledRejection", onUnhandled);
    const l = new ChordListener();
    await l.start();
    l.stop();
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
  });

  it("a track ending stops the listener and reports track-ended", async () => {
    const errors: ListenError[] = [];
    const l = new ChordListener({ onError: (e) => errors.push(e as ListenError) });
    await l.start();
    track.fire("ended");
    expect(l.isRunning).toBe(false);
    expect(errors[0].code).toBe("track-ended");
  });
});

describe("PlaybackGate (REVIEW I7: the app's own audio must not unlock a step)", () => {
  it("suppresses while playback is active and for the tail after it stops", () => {
    let now = 0;
    const g = new PlaybackGate({ tailMs: 300, now: () => now });
    expect(g.suppressed()).toBe(false);
    g.setActive(true);
    now = 1000;
    expect(g.suppressed()).toBe(true);
    g.setActive(false);
    now = 1200;
    expect(g.suppressed()).toBe(true);
    now = 1301;
    expect(g.suppressed()).toBe(false);
  });

  it("honours a suppressWhile predicate", () => {
    let playing = true;
    let now = 0;
    const g = new PlaybackGate({ tailMs: 100, suppressWhile: () => playing, now: () => now });
    expect(g.suppressed()).toBe(true);
    playing = false;
    now = 50;
    expect(g.suppressed()).toBe(true);
    now = 151;
    expect(g.suppressed()).toBe(false);
  });
});
