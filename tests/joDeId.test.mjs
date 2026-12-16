import test from 'node:test';
import assert from 'node:assert/strict';
import {
  JODE_ID_MIN_LENGTH,
  JODE_ID_MAX_LENGTH,
  CHANGE_WINDOW_DAYS,
  CHANGE_WINDOW_MS,
  MAX_CHANGES_PER_WINDOW,
  normalizeJoDeId,
  validateJoDeIdFormat,
  getJoDeIdChangeLimitStatus,
  formatAvailableDate,
  parseJoDeIdSearchQuery,
  mergeUniqueDirectoryResults,
} from '../src/utils/joDeIdRules.js';

function isoMs(isoString) {
  return new Date(isoString).getTime();
}

/**
 * Mirrors firestore.rules canChangeJoDeIdRolling7Days(change2At, request.time):
 * change2At == null || change2At <= serverNow - 7 days.
 */
function rulesCanChangeJoDeIdRolling7Days(change2AtMs, serverNowMs) {
  return (
    change2AtMs == null ||
    (typeof change2AtMs === 'number' &&
      change2AtMs <= serverNowMs - CHANGE_WINDOW_MS)
  );
}

/**
 * In-memory simulation of JoDe's Firestore security rules + runTransaction logic
 * to verify rolling 7-day enforcement (max 2 successful changes per rolling 7 days).
 * Note: Simulates firestore.rules locally; live enforcement requires deploying firestore.rules.
 */
