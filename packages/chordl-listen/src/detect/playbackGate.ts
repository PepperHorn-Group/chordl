/**
 * Self-playback gate (REVIEW I7).
 *
 * Echo cancellation is off (it would eat the instrument), so when the app
 * itself sounds a chord the mic hears a perfect rendition. Detection must be
 * ignored while app audio plays and for a short tail after it stops (room
 * decay, the sampler's release). Drive it with `setActive(isPlaying)` or a
 * `suppressWhile` predicate polled every frame.
 */
export interface PlaybackGateOptions {
  /** Polled every frame; true while the app's own audio is playing. */
  suppressWhile?: () => boolean;
  /** Keep suppressing this long after playback stops (default 350 ms). */
  tailMs?: number;
  /** Clock in ms (default performance.now / Date.now). */
  now?: () => number;
}

export class PlaybackGate {
  private active = false;
  private endedAt = -Infinity;
  private wasPlaying = false;
  private readonly tailMs: number;
  private readonly now: () => number;
  private readonly suppressWhile?: () => boolean;

  constructor(options: PlaybackGateOptions = {}) {
    this.tailMs = options.tailMs ?? 350;
    this.suppressWhile = options.suppressWhile;
    this.now = options.now ?? (typeof performance !== "undefined" ? () => performance.now() : () => Date.now());
  }

  /** Mark app playback as started / stopped. */
  setActive(active: boolean): void {
    if (this.active && !active) this.endedAt = this.now();
    this.active = active;
  }

  /** True while app audio plays, or within `tailMs` of it stopping. */
  suppressed(): boolean {
    const t = this.now();
    const pred = this.suppressWhile?.() ?? false;
    if (this.wasPlaying && !pred) this.endedAt = Math.max(this.endedAt, t);
    this.wasPlaying = pred;
    return this.active || pred || t - this.endedAt <= this.tailMs;
  }
}
