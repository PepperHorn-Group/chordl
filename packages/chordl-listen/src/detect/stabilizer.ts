/**
 * Debounce a noisy per-frame chord stream into stable "chord changed" events.
 *
 * A raw detector emits a best-guess candidate every audio frame; those flicker.
 * The stabilizer only emits a chord once the same candidate has held for
 * `confirmFrames` agreeing frames above `minConfidence`, and only when it
 * differs from the chord it is currently holding, so a held chord fires once,
 * not every frame.
 *
 * - **Release** (REVIEW C2): after `releaseFrames` silent / low-confidence
 *   frames in a row the held chord is dropped (`released: true` on that frame),
 *   so a chord struck again after a pause is reported again and `current()`
 *   doesn't go stale.
 * - **Hysteresis** (REVIEW I8): while a chord is held, a challenger only starts
 *   confirming when it is not a subset of the held chord (G after G7's 7th
 *   decays is still G7) and, when the caller passes the frame's ranked
 *   alternatives, beats the held chord's own score by more than `holdMargin`.
 * - **Dropout tolerance**: up to `dropoutFrames` uncertain frames inside a
 *   confirmation run do not restart it.
 */
import type { ChordCandidate } from "./templateMatch.js";

export interface StabilizerConfig {
  /** Agreeing frames required before emitting (default 3). */
  confirmFrames?: number;
  /** Minimum candidate confidence to count a frame (default 0.85). */
  minConfidence?: number;
  /** Silent / uncertain frames in a row that release the held chord (default 6, ~400 ms). */
  releaseFrames?: number;
  /** A challenger must beat the held chord's score in the same frame by more than this (default 0.03). */
  holdMargin?: number;
  /** Uncertain frames tolerated inside a confirmation run (default 1). */
  dropoutFrames?: number;
}

export interface StabilizerResult {
  /** The currently-held stable chord (persists across frames), or null. */
  stable: ChordCandidate | null;
  /** True on the frame a *new* stable chord is first confirmed. */
  changed: boolean;
  /** True on the frame the held chord is released after sustained silence. */
  released: boolean;
}

function keyOf(c: ChordCandidate): string {
  return `${c.rootName}:${c.quality}`;
}

function isSubset(a: number[] | undefined, b: number[] | undefined): boolean {
  if (!a || !b || a.length >= b.length) return false;
  return a.every((p) => b.includes(p));
}

export class ChordStabilizer {
  private readonly confirmFrames: number;
  private readonly minConfidence: number;
  private readonly releaseFrames: number;
  private readonly holdMargin: number;
  private readonly dropoutFrames: number;

  private pendingKey: string | null = null;
  private pendingCount = 0;
  private pendingGap = 0;
  private quietRun = 0;
  private emitted: ChordCandidate | null = null;
  private restruck = false;

  constructor(config: StabilizerConfig = {}) {
    this.confirmFrames = config.confirmFrames ?? 3;
    this.minConfidence = config.minConfidence ?? 0.85;
    this.releaseFrames = config.releaseFrames ?? 6;
    this.holdMargin = config.holdMargin ?? 0.03;
    this.dropoutFrames = config.dropoutFrames ?? 1;
  }

  /**
   * Feed one frame's best candidate (or null for silence / low confidence).
   * `alternatives` is the frame's ranked candidate list (optional); it lets
   * the held chord defend itself with its own score in this frame.
   */
  update(candidate: ChordCandidate | null, alternatives?: ChordCandidate[]): StabilizerResult {
    if (!candidate || candidate.confidence < this.minConfidence) {
      this.quietRun++;
      if (this.pendingKey !== null && ++this.pendingGap > this.dropoutFrames) {
        this.pendingKey = null;
        this.pendingCount = 0;
        this.pendingGap = 0;
      }
      if (this.emitted && this.quietRun >= this.releaseFrames) {
        this.emitted = null;
        this.restruck = false;
        this.pendingKey = null;
        this.pendingCount = 0;
        return { stable: null, changed: false, released: true };
      }
      return { stable: this.emitted, changed: false, released: false };
    }
    this.quietRun = 0;

    const key = keyOf(candidate);
    if (this.emitted && !this.restruck && this.holds(candidate, key, alternatives)) {
      this.pendingKey = null;
      this.pendingCount = 0;
      this.pendingGap = 0;
      return { stable: this.emitted, changed: false, released: false };
    }

    if (key === this.pendingKey) {
      this.pendingCount++;
    } else {
      this.pendingKey = key;
      this.pendingCount = 1;
    }
    this.pendingGap = 0;

    if (this.pendingCount >= this.confirmFrames) {
      this.emitted = candidate;
      this.restruck = false;
      this.pendingKey = null;
      this.pendingCount = 0;
      return { stable: candidate, changed: true, released: false };
    }
    return { stable: this.emitted, changed: false, released: false };
  }

  /** Whether this frame still supports the held chord. */
  private holds(candidate: ChordCandidate, key: string, alternatives?: ChordCandidate[]): boolean {
    const held = this.emitted!;
    const heldKey = keyOf(held);
    if (key === heldKey) return true;
    if (isSubset(candidate.pitchClasses, held.pitchClasses)) return true;
    const heldNow = alternatives?.find((a) => keyOf(a) === heldKey);
    return !!heldNow && candidate.confidence - heldNow.confidence <= this.holdMargin;
  }

  /**
   * A new onset was heard (the player struck again). The held chord stays on
   * screen, but it no longer defends itself: if the same chord confirms again
   * it is re-emitted (REVIEW C2: "play it again" on a legato re-strike).
   */
  restrike(): void {
    if (this.emitted) this.restruck = true;
    this.pendingKey = null;
    this.pendingCount = 0;
    this.pendingGap = 0;
  }

  /** Current held chord without feeding a frame. */
  current(): ChordCandidate | null {
    return this.emitted;
  }

  /** Forget history (e.g. when restarting a listen session). */
  reset(): void {
    this.pendingKey = null;
    this.pendingCount = 0;
    this.pendingGap = 0;
    this.quietRun = 0;
    this.emitted = null;
    this.restruck = false;
  }
}