function createFirestoreSimulator(initialServerIso = '2026-12-14T00:00:00.000+05:30') {
  const users = new Map();
  const joDeIds = new Map();
  let serverNowMs = isoMs(initialServerIso);

  function setServerTime(isoWithOffset) {
    serverNowMs = isoMs(isoWithOffset);
    return serverNowMs;
  }

  function tick(ms) {
    serverNowMs += ms;
    return serverNowMs;
  }

  function reserveInitial({ authUid, rawId, explicitDisplayName, authDisplayName, email }) {
    if (!authUid) throw new Error('Authentication required');
    const check = validateJoDeIdFormat(rawId);
    if (!check.valid) throw new Error(check.error);

    const normalized = check.normalized;
    const now = serverNowMs;
    const existingUser = users.get(authUid);
    if (existingUser?.joDeId) {
      throw new Error('JoDe ID is already set.');
    }
    if (joDeIds.has(normalized)) {
      throw new Error('This JoDe ID is already taken.');
    }

    const displayName = (explicitDisplayName || authDisplayName || 'JoDe Member').trim();
    if (!displayName) throw new Error('displayName required');

    users.set(authUid, {
      uid: authUid,
      displayName,
      email: email || '',
      joDeId: normalized,
      joDeIdCreatedAt: now,
      joDeIdChange1At: null,
      joDeIdChange2At: null,
      createdAt: existingUser?.createdAt ?? now,
      updatedAt: now,
    });
    joDeIds.set(normalized, {
      uid: authUid,
      joDeId: normalized,
      displayName,
      createdAt: now,
      updatedAt: now,
    });

    return { joDeId: normalized, displayName };
  }

  /**
   * Simulates a client call where `clientClockMs` may differ from `serverNowMs`
   * (e.g. spoofed device clock). Server rules always evaluate against `serverNowMs`.
   */
  function changeJoDeId({ authUid, rawNewId, bypassClientPrecheck = false, clientClockMs }) {
    if (!authUid) throw new Error('Authentication required');
    const check = validateJoDeIdFormat(rawNewId);
    if (!check.valid) throw new Error(check.error);

    const nextId = check.normalized;
    const userDoc = users.get(authUid);
    if (!userDoc || !userDoc.joDeId) {
      throw new Error('Set your initial JoDe ID first.');
    }
    const oldId = userDoc.joDeId;
    if (nextId === oldId) {
      throw new Error('Please choose a different JoDe ID.');
    }

    // Optional client pre-check (can be fooled if client sets clock forward)
    if (!bypassClientPrecheck) {
      const clientCheck = getJoDeIdChangeLimitStatus(
        userDoc,
        typeof clientClockMs === 'number' ? clientClockMs : serverNowMs
      );
      if (!clientCheck.canChange) {
        throw new Error('Client precheck: rolling 7-day limit reached.');
      }
    }

    // Authoritative server-side transaction + Firestore security rules check (uses serverNowMs!)
    const now = serverNowMs;
    if (joDeIds.has(nextId)) {
      throw new Error('This JoDe ID is already taken.');
    }
    if (!rulesCanChangeJoDeIdRolling7Days(userDoc.joDeIdChange2At, now)) {
      throw new Error('Permission denied by Firestore rules: rolling 7-day change limit reached.');
    }

    const newMapping = {
      uid: authUid,
      joDeId: nextId,
      displayName: userDoc.displayName,
      updatedAt: now,
    };
    const updatedUser = {
      ...userDoc,
      joDeId: nextId,
      joDeIdChange1At: now,
      joDeIdChange2At: userDoc.joDeIdChange1At ?? null,
      updatedAt: now,
    };

    joDeIds.set(nextId, newMapping);
    users.set(authUid, updatedUser);
    joDeIds.delete(oldId);

    return { oldId, nextId, user: updatedUser };
  }

  function updateDisplayName({ authUid, rawDisplayName }) {
    if (!authUid) throw new Error('Authentication required');
    const trimmed = String(rawDisplayName || '').trim();
    if (!trimmed) throw new Error('Please enter a display name.');

    const now = serverNowMs;
    const userDoc = users.get(authUid);
    if (!userDoc) throw new Error('User profile not found.');

    const updatedUser = {
      ...userDoc,
      displayName: trimmed,
      updatedAt: now,
    };
    users.set(authUid, updatedUser);

    if (userDoc.joDeId && joDeIds.has(userDoc.joDeId)) {
      const mapping = joDeIds.get(userDoc.joDeId);
      joDeIds.set(userDoc.joDeId, {
        ...mapping,
        displayName: trimmed,
        updatedAt: now,
      });
    }

    return updatedUser;
  }

  function searchDirectory({ authUid, rawQuery, simulateNetworkError = false }) {
    if (!authUid) {
      throw new Error('Please sign in before searching the JoDe directory.');
    }
    const parsed = parseJoDeIdSearchQuery(rawQuery);
    if (!parsed.valid) {
      throw new Error(parsed.error);
    }
    if (simulateNetworkError) {
      throw new Error('Unable to reach Firestore right now. Check your internet connection and try again.');
    }
    const entry = joDeIds.get(parsed.normalized);
    if (!entry) {
      return { found: false, normalizedQuery: parsed.normalized, profile: null };
    }
    // Mirrors public fields allowed by firestore.rules on joDeIds/{normalizedId} (never exposes email)
    return {
      found: true,
      normalizedQuery: parsed.normalized,
      profile: {
        uid: entry.uid,
        joDeId: entry.joDeId,
        displayName: entry.displayName,
        isSelf: entry.uid === authUid,
      },
    };
  }

  return {
    users,
    joDeIds,
    now: () => serverNowMs,
    setServerTime,
    tick,
    reserveInitial,
    changeJoDeId,
    updateDisplayName,
    searchDirectory,
  };
}

