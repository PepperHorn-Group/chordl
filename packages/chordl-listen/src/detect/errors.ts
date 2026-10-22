/**
 * Typed microphone / audio errors (REVIEW I6g).
 *
 * Browsers word getUserMedia failures differently, so consumers should branch
 * on `code` (or the preserved DOMException `name`), never on `message`.
 */
export type ListenErrorCode =
  | "permission-denied" // NotAllowedError / SecurityError: the user or policy said no
  | "no-device" // NotFoundError / OverconstrainedError: no microphone
  | "device-busy" // NotReadableError / AbortError: another app holds the mic
  | "unsupported" // no mediaDevices / AudioContext (insecure context, old browser)
  | "audio-suspended" // the AudioContext would not resume (iOS outside a user gesture)
  | "interrupted" // the AudioContext was interrupted mid-session and could not resume
  | "track-ended" // the mic track ended: permission revoked, device unplugged
  | "unknown";

export class ListenError extends Error {
  readonly code: ListenErrorCode;
  readonly cause?: unknown;

  constructor(code: ListenErrorCode, message: string, options: { name?: string; cause?: unknown } = {}) {
    super(message);
    this.code = code;
    this.cause = options.cause;
    // Keep the DOMException name (NotAllowedError, ...) so err.name checks work.
    this.name = options.name ?? "ListenError";
  }
}

const BY_NAME: Record<string, ListenErrorCode> = {
  NotAllowedError: "permission-denied",
  PermissionDeniedError: "permission-denied",
  SecurityError: "permission-denied",
  NotFoundError: "no-device",
  DevicesNotFoundError: "no-device",
  OverconstrainedError: "no-device",
  NotReadableError: "device-busy",
  TrackStartError: "device-busy",
  AbortError: "device-busy",
};

/** Wrap anything thrown by getUserMedia / AudioContext into a ListenError. */
export function classifyMicError(err: unknown): ListenError {
  if (err instanceof ListenError) return err;
  const e = err instanceof Error ? err : new Error(String(err));
  const code = BY_NAME[e.name] ?? (e instanceof TypeError ? "unsupported" : "unknown");
  return new ListenError(code, e.message || code, { name: e.name !== "Error" ? e.name : undefined, cause: err });
}
