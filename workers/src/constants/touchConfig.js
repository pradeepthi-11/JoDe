export const MAX_SESSION_RECIPIENTS = 8;
export const SESSION_SAFETY_TIMEOUT_MS = 120000;
export const VALID_RHYTHM_IDS = ['steady', 'pulse', 'double-beat', 'rapid'];
export const VALID_INTENSITY_IDS = ['light', 'medium', 'heavy', 'soft', 'rigid'];
export const VALID_DEVICE_PLATFORMS = ['android', 'ios', 'web'];
export const MAX_CUSTOM_MESSAGE_LENGTH = 140;

const SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;

export function isValidSessionId(sessionId) {
  return typeof sessionId === 'string' && SESSION_ID_REGEX.test(sessionId);
}

/**
 * Computes canonical sorted pairId matching src/utils/friendRules.js and firestore.rules.
 */
export function buildPairId(uidA, uidB) {
  const a = String(uidA || '').trim();
  const b = String(uidB || '').trim();
  if (!a || !b || a === b || a.includes('_') || b.includes('_')) {
    throw new Error('Cannot build pair ID for invalid or identical UIDs.');
  }
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

export function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Enforces the strict 120-second session lifetime from creation time so
 * repeated rhythm updates or receiver activations cannot extend a session indefinitely.
 */
export function isSessionExpired(
  session,
  nowMs = Date.now(),
  timeoutMs = SESSION_SAFETY_TIMEOUT_MS
) {
  if (!session) return true;
  const createdMs = toEpochMs(session.createdAt);
  const updatedMs = toEpochMs(session.updatedAt);
  const refMs = createdMs || updatedMs;
  if (!refMs) return false;
  return nowMs - refMs > timeoutMs;
}