function createSignupFlowCoordinator() {
  const state = {
    signupInFlight: false,
    pendingSetupId: '',
    pendingFullName: '',
    screen: 'Signup',
  };

  const pendingRef = { current: { fullName: '', desiredJoDeId: '' } };
  const inFlightRef = { current: false };

  function onBeforeSignup({ fullName, desiredJoDeId }) {
    inFlightRef.current = true;
    pendingRef.current = { fullName, desiredJoDeId };
    state.signupInFlight = true;
    state.pendingFullName = fullName;
    state.pendingSetupId = desiredJoDeId;
  }

  function onAuthStateChangedEarlyCallback(uid) {
    if (inFlightRef.current) {
      return { deferred: true, uid };
    }
    state.screen = 'JoDeIdSetup';
    return { deferred: false, uid };
  }

  function onAccountCreated(user, desiredJoDeId, fullName) {
    inFlightRef.current = false;
    state.signupInFlight = false;
    state.pendingSetupId = desiredJoDeId || pendingRef.current.desiredJoDeId;
    state.pendingFullName = fullName || pendingRef.current.fullName;
    state.screen = 'JoDeIdSetup';
    return {
      uid: user.uid,
      setupId: state.pendingSetupId,
      fallbackDisplayName: state.pendingFullName,
    };
  }

  return {
    state,
    onBeforeSignup,
    onAuthStateChangedEarlyCallback,
    onAccountCreated,
  };
}

test('format validation enforces length, allowed characters, and normalization', () => {
  assert.equal(normalizeJoDeId('  Alice_99 '), 'alice_99');

  assert.equal(validateJoDeIdFormat('').valid, false);
  assert.equal(validateJoDeIdFormat('abc').valid, false);
  assert.equal(validateJoDeIdFormat('a'.repeat(JODE_ID_MIN_LENGTH)).valid, true);
  assert.equal(validateJoDeIdFormat('a'.repeat(JODE_ID_MAX_LENGTH)).valid, true);
  assert.equal(validateJoDeIdFormat('a'.repeat(JODE_ID_MAX_LENGTH + 1)).valid, false);

  assert.equal(validateJoDeIdFormat('alice-99').valid, false);
  assert.equal(validateJoDeIdFormat('alice.99').valid, false);
  assert.equal(validateJoDeIdFormat('alice 99').valid, false);

  const upper = validateJoDeIdFormat('Alice_99');
  assert.equal(upper.valid, false);
  assert.equal(upper.normalized, 'alice_99');
  assert.equal(upper.hasUppercase, true);
  assert.match(upper.error, /lowercase/i);
});

test('Rolling 7-day boundary check matches firestore.rules <= duration.value(7, "d")', () => {
  const c1 = isoMs('2026-12-15T10:00:00.000Z');
  const c2 = isoMs('2026-12-14T10:00:00.000Z');
  const justBeforeUnlock = c2 + CHANGE_WINDOW_MS - 1;
  const exactUnlock = c2 + CHANGE_WINDOW_MS;

  const profile = {
    joDeId: 'wave_user',
    joDeIdChange1At: c1,
    joDeIdChange2At: c2,
  };

  assert.equal(rulesCanChangeJoDeIdRolling7Days(c2, justBeforeUnlock), false);
  const blockedStatus = getJoDeIdChangeLimitStatus(profile, justBeforeUnlock);
  assert.equal(blockedStatus.canChange, false);
  assert.equal(blockedStatus.remainingChanges, 0);
  assert.equal(blockedStatus.usedChangesInWindow, 2);
  assert.equal(blockedStatus.windowDays, CHANGE_WINDOW_DAYS);
  assert.equal(blockedStatus.nextAvailableAt?.getTime(), exactUnlock);
  assert.ok(formatAvailableDate(blockedStatus.nextAvailableAt).length > 0);

  // At exact +7 days, c2 ages out (remainingChanges becomes 1 while c1 stays active)
  assert.equal(rulesCanChangeJoDeIdRolling7Days(c2, exactUnlock), true);
  const unlockedStatus = getJoDeIdChangeLimitStatus(profile, exactUnlock);
  assert.equal(unlockedStatus.canChange, true);
  assert.equal(unlockedStatus.remainingChanges, 1);
  assert.equal(unlockedStatus.usedChangesInWindow, 1);
  assert.equal(unlockedStatus.nextAvailableAt, null);
});

