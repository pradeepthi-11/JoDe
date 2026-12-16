export const JODE_ID_MIN_LENGTH = 4;
export const JODE_ID_MAX_LENGTH = 20;
export const CHANGE_WINDOW_DAYS = 7;
export const CHANGE_WINDOW_MS = CHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
export const MAX_CHANGES_PER_WINDOW = 2;

const LOWERCASE_ID_REGEX = /^[a-z0-9_]{4,20}$/;
const ALPHANUM_UNDERSCORE_REGEX = /^[a-zA-Z0-9_]+$/;
const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function normalizeJoDeId(rawId) {
  return String(rawId || '').trim().toLowerCase();
}

export function validateJoDeIdFormat(rawId) {
  const trimmed = String(rawId || '').trim();
  const normalized = trimmed.toLowerCase();

  if (!trimmed) {
    return {
      valid: false,
      normalized,
      error: 'Please enter a JoDe ID.',
    };
  }

  if (trimmed.length < JODE_ID_MIN_LENGTH) {
    return {
      valid: false,
      normalized,
      error: `JoDe ID must be at least ${JODE_ID_MIN_LENGTH} characters.`,
    };
  }

  if (trimmed.length > JODE_ID_MAX_LENGTH) {
    return {
      valid: false,
      normalized,
      error: `JoDe ID must be ${JODE_ID_MAX_LENGTH} characters or fewer.`,
    };
  }

  if (!ALPHANUM_UNDERSCORE_REGEX.test(trimmed)) {
    return {
      valid: false,
      normalized,
      error: 'Use only lowercase letters, numbers, and underscores (_).',
    };
  }

  if (!LOWERCASE_ID_REGEX.test(trimmed)) {
    return {
      valid: false,
      normalized,
      hasUppercase: true,
      error: `Use lowercase letters only (for example "${normalized}").`,
    };
  }

  return {
    valid: true,
    normalized,
    error: null,
  };
}

/**
 * Validates and normalizes an Add Friends search query (supports leading "@",
 * username handles, and case-insensitive JoDe IDs).
 */
export function parseJoDeIdSearchQuery(rawQuery) {
  const trimmed = String(rawQuery || '').trim();
  const withoutAt = trimmed.startsWith('@') ? trimmed.slice(1).trim() : trimmed;
  const normalized = normalizeJoDeId(withoutAt);

  if (!withoutAt) {
    return {
      valid: false,
      normalized: '',
      error: 'Enter a unique username or JoDe ID to search.',
    };
  }

  if (withoutAt.length < JODE_ID_MIN_LENGTH) {
    return {
      valid: false,
      normalized,
      error: `Username or JoDe ID must be at least ${JODE_ID_MIN_LENGTH} characters.`,
    };
  }

  if (withoutAt.length > JODE_ID_MAX_LENGTH) {
    return {
      valid: false,
      normalized,
      error: `Username or JoDe ID must be ${JODE_ID_MAX_LENGTH} characters or fewer.`,
    };
  }

  if (!ALPHANUM_UNDERSCORE_REGEX.test(withoutAt)) {
    return {
      valid: false,
      normalized,
      error: 'Use only letters, numbers, and underscores (_).',
    };
  }

  return {
    valid: true,
    normalized,
    error: null,
  };
}

/**
 * Merges a fetched public profile into search results without duplicates
 * (deduplicated by uid and joDeId).
 */
export function mergeUniqueDirectoryResults(existingResults, newProfile) {
  const base = Array.isArray(existingResults) ? existingResults : [];
  if (!newProfile || !newProfile.uid || !newProfile.joDeId) {
    return base;
  }
  const filtered = base.filter(
    (item) => item.uid !== newProfile.uid && item.joDeId !== newProfile.joDeId
  );
  return [newProfile, ...filtered];
}

export function toMillis(timestampValue) {
  if (!timestampValue) return null;
  if (typeof timestampValue === 'number') return timestampValue;
  if (timestampValue instanceof Date) return timestampValue.getTime();
  if (typeof timestampValue.toMillis === 'function') {
    return timestampValue.toMillis();
  }
  if (typeof timestampValue.seconds === 'number') {
    return timestampValue.seconds * 1000;
  }
  return null;
}

/**
 * Evaluates the rolling 7-day JoDe ID change limit matching firestore.rules:
 * max 2 successful ID changes within any rolling 7-day window.
 * Initial ID creation does not count as a change.
 */
export function getJoDeIdChangeLimitStatus(userProfile, nowMs) {
  const c1Ms = toMillis(userProfile?.joDeIdChange1At);
  const c2Ms = toMillis(userProfile?.joDeIdChange2At);
  const updatedAtMs = toMillis(userProfile?.updatedAt);

  // When using the live clock, clamp upward to the newest server timestamp already
  // observed on the profile so a lagging device clock cannot skew the window backward.
  const referenceNowMs =
    typeof nowMs === 'number'
      ? nowMs
      : Math.max(Date.now(), c1Ms || 0, c2Ms || 0, updatedAtMs || 0);

  if (!userProfile || !userProfile.joDeId) {
    return {
      isInitialSetup: true,
      canChange: true,
      remainingChanges: MAX_CHANGES_PER_WINDOW,
      usedChangesInWindow: 0,
      windowDays: CHANGE_WINDOW_DAYS,
      nextAvailableAt: null,
    };
  }

  const windowCutoffMs = referenceNowMs - CHANGE_WINDOW_MS;
  const recentChanges = [c1Ms, c2Ms].filter(
    (ms) => typeof ms === 'number' && ms > windowCutoffMs
  );
  const used = recentChanges.length;
  const remaining = Math.max(0, MAX_CHANGES_PER_WINDOW - used);
  const oldestRecentMs =
    recentChanges.length > 0 ? Math.min(...recentChanges) : null;
  const nextAvailableAt =
    remaining === 0 && typeof oldestRecentMs === 'number'
      ? new Date(oldestRecentMs + CHANGE_WINDOW_MS)
      : null;

  return {
    isInitialSetup: false,
    canChange: remaining > 0,
    remainingChanges: remaining,
    usedChangesInWindow: used,
    windowDays: CHANGE_WINDOW_DAYS,
    nextAvailableAt,
  };
}

/**
 * Formats when the next JoDe ID change slot unlocks.
 */
export function formatAvailableDate(dateOrMs) {
  const ms =
    dateOrMs instanceof Date
      ? dateOrMs.getTime()
      : typeof dateOrMs === 'number'
        ? dateOrMs
        : NaN;
  if (!Number.isFinite(ms)) {
    return `in ${CHANGE_WINDOW_DAYS} days`;
  }

  const d = new Date(ms);
  const day = DAYS_SHORT[d.getDay()];
  const month = MONTHS_SHORT[d.getMonth()];
  const dateNum = d.getDate();
  const hours24 = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 || 12;

  return `${day}, ${month} ${dateNum} at ${hours12}:${minutes} ${period}`;
}
