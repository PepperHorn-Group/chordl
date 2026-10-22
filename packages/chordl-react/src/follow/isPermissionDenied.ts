/**
 * Whether a listener error means the user (or browser policy) refused the mic.
 * Prefers chordl-listen's ListenError `code` and the DOMException `name`
 * (REVIEW I6g); the message regex only covers injected fakes and old errors.
 */
export function isPermissionDenied(err: Error): boolean {
  const code = (err as { code?: unknown }).code;
  if (code === "permission-denied") return true;
  if (typeof code === "string") return false;
  if (err.name === "NotAllowedError" || err.name === "SecurityError") return true;
  return /denied|not allowed|permission/i.test(err.message);
}