test('New signup preserves full name & desired JoDe ID across auth race', () => {
  const flow = createSignupFlowCoordinator();
  const sim = createFirestoreSimulator('2026-12-15T10:00:00.000+05:30');

  flow.onBeforeSignup({ fullName: 'Aarav Mehta', desiredJoDeId: 'aarav_m' });

  const authEvent = flow.onAuthStateChangedEarlyCallback('uid-aarav');
  assert.equal(authEvent.deferred, true);
  assert.equal(flow.state.screen, 'Signup');

  const handoff = flow.onAccountCreated({ uid: 'uid-aarav', displayName: '' }, 'aarav_m', 'Aarav Mehta');
  assert.equal(handoff.setupId, 'aarav_m');
  assert.equal(handoff.fallbackDisplayName, 'Aarav Mehta');

  const reserved = sim.reserveInitial({
    authUid: 'uid-aarav',
    rawId: handoff.setupId,
    explicitDisplayName: handoff.fallbackDisplayName,
    authDisplayName: '',
    email: 'aarav@example.com',
  });

  assert.equal(reserved.displayName, 'Aarav Mehta');
  assert.equal(sim.users.get('uid-aarav').joDeId, 'aarav_m');
  assert.equal(sim.joDeIds.get('aarav_m').displayName, 'Aarav Mehta');

  // Initial setup does NOT consume a rolling 7-day change slot
  const status = getJoDeIdChangeLimitStatus(sim.users.get('uid-aarav'), sim.now());
  assert.equal(status.remainingChanges, MAX_CHANGES_PER_WINDOW);
  assert.equal(status.usedChangesInWindow, 0);
});

test('Existing authenticated user without a JoDe ID completes initial setup', () => {
  const sim = createFirestoreSimulator('2026-12-15T12:00:00.000+05:30');

  assert.equal(sim.users.has('uid-legacy'), false);
  const statusBefore = getJoDeIdChangeLimitStatus(null, sim.now());
  assert.equal(statusBefore.isInitialSetup, true);
  assert.equal(statusBefore.canChange, true);

  sim.reserveInitial({
    authUid: 'uid-legacy',
    rawId: 'legacy_user1',
    explicitDisplayName: 'Maya Lin',
    authDisplayName: 'Maya Lin',
    email: 'maya@example.com',
  });

  const profile = sim.users.get('uid-legacy');
  assert.equal(profile.joDeId, 'legacy_user1');
  assert.equal(profile.joDeIdChange1At, null);
  assert.equal(profile.joDeIdChange2At, null);

  const statusAfter = getJoDeIdChangeLimitStatus(profile, sim.now());
  assert.equal(statusAfter.isInitialSetup, false);
  assert.equal(statusAfter.remainingChanges, MAX_CHANGES_PER_WINDOW);
});

test('Duplicate and case-insensitive ID rejected; retry succeeds on same account', () => {
  const sim = createFirestoreSimulator('2026-12-15T12:00:00.000+05:30');

  sim.reserveInitial({
    authUid: 'uid-first',
    rawId: 'ocean_wave',
    explicitDisplayName: 'First User',
    email: 'first@example.com',
  });

  const upperCheck = validateJoDeIdFormat('OCEAN_WAVE');
  assert.equal(upperCheck.valid, false);
  assert.equal(upperCheck.normalized, 'ocean_wave');
  assert.equal(sim.joDeIds.has(normalizeJoDeId('OCEAN_WAVE')), true);

  assert.throws(
    () =>
      sim.reserveInitial({
        authUid: 'uid-second',
        rawId: normalizeJoDeId('OCEAN_WAVE'),
        explicitDisplayName: 'Second User',
        email: 'second@example.com',
      }),
    /already taken/i
  );

  assert.equal(sim.joDeIds.get('ocean_wave').uid, 'uid-first');
  assert.equal(sim.users.has('uid-second'), false);

  sim.reserveInitial({
    authUid: 'uid-second',
    rawId: 'ocean_breeze',
    explicitDisplayName: 'Second User',
    email: 'second@example.com',
  });

  assert.equal(sim.users.get('uid-second').joDeId, 'ocean_breeze');
  assert.equal(sim.joDeIds.get('ocean_breeze').uid, 'uid-second');
});

