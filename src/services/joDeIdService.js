import {
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { auth, db } from '../../firebase';
import {
  CHANGE_WINDOW_DAYS,
  formatAvailableDate,
  getJoDeIdChangeLimitStatus,
  MAX_CHANGES_PER_WINDOW,
  normalizeJoDeId,
  parseJoDeIdSearchQuery,
  validateJoDeIdFormat,
} from '../utils/joDeIdRules';

export function mapJoDeIdError(error) {
  const code = error?.code || '';
  if (error?.isJoDeIdError) {
    return error.message;
  }
  switch (code) {
    case 'permission-denied':
      return 'Permission denied by Firestore security rules. Make sure you are signed in and your request complies with Firestore rules.';
    case 'unavailable':
    case 'network-request-failed':
    case 'deadline-exceeded':
      return 'Unable to reach Firestore right now. Check your internet connection and try again.';
    case 'aborted':
      return 'That JoDe ID was just claimed in another request. Please try again.';
    case 'unauthenticated':
      return 'Please sign in before continuing.';
    default:
      return error?.message || 'Unable to complete the request right now.';
  }
}

function createJoDeIdError(message, reason) {
  const err = new Error(message);
  err.isJoDeIdError = true;
  err.reason = reason;
  return err;
}

/**
 * Fetches a user's public directory entry from joDeIds/{normalizedId}
 * using exact-document lookup (never lists collection, never exposes email/private fields).
 */
export async function searchUserDirectoryById(rawQuery, currentUserUid = null) {
  const activeUid = currentUserUid || auth.currentUser?.uid || null;
  if (!activeUid) {
    throw createJoDeIdError(
      'Please sign in before searching the JoDe directory.',
      'unauthenticated'
    );
  }

  const parsed = parseJoDeIdSearchQuery(rawQuery);
  if (!parsed.valid) {
    throw createJoDeIdError(parsed.error, 'invalid-format');
  }

  const mappingRef = doc(db, 'joDeIds', parsed.normalized);
  const snap = await getDoc(mappingRef);

  if (!snap.exists()) {
    return {
      found: false,
      normalizedQuery: parsed.normalized,
      profile: null,
    };
  }

  const data = snap.data() || {};
  const uid = String(data.uid || '').trim();
  if (!uid) {
    return {
      found: false,
      normalizedQuery: parsed.normalized,
      profile: null,
    };
  }

  return {
    found: true,
    normalizedQuery: parsed.normalized,
    profile: {
      uid,
      joDeId: String(data.joDeId || parsed.normalized).trim(),
      displayName: String(data.displayName || '').trim() || 'JoDe Member',
      isSelf: uid === activeUid,
    },
  };
}

/**
 * Fetches the signed-in user's private profile document (users/{uid}).
 */
export async function fetchUserProfile(uid) {
  if (!uid) return null;
  const userRef = doc(db, 'users', uid);
  const snap = await getDoc(userRef);
  if (!snap.exists()) {
    return null;
  }
  return snap.data();
}

/**
 * Checks exact JoDe ID availability (case-insensitive via normalized ID)
 * for an authenticated user without exposing any email addresses.
 */
export async function checkJoDeIdAvailability(rawId, currentJoDeId = null) {
  const trimmed = String(rawId || '').trim();
  const normalized = normalizeJoDeId(trimmed);
  const format = validateJoDeIdFormat(trimmed);

  // Even if the user typed uppercase letters, check normalized ID so
  // case-insensitive duplicates are explicitly caught and reported.
  const canCheckLookup = /^[a-z0-9_]{4,20}$/.test(normalized);
  if (canCheckLookup) {
    if (currentJoDeId && normalized === currentJoDeId) {
      return {
        available: false,
        isSameAsCurrent: true,
        normalized,
        message: 'This is already your current JoDe ID.',
      };
    }

    const mappingRef = doc(db, 'joDeIds', normalized);
    const snap = await getDoc(mappingRef);
    if (snap.exists()) {
      return {
        available: false,
        isCaseInsensitiveMatch: trimmed !== normalized,
        normalized,
        message:
          trimmed !== normalized
            ? `Unavailable — JoDe IDs are case-insensitive and "${normalized}" is already taken.`
            : `"${normalized}" is already taken.`,
      };
    }
  }

  if (!format.valid) {
    return {
      available: false,
      normalized,
      invalidFormat: true,
      message: format.error,
    };
  }

  return {
    available: true,
    normalized,
    message: `"${normalized}" is available.`,
  };
}

/**
 * Atomically reserves the user's initial JoDe ID using a Firestore transaction.
 * Does NOT count toward the 2-changes-per-calendar-week limit.
 */
export async function reserveInitialJoDeId(
  user,
  rawId,
  explicitDisplayName = ''
) {
  if (!user?.uid) {
    throw createJoDeIdError(
      'You must be signed in to reserve a JoDe ID.',
      'unauthenticated'
    );
  }

  const trimmed = String(rawId || '').trim();
  const normalized = normalizeJoDeId(trimmed);
  const format = validateJoDeIdFormat(trimmed);

  if (!format.valid && !/^[a-zA-Z0-9_]{4,20}$/.test(trimmed)) {
    throw createJoDeIdError(format.error, 'invalid-format');
  }

  const displayName =
    String(explicitDisplayName || '').trim() ||
    String(user.displayName || '').trim() ||
    'JoDe Member';

  const updatedProfile = await runTransaction(db, async (transaction) => {
    const userRef = doc(db, 'users', user.uid);
    const idRef = doc(db, 'joDeIds', normalized);

    const userSnap = await transaction.get(userRef);
    const idSnap = await transaction.get(idRef);

    if (userSnap.exists() && userSnap.data()?.joDeId) {
      throw createJoDeIdError(
        'Your account already has a JoDe ID.',
        'already-has-id'
      );
    }

    if (idSnap.exists()) {
      throw createJoDeIdError(
        trimmed !== normalized
          ? `JoDe IDs are case-insensitive and "${normalized}" is already taken.`
          : `"${normalized}" is already taken. Please choose another.`,
        'id-taken'
      );
    }

    if (!format.valid) {
      throw createJoDeIdError(format.error, 'invalid-format');
    }

    const profilePayload = {
      uid: user.uid,
      displayName,
      joDeId: normalized,
      joDeIdCreatedAt: serverTimestamp(),
      joDeIdChange1At: null,
      joDeIdChange2At: null,
      updatedAt: serverTimestamp(),
    };

    if (userSnap.exists()) {
      transaction.update(userRef, profilePayload);
    } else {
      transaction.set(userRef, profilePayload);
    }

    transaction.set(idRef, {
      uid: user.uid,
      joDeId: normalized,
      displayName,
      updatedAt: serverTimestamp(),
    });

    return {
      uid: user.uid,
      displayName,
      joDeId: normalized,
      joDeIdCreatedAt: new Date(),
      joDeIdChange1At: null,
      joDeIdChange2At: null,
    };
  });

  try {
    const fresh = await fetchUserProfile(user.uid);
    if (fresh) return fresh;
  } catch {
    // Fall back to optimistic object if post-commit read fails transiently
  }
  return updatedProfile;
}

/**
 * Atomically reserves a new JoDe ID, deletes the previous mapping, and
 * records the server timestamp in the 2-per-calendar-week (IST) history.
 * Failed updates never release the old ID and never consume a change slot.
 */
export async function updateJoDeId(user, rawNewId) {
  if (!user?.uid) {
    throw createJoDeIdError(
      'You must be signed in to update your JoDe ID.',
      'unauthenticated'
    );
  }

  const trimmed = String(rawNewId || '').trim();
  const normalized = normalizeJoDeId(trimmed);
  const format = validateJoDeIdFormat(trimmed);

  if (!format.valid && !/^[a-zA-Z0-9_]{4,20}$/.test(trimmed)) {
    throw createJoDeIdError(format.error, 'invalid-format');
  }

  const displayNameFallback =
    String(user.displayName || '').trim() || 'JoDe Member';

  const resultProfile = await runTransaction(db, async (transaction) => {
    const userRef = doc(db, 'users', user.uid);
    const newIdRef = doc(db, 'joDeIds', normalized);

    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists() || !userSnap.data()?.joDeId) {
      throw createJoDeIdError(
        'Set up your initial JoDe ID before editing it.',
        'no-initial-id'
      );
    }

    const userData = userSnap.data();
    const oldId = userData.joDeId;

    if (oldId === normalized) {
      throw createJoDeIdError(
        'This is already your current JoDe ID.',
        'same-id'
      );
    }

    const oldIdRef = doc(db, 'joDeIds', oldId);
    const newIdSnap = await transaction.get(newIdRef);
    const oldIdSnap = await transaction.get(oldIdRef);

    if (newIdSnap.exists()) {
      throw createJoDeIdError(
        trimmed !== normalized
          ? `JoDe IDs are case-insensitive and "${normalized}" is already taken.`
          : `"${normalized}" is already taken. Please choose another.`,
        'id-taken'
      );
    }

    if (!format.valid) {
      throw createJoDeIdError(format.error, 'invalid-format');
    }

    const limitStatus = getJoDeIdChangeLimitStatus(userData);
    if (!limitStatus.canChange) {
      const nextStr = formatAvailableDate(limitStatus.nextAvailableAt);
      throw createJoDeIdError(
        `You have used all ${MAX_CHANGES_PER_WINDOW} JoDe ID changes in the past ${CHANGE_WINDOW_DAYS} days. Next change available ${nextStr}.`,
        'rate-limit'
      );
    }

    const displayName = userData.displayName || displayNameFallback;
    const prevChange1 = userData.joDeIdChange1At ?? null;

    if (oldIdSnap.exists() && oldIdSnap.data()?.uid === user.uid) {
      transaction.delete(oldIdRef);
    }

    transaction.set(newIdRef, {
      uid: user.uid,
      joDeId: normalized,
      displayName,
      updatedAt: serverTimestamp(),
    });

    transaction.update(userRef, {
      displayName,
      joDeId: normalized,
      joDeIdChange1At: serverTimestamp(),
      joDeIdChange2At: prevChange1,
      updatedAt: serverTimestamp(),
    });

    return {
      ...userData,
      displayName,
      joDeId: normalized,
      joDeIdChange1At: new Date(),
      joDeIdChange2At: prevChange1,
    };
  });

  try {
    const fresh = await fetchUserProfile(user.uid);
    if (fresh) return fresh;
  } catch {
    // Fall back to optimistic local object if post-commit read fails transiently
  }
  return resultProfile;
}

