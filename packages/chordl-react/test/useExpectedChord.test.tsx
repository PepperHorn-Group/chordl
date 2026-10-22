import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { renderHook, cleanup } from "@testing-library/react";
import type { FrameAnalysis } from "@pepperhorn/chordl-listen";
import { useExpectedChord } from "../src/follow/useExpectedChord";
import type { UseExpectedChordOptions } from "../src/follow/useExpectedChord";

afterEach(cleanup);

const HOP = 66;

function note(midi: number, salience: number) {
  return { midi, pc: midi % 12, cents: 0, freq: 440 * 2 ** ((midi - 69) / 12), salience, rawSalience: salience };
}

/** A hand-built C major (C4 E4 G4) block-chord frame. */
function cMajorFrame(t: number, onset: boolean): FrameAnalysis {
  const notes = [note(60, 1), note(64, 0.8), note(67, 0.9)];
  const pcSalience = new Array(12).fill(0);
  for (const n of notes) pcSalience[n.pc] = n.salience;
  const pitches = { notes, pcSalience, bass: notes[0] };
  return {
    t, loudnessDb: -30, silent: false, suppressed: false, tuningCents: 0, peaks: [],
    chroma: [1, 0, 0.1, 0, 0.8, 0, 0, 0.9, 0, 0, 0, 0.1],
    pitches, rawPitches: pitches, onset, flux: onset ? 1 : 0, mono: null,
  };
}

/** Fake listener that hands the test control of the frame stream. */
function makeFakeListener(opts: { startError?: Error } = {}) {
  let onFrame: ((a: FrameAnalysis) => void) | null = null;
  let running = false;
  const stop = vi.fn(() => { running = false; });
  const factory: NonNullable<UseExpectedChordOptions["createListener"]> = (frameCb, errorCb) => {
    onFrame = frameCb;
    return {
      start: async () => {
        if (opts.startError) { errorCb(opts.startError); throw opts.startError; }
        running = true;
      },
      stop,
    };
  };
  let t = 0;
  return {
    factory,
    stop,
    get running() { return running; },
    /** Feed `n` frames of a freshly struck C major chord. */
    playC(n = 10) {
      for (let i = 0; i < n; i++) { onFrame?.(cMajorFrame(t, i === 0)); t += HOP; }
    },
  };
}

async function flush() {
  await act(async () => { await Promise.resolve(); });
}

describe("useExpectedChord", () => {
  it("matches a C major for expected 'C' and fires onMatch once", async () => {
    const fake = makeFakeListener();
    const onMatch = vi.fn();
    const { result } = renderHook(() =>
      useExpectedChord({ expected: "C", active: true, onMatch, createListener: fake.factory }),
    );
    await flush();
    expect(result.current.status).toBe("listening");
    expect(result.current.matched).toBe(false);

    act(() => fake.playC(10));

    expect(result.current.matched).toBe(true);
    expect(result.current.result?.status).toBe("matched");
    expect(onMatch).toHaveBeenCalledTimes(1);
    expect(onMatch.mock.calls[0][0].status).toBe("matched");
  });

  it("does not match the same frames when 'Am' is expected", async () => {
    const fake = makeFakeListener();
    const onMatch = vi.fn();
    const { result } = renderHook(() =>
      useExpectedChord({ expected: "Am", active: true, onMatch, createListener: fake.factory }),
    );
    await flush();
    act(() => fake.playC(10));

    expect(result.current.matched).toBe(false);
    expect(["mismatch", "partial"]).toContain(result.current.result?.status);
    expect(onMatch).not.toHaveBeenCalled();
  });

  it("ignores detection while the app's own audio plays", async () => {
    const fake = makeFakeListener();
    const onMatch = vi.fn();
    const { result } = renderHook(() =>
      useExpectedChord({ expected: "C", active: true, isPlaying: true, onMatch, createListener: fake.factory }),
    );
    await flush();
    act(() => fake.playC(10));

    expect(result.current.matched).toBe(false);
    expect(result.current.result?.suppressed).toBe(true);
    expect(onMatch).not.toHaveBeenCalled();
  });

  it("changing the expected chord starts a new attempt without restarting the mic", async () => {
    const fake = makeFakeListener();
    const onMatch = vi.fn();
    const { result, rerender } = renderHook(
      ({ expected }: { expected: UseExpectedChordOptions["expected"] }) =>
        useExpectedChord({ expected, active: true, onMatch, createListener: fake.factory }),
      { initialProps: { expected: "C" as UseExpectedChordOptions["expected"] } },
    );
    await flush();
    act(() => fake.playC(10));
    expect(result.current.matched).toBe(true);

    rerender({ expected: "G" });
    expect(result.current.matched).toBe(false);
    expect(result.current.result).toBeNull();
    expect(fake.stop).not.toHaveBeenCalled();

    act(() => fake.playC(10));
    expect(result.current.matched).toBe(false);

    // Same value, new object identity: no reset.
    rerender({ expected: { symbol: "C" } });
    act(() => fake.playC(10));
    expect(result.current.matched).toBe(true);
    rerender({ expected: { symbol: "C" } });
    expect(result.current.matched).toBe(true);
    expect(onMatch).toHaveBeenCalledTimes(2);
  });

  it("reset() starts a new attempt and re-arms onMatch", async () => {
    const fake = makeFakeListener();
    const onMatch = vi.fn();
    const { result } = renderHook(() =>
      useExpectedChord({ expected: "C", active: true, onMatch, createListener: fake.factory }),
    );
    await flush();
    act(() => fake.playC(10));
    expect(result.current.matched).toBe(true);

    act(() => result.current.reset());
    expect(result.current.matched).toBe(false);
    expect(result.current.result).toBeNull();

    act(() => fake.playC(10));
    expect(result.current.matched).toBe(true);
    expect(onMatch).toHaveBeenCalledTimes(2);
  });

  it("sets status 'denied' when the mic permission is refused", async () => {
    const err = Object.assign(new Error("Microphone access was blocked"), { code: "permission-denied" });
    const fake = makeFakeListener({ startError: err });
    const { result } = renderHook(() =>
      useExpectedChord({ expected: "C", active: true, createListener: fake.factory }),
    );
    await flush();
    expect(result.current.status).toBe("denied");
    expect(result.current.errorMsg).toBe("Microphone access was blocked");
  });

  it("stops the listener when deactivated and on unmount", async () => {
    const fake = makeFakeListener();
    const { result, rerender, unmount } = renderHook(
      ({ active }: { active: boolean }) => useExpectedChord({ expected: "C", active, createListener: fake.factory }),
      { initialProps: { active: true } },
    );
    await flush();
    expect(fake.running).toBe(true);

    rerender({ active: false });
    expect(fake.stop).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("idle");

    rerender({ active: true });
    await flush();
    expect(fake.running).toBe(true);

    unmount();
    expect(fake.stop).toHaveBeenCalledTimes(2);
    expect(fake.running).toBe(false);
  });

  it("does not start the mic while inactive", () => {
    const fake = makeFakeListener();
    const factory = vi.fn(fake.factory);
    const { result } = renderHook(() => useExpectedChord({ expected: "C", active: false, createListener: factory }));
    expect(factory).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
  });
});