test('Successful ID change swaps mapping atomically; displayName sync preserves timestamps', () => {
  const sim = createFirestoreSimulator('2026-12-15T12:00:00.000+05:30');
  sim.reserveInitial({
    authUid: 'uid-swap',
    rawId: 'initial_id',
    explicitDisplayName: 'Old Name',
  });

  sim.tick(1000);
  const res = sim.changeJoDeId({ authUid: 'uid-swap', rawNewId: 'updated_id' });
  assert.equal(res.oldId, 'initial_id');
  assert.equal(res.nextId, 'updated_id');
  assert.equal(sim.joDeIds.has('initial_id'), false);
  assert.equal(sim.joDeIds.get('updated_id').uid, 'uid-swap');

  const beforeDisplay = { ...sim.users.get('uid-swap') };
  sim.tick(5000);
  const updatedUser = sim.updateDisplayName({
    authUid: 'uid-swap',
    rawDisplayName: 'Rohan Kapoor',
  });

  assert.equal(updatedUser.displayName, 'Rohan Kapoor');
  assert.equal(sim.joDeIds.get('updated_id').displayName, 'Rohan Kapoor');
  assert.equal(updatedUser.joDeIdCreatedAt, beforeDisplay.joDeIdCreatedAt);
  assert.equal(updatedUser.joDeIdChange1At, beforeDisplay.joDeIdChange1At);
  assert.equal(updatedUser.joDeIdChange2At, beforeDisplay.joDeIdChange2At);
});

test('Rolling 7-day limit: 2 changes allowed, 3rd rejected, spoofed device clock blocked, failed txn safe', () => {
  const sim = createFirestoreSimulator('2026-12-14T10:00:00.000+05:30'); // Day 0
  sim.reserveInitial({
    authUid: 'uid-other',
    rawId: 'taken_handle',
    explicitDisplayName: 'Other User',
  });
  sim.reserveInitial({
    authUid: 'uid-rolling',
    rawId: 'rolling_start',
    explicitDisplayName: 'Rolling User',
  });

  // Failed collision before changes does not consume any change slot
  assert.throws(
    () => sim.changeJoDeId({ authUid: 'uid-rolling', rawNewId: 'taken_handle' }),
    /already taken/i
  );
  assert.equal(
    getJoDeIdChangeLimitStatus(sim.users.get('uid-rolling'), sim.now()).remainingChanges,
    2
  );

  // Change #1 on Day 0
  const change1At = sim.now();
  sim.changeJoDeId({ authUid: 'uid-rolling', rawNewId: 'rolling_one_a' });
  assert.equal(
    getJoDeIdChangeLimitStatus(sim.users.get('uid-rolling'), sim.now()).remainingChanges,
    1
  );

  // Failed collision between Change #1 and #2 preserves remaining slot
  assert.throws(
    () => sim.changeJoDeId({ authUid: 'uid-rolling', rawNewId: 'taken_handle' }),
    /already taken/i
  );
  assert.equal(sim.users.get('uid-rolling').joDeId, 'rolling_one_a');
  assert.equal(
    getJoDeIdChangeLimitStatus(sim.users.get('uid-rolling'), sim.now()).remainingChanges,
    1
  );

  // Change #2 on Day 3
  sim.setServerTime('2026-12-17T14:00:00.000+05:30');
  sim.changeJoDeId({ authUid: 'uid-rolling', rawNewId: 'rolling_one_b' });
  const exhaustedStatus = getJoDeIdChangeLimitStatus(sim.users.get('uid-rolling'), sim.now());
  assert.equal(exhaustedStatus.canChange, false);
  assert.equal(exhaustedStatus.remainingChanges, 0);
  // Next slot opens exactly 7 days after Change #1 (the older change in window)
  assert.equal(exhaustedStatus.nextAvailableAt?.getTime(), change1At + CHANGE_WINDOW_MS);

  // 3rd change 6 days and 23 hours after Change #1 must be rejected (still inside rolling 7d!)
  sim.setServerTime('2026-12-21T09:59:59.999+05:30');
  assert.throws(
    () => sim.changeJoDeId({ authUid: 'uid-rolling', rawNewId: 'rolling_one_c' }),
    /rolling 7-day limit/i
  );

  // Even if client tampers with its device clock +8 days forward, Firestore rules reject using serverNowMs!
  assert.throws(
    () =>
      sim.changeJoDeId({
        authUid: 'uid-rolling',
        rawNewId: 'rolling_one_c',
        clientClockMs: isoMs('2026-12-25T09:00:00.000+05:30'),
      }),
    /Permission denied by Firestore rules/i
  );
  assert.equal(sim.users.get('uid-rolling').joDeId, 'rolling_one_b');
  assert.equal(sim.joDeIds.get('rolling_one_b').uid, 'uid-rolling');
  assert.equal(sim.joDeIds.has('rolling_one_c'), false);
});