/**
 * Atomically updates displayName in both users/{uid} and joDeIds/{joDeId}
 * without modifying joDeId or the weekly ID change timestamps.
 */
export async function updateUserDisplayName(user, rawDisplayName) {
  if (!user?.uid) {
    throw createJoDeIdError(
      'You must be signed in to update your display name.',
      'unauthenticated'
    );
  }

  const displayName = String(rawDisplayName || '').trim();
  if (!displayName) {
    throw createJoDeIdError(
      'Display name cannot be empty.',
      'invalid-display-name'
    );
  }

  const updated = await runTransaction(db, async (transaction) => {
    const userRef = doc(db, 'users', user.uid);
    const userSnap = await transaction.get(userRef);

    if (!userSnap.exists()) {
      throw createJoDeIdError(
        'Set up your JoDe ID before updating your display name.',
        'no-profile'
      );
    }

    const userData = userSnap.data();
    const joDeId = userData.joDeId;

    if (joDeId) {
      const mappingRef = doc(db, 'joDeIds', joDeId);
      const mappingSnap = await transaction.get(mappingRef);
      if (mappingSnap.exists() && mappingSnap.data()?.uid === user.uid) {
        transaction.update(mappingRef, {
          displayName,
          updatedAt: serverTimestamp(),
        });
      }
    }

    transaction.update(userRef, {
      displayName,
      updatedAt: serverTimestamp(),
    });

    return {
      ...userData,
      displayName,
    };
  });

  try {
    const fresh = await fetchUserProfile(user.uid);
    if (fresh) return fresh;
  } catch {
    // Fall back to optimistic local object if post-commit read fails transiently
  }
  return updated;
}