test('Rolling 7-day slot expiration reopens 1 slot per aged-out change without Monday reset bypass', () => {
  // Change #1 on Thursday, Change #2 on Saturday — crossing Monday IST does NOT reset rolling 7-day window!
  const sim = createFirestoreSimulator('2026-12-17T12:00:00.000+05:30'); // Thu
  sim.reserveInitial({
    authUid: 'uid-window',
    rawId: 'win_base',
    explicitDisplayName: 'Window User',
  });

  const c1At = sim.now();
  sim.changeJoDeId({ authUid: 'uid-window', rawNewId: 'win_first' });

  sim.setServerTime('2026-12-19T12:00:00.000+05:30'); // Sat
  const c2At = sim.now();
  sim.changeJoDeId({ authUid: 'uid-window', rawNewId: 'win_second' });

  // Monday 12:00 AM IST is still within 7 days of BOTH Thu & Sat -> MUST still be blocked!
  sim.setServerTime('2026-12-21T00:00:00.000+05:30');
  const mondayStatus = getJoDeIdChangeLimitStatus(sim.users.get('uid-window'), sim.now());
  assert.equal(mondayStatus.canChange, false);
  assert.equal(mondayStatus.remainingChanges, 0);
  assert.equal(mondayStatus.nextAvailableAt?.getTime(), c1At + CHANGE_WINDOW_MS);
  assert.throws(
    () =>
      sim.changeJoDeId({
        authUid: 'uid-window',
        rawNewId: 'win_monday_try',
        bypassClientPrecheck: true,
      }),
    /Permission denied by Firestore rules/i
  );

  // Exactly 7 days after Change #1 (Thu + 7d): 1 slot reopens (Change #2 from Sat stays active)
  sim.setServerTime('2026-12-24T12:00:00.000+05:30');
  const afterC1Expired = getJoDeIdChangeLimitStatus(sim.users.get('uid-window'), sim.now());
  assert.equal(afterC1Expired.canChange, true);
  assert.equal(afterC1Expired.usedChangesInWindow, 1);
  assert.equal(afterC1Expired.remainingChanges, 1);

  const c3At = sim.now();
  sim.changeJoDeId({ authUid: 'uid-window', rawNewId: 'win_third' });

  // Now Change #2 (Sat) and Change #3 (Thu+7d) occupy both rolling slots -> next unlock is Sat + 7d
  const afterC3 = getJoDeIdChangeLimitStatus(sim.users.get('uid-window'), sim.now());
  assert.equal(afterC3.canChange, false);
  assert.equal(afterC3.remainingChanges, 0);
  assert.equal(afterC3.nextAvailableAt?.getTime(), c2At + CHANGE_WINDOW_MS);

  // Verify 7 days after Change #3 opens everything once both expire
  sim.setServerTime(new Date(c3At + CHANGE_WINDOW_MS).toISOString());
  const fullyReset = getJoDeIdChangeLimitStatus(sim.users.get('uid-window'), sim.now());
  assert.equal(fullyReset.canChange, true);
  assert.equal(fullyReset.remainingChanges, 2);
});

test('Add Friends directory search supports @username/JoDe ID, prevents duplicates, and protects private fields', () => {
  assert.equal(parseJoDeIdSearchQuery('').valid, false);
  assert.equal(parseJoDeIdSearchQuery('@').valid, false);
  assert.equal(parseJoDeIdSearchQuery('ab').valid, false);
  assert.equal(parseJoDeIdSearchQuery('a'.repeat(21)).valid, false);
  assert.equal(parseJoDeIdSearchQuery('JoDe-849201').valid, false);

  const validAt = parseJoDeIdSearchQuery('  @Sam_River  ');
  assert.equal(validAt.valid, true);
  assert.equal(validAt.normalized, 'sam_river');

  const sim = createFirestoreSimulator('2026-12-16T00:05:00.000+05:30');
  sim.reserveInitial({
    authUid: 'uid-me',
    rawId: 'my_handle',
    explicitDisplayName: 'Pradeep',
    email: 'me-private@example.com',
  });
  sim.reserveInitial({
    authUid: 'uid-sam',
    rawId: 'sam_river',
    explicitDisplayName: 'Sam River',
    email: 'sam-private@example.com',
  });
  sim.reserveInitial({
    authUid: 'uid-maya',
    rawId: 'maya_lin',
    explicitDisplayName: 'Maya Lin',
    email: 'maya-private@example.com',
  });

  // Unauthenticated lookup blocked
  assert.throws(
    () => sim.searchDirectory({ authUid: null, rawQuery: 'sam_river' }),
    /sign in/i
  );

  // Invalid ID rejected before lookup
  assert.throws(
    () => sim.searchDirectory({ authUid: 'uid-me', rawQuery: 'bad-id!' }),
    /letters, numbers, and underscores/i
  );

  // Network failure handled cleanly
  assert.throws(
    () =>
      sim.searchDirectory({
        authUid: 'uid-me',
        rawQuery: 'sam_river',
        simulateNetworkError: true,
      }),
    /internet connection/i
  );

  // Non-existent user returns found: false
  const missing = sim.searchDirectory({ authUid: 'uid-me', rawQuery: '@ghost_user' });
  assert.equal(missing.found, false);
  assert.equal(missing.profile, null);

  // Search by @username or uppercase JoDe ID finds exact profile without exposing private fields
  const samHit = sim.searchDirectory({ authUid: 'uid-me', rawQuery: '@Sam_River' });
  assert.equal(samHit.found, true);
  assert.deepEqual(samHit.profile, {
    uid: 'uid-sam',
    joDeId: 'sam_river',
    displayName: 'Sam River',
    isSelf: false,
  });
  assert.equal('email' in samHit.profile, false);

  const mayaHit = sim.searchDirectory({ authUid: 'uid-me', rawQuery: 'maya_lin' });
  let list = mergeUniqueDirectoryResults([], samHit.profile);
  list = mergeUniqueDirectoryResults(list, mayaHit.profile);
  assert.equal(list.length, 2);

  // Searching Sam again deduplicates instead of adding a duplicate row
  const samRepeat = sim.searchDirectory({ authUid: 'uid-me', rawQuery: 'sam_river' });
  list = mergeUniqueDirectoryResults(list, samRepeat.profile);
  assert.equal(list.length, 2);
  assert.equal(list[0].joDeId, 'sam_river');
  assert.equal(list[1].joDeId, 'maya_lin');

  // Self-lookup flags isSelf: true
  const selfHit = sim.searchDirectory({ authUid: 'uid-me', rawQuery: '@MY_HANDLE' });
  assert.equal(selfHit.found, true);
  assert.equal(selfHit.profile.isSelf, true);
});
