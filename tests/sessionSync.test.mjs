import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIncomingTouchViewState,
  buildParticipantIds,
  buildSenderDiagnosticSummary,
  canAcknowledgeIncomingVibration,
  canStartNewOutgoingSession,
  computeClockOffsetMs,
  computeDurationMs,
  computeUtcDeltaMs,
  decideNativeStopSessionId,
  evaluateDeviceRegistrationNeed,
  executeWorkerFetch,
  formatDiagnosticMs,
  formatElapsedClock,
  formatRecipientsLabel,
  getDeviceRetryDelayMs,
  getReceiverVibrationKey,
  getSenderConnectionState,
  getStopConfirmationNotice,
  getTimestampMs,
  invalidateRequestLifecycle,
  isRemoteSessionStale,
  MAX_SESSION_RECIPIENTS,
  needsServerClockCalibration,
  resolveActiveIncomingExperience,
  runWithInFlightMutex,
  selectRelevantTouchSessions,
  SESSION_SAFETY_TIMEOUT_MS,
  shouldTriggerNativeForegroundStart,
  WORKER_REQUEST_TIMEOUT_MS,
} from '../src/utils/sessionRules.js';
import { buildPairId } from '../src/utils/friendRules.js';
import {
  formatHomeFriendsSummary,
  getProfileInitials,
  MAX_HOME_FRIENDS,
  resolveBackdropMode,
  selectHomePreviewFriends,
} from '../src/utils/homeViewRules.js';
import {
  DEFAULT_BACKEND_URL,
  getWorkerBaseUrl,
  isWorkerPushConfigured,
} from '../src/constants/appConfig.js';
import {
  areNotificationPrefsEqual,
  DEFAULT_NOTIFICATION_PREFS,
  LEGACY_NOTIFICATION_CHANNEL_ID,
  normalizeAndroidNotificationState,
  normalizeNotificationPrefs,
  NOTIFICATION_CATEGORIES,
  resolveRemoteTouchVibrationPlan,
} from '../src/utils/notificationChannelRules.js';
import {
  FLOATING_OVERLAY_COPY,
  normalizeOverlayCapabilityState,
  OVERLAY_PERMISSION_STATES,
  resolveOverlayActionBehavior,
} from '../src/utils/overlayRules.js';

/**
 * Simulates Firestore touchSessions + friendships rules and separate Phone A (sender)
 * vs Phone B / Phone C (receiver) local vibration engines.
 */
function createRemoteTouchSimulator() {
  const friendships = new Set();
  const touchSessions = new Map();
  let serverNow = 1_700_000_000_000;

  const deviceEngines = new Map();
  function ensureDevice(uid) {
    if (!deviceEngines.has(uid)) {
      deviceEngines.set(uid, {
        startCalls: [],
        stopCalls: 0,
        activeKey: null,
        isVibrating: false,
      });
    }
    return deviceEngines.get(uid);
  }

  function addFriendship(uidA, uidB) {
    friendships.add(buildPairId(uidA, uidB));
  }

  function tick(ms = 1000) {
    serverNow += ms;
    return serverNow;
  }

  function createSession({
    authUid,
    receiverUids,
    rhythmId = 'steady',
    intensityId = 'medium',
    senderIdentityVisible = true,
    senderDisplayName = 'Alice',
    customMessage = 'Thinking of you',
  }) {
    if (!authUid) throw new Error('unauthenticated');
    const { receiverUids: normalizedReceivers, participantIds } =
      buildParticipantIds(authUid, receiverUids);

    if (
      normalizedReceivers.length === 0 ||
      normalizedReceivers.length > MAX_SESSION_RECIPIENTS
    ) {
      throw new Error('Must select between 1 and 8 accepted friends.');
    }

    // Mirrors allReceiversAreFriends in firestore.rules
    for (const rUid of normalizedReceivers) {
      if (!friendships.has(buildPairId(authUid, rUid))) {
        throw new Error('Permission denied: receiver is not an accepted friend.');
      }
    }

    const sessionId = `sess_${authUid}_${serverNow}`;
    const docData = {
      sessionId,
      senderUid: authUid,
      senderDisplayName: senderIdentityVisible ? senderDisplayName : 'Private Touch',
      senderIdentityVisible,
      customMessage,
      receiverUids: normalizedReceivers,
      participantIds,
      activeReceiverUids: [],
      rhythmId,
      intensityId,
      mode: 'continuous',
      status: 'waiting',
      stoppedByUid: null,
      stoppedByRole: null,
      createdAt: serverNow,
      updatedAt: serverNow,
    };

    touchSessions.set(sessionId, docData);
    return docData;
  }

  function updateRhythm({ authUid, sessionId, rhythmId, intensityId }) {
    const s = touchSessions.get(sessionId);
    if (!s) throw new Error('Session not found.');
    if (s.senderUid !== authUid) throw new Error('Permission denied: only sender.');
    if (s.status === 'ended') throw new Error('Session already ended.');

    const updated = {
      ...s,
      rhythmId: rhythmId || s.rhythmId,
      intensityId: intensityId || s.intensityId,
      updatedAt: serverNow,
    };
    touchSessions.set(sessionId, updated);
    return updated;
  }

  function acknowledge({ authUid, sessionId, spoofedActiveReceiverUids }) {
    const s = touchSessions.get(sessionId);
    if (!s || s.status === 'ended') return s;
    if (!s.receiverUids.includes(authUid)) {
      throw new Error('Permission denied: not a receiver.');
    }
    const prevActive = Array.isArray(s.activeReceiverUids)
      ? s.activeReceiverUids
      : [];
    const nextActive =
      spoofedActiveReceiverUids !== undefined
        ? spoofedActiveReceiverUids
        : prevActive.includes(authUid)
          ? prevActive
          : [...prevActive, authUid];

    // Mirrors strict firestore.rules receiver activation check
    const alreadyActive = prevActive.includes(authUid);
    const matchesRule = alreadyActive
      ? JSON.stringify(nextActive) === JSON.stringify(prevActive)
      : JSON.stringify(nextActive) === JSON.stringify([...prevActive, authUid]);
    if (!matchesRule) {
      throw new Error('Permission denied: receiver can only add their own UID to activeReceiverUids.');
    }

    const updated = {
      ...s,
      status: 'active',
      activeReceiverUids: nextActive,
      updatedAt: serverNow,
    };
    touchSessions.set(sessionId, updated);
    return updated;
  }

  function stopSession({ authUid, sessionId, stoppedByRole }) {
    const s = touchSessions.get(sessionId);
    if (!s || s.status === 'ended') return s;
    if (!s.participantIds.includes(authUid)) {
      throw new Error('Permission denied: not a participant.');
    }
    const updated = {
      ...s,
      status: 'ended',
      stoppedByUid: authUid,
      stoppedByRole,
      updatedAt: serverNow,
    };
    touchSessions.set(sessionId, updated);
    return updated;
  }

  /**
   * Mirrors App.js root listener behavior for a device (`uid`).
   * Strictly only triggers local vibration when `incomingSession` exists (NEVER on sender).
   */
  function syncDevice(uid) {
    const engine = ensureDevice(uid);
    const list = Array.from(touchSessions.values()).filter((s) =>
      s.participantIds.includes(uid)
    );
    const selected = selectRelevantTouchSessions(list, uid, serverNow);

    if (!selected.incomingSession) {
      if (engine.activeKey !== null) {
        engine.stopCalls += 1;
        engine.activeKey = null;
        engine.isVibrating = false;
      }
      return { ...selected, engine };
    }

    const nextKey = getReceiverVibrationKey(selected.incomingSession);
    if (nextKey && engine.activeKey !== nextKey) {
      engine.startCalls.push(nextKey);
      engine.activeKey = nextKey;
      engine.isVibrating = true;
    }
    acknowledge({ authUid: uid, sessionId: selected.incomingSession.sessionId });

    // Re-evaluate outgoing status if querying sender after ack
    const updatedList = Array.from(touchSessions.values()).filter((s) =>
      s.participantIds.includes(uid)
    );
    return {
      ...selectRelevantTouchSessions(updatedList, uid, serverNow),
      engine,
    };
  }

  return {
    now: () => serverNow,
    tick,
    addFriendship,
    createSession,
    updateRhythm,
    acknowledge,
    stopSession,
    syncDevice,
    ensureDevice,
  };
}

test('Phone A (Sender) presses IRRITATE -> Phone A never vibrates, Phone B vibrates and syncs rhythm/stop', () => {
  const sim = createRemoteTouchSimulator();
  sim.addFriendship('phoneA', 'phoneB');

  // 1) Zero recipients blocked
  assert.throws(
    () => sim.createSession({ authUid: 'phoneA', receiverUids: [] }),
    /between 1 and 8/i
  );

  // 2) Phone A presses IRRITATE -> remote session created ('waiting'), Phone A does NOT vibrate
  const created = sim.createSession({
    authUid: 'phoneA',
    receiverUids: ['phoneB'],
    rhythmId: 'steady',
    intensityId: 'medium',
  });
  const senderBefore = sim.syncDevice('phoneA');
  assert.equal(senderBefore.engine.startCalls.length, 0);
  assert.equal(senderBefore.engine.isVibrating, false);
  assert.equal(
    getSenderConnectionState(senderBefore.outgoingSession, false).label,
    'Waiting for Receiver'
  );

  // 3) Phone B listener receives session -> Phone B vibrates locally and acknowledges
  const receiverSync1 = sim.syncDevice('phoneB');
  assert.equal(receiverSync1.engine.isVibrating, true);
  assert.deepEqual(receiverSync1.engine.startCalls, [`${created.sessionId}:steady:medium`]);

  // Phone A now sees Connected • Active while still NEVER vibrating locally
  const senderAfterAck = sim.syncDevice('phoneA');
  assert.equal(
    getSenderConnectionState(senderAfterAck.outgoingSession, false).label,
    'Connected • Active'
  );
  assert.equal(senderAfterAck.engine.startCalls.length, 0);

  // Duplicate snapshot delivery on Phone B does NOT restart or duplicate vibration
  const receiverDup = sim.syncDevice('phoneB');
  assert.equal(receiverDup.engine.startCalls.length, 1);

  // 4) Phone A changes rhythm to 'rapid' -> Only Phone B switches rhythm; Phone A stays silent
  sim.tick();
  sim.updateRhythm({
    authUid: 'phoneA',
    sessionId: created.sessionId,
    rhythmId: 'rapid',
  });
  const senderAfterRhythm = sim.syncDevice('phoneA');
  assert.equal(senderAfterRhythm.engine.startCalls.length, 0);

  const receiverAfterRhythm = sim.syncDevice('phoneB');
  assert.deepEqual(receiverAfterRhythm.engine.startCalls, [
    `${created.sessionId}:steady:medium`,
    `${created.sessionId}:rapid:medium`,
  ]);
  assert.equal(receiverAfterRhythm.engine.isVibrating, true);

  // 5) Phone A presses STOP -> Phone B stops vibrating immediately
  sim.tick();
  sim.stopSession({
    authUid: 'phoneA',
    sessionId: created.sessionId,
    stoppedByRole: 'sender',
  });
  const receiverAfterStop = sim.syncDevice('phoneB');
  assert.equal(receiverAfterStop.incomingSession, null);
  assert.equal(receiverAfterStop.engine.isVibrating, false);
  assert.equal(receiverAfterStop.engine.stopCalls, 1);

  const senderEnded = sim.syncDevice('phoneA');
  assert.equal(senderEnded.outgoingSession, null);
  assert.equal(
    getSenderConnectionState(senderEnded.lastEndedOutgoing, false).detail,
    'Session stopped by sender'
  );
});

test('Phone B (Receiver) can stop/decline session and Phone A receives updated status immediately', () => {
  const sim = createRemoteTouchSimulator();
  sim.addFriendship('phoneA', 'phoneB');

  const session = sim.createSession({
    authUid: 'phoneA',
    receiverUids: ['phoneB'],
    rhythmId: 'double-beat',
    senderIdentityVisible: false,
  });

  // Hidden identity masks sender name
  assert.equal(session.senderDisplayName, 'Private Touch');

  sim.syncDevice('phoneB');
  assert.equal(sim.ensureDevice('phoneB').isVibrating, true);

  // Phone B stops/declines
  sim.tick();
  sim.stopSession({
    authUid: 'phoneB',
    sessionId: session.sessionId,
    stoppedByRole: 'receiver',
  });

  const receiverEnd = sim.syncDevice('phoneB');
  assert.equal(receiverEnd.engine.isVibrating, false);
  assert.equal(receiverEnd.engine.stopCalls, 1);

  const senderEnd = sim.syncDevice('phoneA');
  assert.equal(senderEnd.outgoingSession, null);
  assert.equal(
    getSenderConnectionState(senderEnd.lastEndedOutgoing, false).detail,
    'Stopped or declined by receiver'
  );
});

test('Group touch vibrates multiple accepted friends, blocks non-friends, and ignores stale sessions', () => {
  const sim = createRemoteTouchSimulator();
  sim.addFriendship('phoneA', 'phoneB');
  sim.addFriendship('phoneA', 'phoneC');

  // Non-friend rejected by security rules check
  assert.throws(
    () =>
      sim.createSession({
        authUid: 'phoneA',
        receiverUids: ['phoneB', 'strangerUid'],
      }),
    /not an accepted friend/i
  );

  // Group touch with Phone B and Phone C
  const groupSession = sim.createSession({
    authUid: 'phoneA',
    receiverUids: ['phoneB', 'phoneC'],
    rhythmId: 'pulse',
    intensityId: 'heavy',
  });

  // Phone B cannot spoof Phone C into activeReceiverUids
  assert.throws(
    () =>
      sim.acknowledge({
        authUid: 'phoneB',
        sessionId: groupSession.sessionId,
        spoofedActiveReceiverUids: ['phoneB', 'phoneC'],
      }),
    /only add their own UID/i
  );

  // Phone B cannot mark only Phone C active either
  assert.throws(
    () =>
      sim.acknowledge({
        authUid: 'phoneB',
        sessionId: groupSession.sessionId,
        spoofedActiveReceiverUids: ['phoneC'],
      }),
    /only add their own UID/i
  );

  sim.syncDevice('phoneB');
  sim.syncDevice('phoneC');
  assert.equal(sim.ensureDevice('phoneA').isVibrating, false);
  assert.equal(sim.ensureDevice('phoneB').isVibrating, true);
  assert.equal(sim.ensureDevice('phoneC').isVibrating, true);

  // Fast-forward past SESSION_SAFETY_TIMEOUT_MS -> stale session ignored on sync
  sim.tick(SESSION_SAFETY_TIMEOUT_MS + 1000);
  assert.equal(isRemoteSessionStale(groupSession, sim.now()), true);

  const staleReceiverB = sim.syncDevice('phoneB');
  assert.equal(staleReceiverB.incomingSession, null);
  assert.equal(staleReceiverB.engine.isVibrating, false);
});

test('Two-way reversal (A -> B then B -> A), conflict guard, and pending serverTimestamp sorting', () => {
  const sim = createRemoteTouchSimulator();
  sim.addFriendship('phoneA', 'phoneB');

  // 1) User A -> User B
  const s1 = sim.createSession({
    authUid: 'phoneA',
    receiverUids: ['phoneB'],
    rhythmId: 'steady',
  });
  const s1Sender = sim.syncDevice('phoneA');
  const s1Receiver = sim.syncDevice('phoneB');
  assert.equal(s1Sender.engine.startCalls.length, 0);
  assert.equal(s1Receiver.engine.isVibrating, true);

  // Conflict guard blocks Phone A from starting a second simultaneous outgoing session
  // and blocks Phone B from starting a conflicting reverse session while vibrating
  assert.equal(
    canStartNewOutgoingSession({
      outgoingSession: s1Sender.outgoingSession,
      incomingSession: null,
      nowMs: sim.now(),
    }).allowed,
    false
  );
  assert.equal(
    canStartNewOutgoingSession({
      outgoingSession: null,
      incomingSession: s1Receiver.incomingSession,
      nowMs: sim.now(),
    }).allowed,
    false
  );

  // Stop session 1
  sim.tick();
  sim.stopSession({ authUid: 'phoneA', sessionId: s1.sessionId, stoppedByRole: 'sender' });
  assert.equal(sim.syncDevice('phoneB').engine.isVibrating, false);
  sim.syncDevice('phoneA');

  // 2) Reverse direction: User B initiates to User A
  sim.tick();
  const s2 = sim.createSession({
    authUid: 'phoneB',
    receiverUids: ['phoneA'],
    rhythmId: 'pulse',
  });

  // Phone B (now sender) must NOT vibrate; Phone A (now receiver) MUST vibrate
  const bCallsBefore = sim.ensureDevice('phoneB').startCalls.length;
  const s2SenderB = sim.syncDevice('phoneB');
  assert.equal(s2SenderB.engine.startCalls.length, bCallsBefore);
  assert.equal(s2SenderB.engine.isVibrating, false);

  const s2ReceiverA = sim.syncDevice('phoneA');
  assert.equal(s2ReceiverA.engine.isVibrating, true);
  assert.deepEqual(s2ReceiverA.engine.startCalls, [`${s2.sessionId}:pulse:medium`]);

  // 3) Pending optimistic serverTimestamp (null) sorts ahead of older ended sessions
  const oldEnded = {
    sessionId: 'old_ended',
    senderUid: 'phoneA',
    receiverUids: ['phoneB'],
    status: 'ended',
    createdAt: 1000,
    updatedAt: 2000,
  };
  const pendingNew = {
    sessionId: 'pending_new',
    senderUid: 'phoneA',
    receiverUids: ['phoneB'],
    status: 'waiting',
    createdAt: null,
    updatedAt: null,
  };
  const picked = selectRelevantTouchSessions([oldEnded, pendingNew], 'phoneA', 3000);
  assert.equal(picked.outgoingSession?.sessionId, 'pending_new');
});

test('Clock skew calibration rescues valid new incoming sessions when receiver clock is ahead while blocking genuinely expired sessions', () => {
  const sim = createRemoteTouchSimulator();
  sim.addFriendship('phoneA', 'phoneB');

  // Phone A sends a fresh session at T = serverNow; Phone B device clock is +5 minutes ahead!
  const freshSession = sim.createSession({
    authUid: 'phoneA',
    receiverUids: ['phoneB'],
    rhythmId: 'double-beat',
    intensityId: 'heavy',
  });
  const serverNow = sim.now();
  const receiverLocalClockMs = serverNow + 5 * 60 * 1000;

  // Before calibration (clockOffsetMs = null / 0): session appears stale due to fast local clock
  assert.equal(
    isRemoteSessionStale(freshSession, receiverLocalClockMs, SESSION_SAFETY_TIMEOUT_MS, 0),
    true
  );
  assert.equal(
    needsServerClockCalibration([freshSession], 'phoneB', receiverLocalClockMs, null),
    true
  );
  const uncalibrated = selectRelevantTouchSessions(
    [freshSession],
    'phoneB',
    receiverLocalClockMs,
    { clockOffsetMs: 0 }
  );
  assert.equal(uncalibrated.incomingSession, null);

  // Measure signed server clock offset (serverNow - receiverLocalClockMs = -300,000 ms)
  const calibratedOffsetMs = computeClockOffsetMs(serverNow, receiverLocalClockMs);
  assert.equal(calibratedOffsetMs, -5 * 60 * 1000);
  assert.equal(
    needsServerClockCalibration(
      [freshSession],
      'phoneB',
      receiverLocalClockMs,
      calibratedOffsetMs
    ),
    false
  );

  // Calibrated receiver accepts valid new session (sender Phone A still stays silent)
  sim.tick(2000);
  const receiverLocalAfter2s = sim.now() + 5 * 60 * 1000;
  assert.equal(
    isRemoteSessionStale(
      freshSession,
      receiverLocalAfter2s,
      SESSION_SAFETY_TIMEOUT_MS,
      calibratedOffsetMs
    ),
    false
  );
  const calibrated = selectRelevantTouchSessions(
    [freshSession],
    'phoneB',
    receiverLocalAfter2s,
    { clockOffsetMs: calibratedOffsetMs }
  );
  assert.equal(calibrated.incomingSession?.sessionId, freshSession.sessionId);
  assert.equal(sim.syncDevice('phoneA').engine.startCalls.length, 0);

  // Genuinely expired session (>120s old on server clock) stays blocked even after calibration
  const expiredServerSession = {
    ...freshSession,
    sessionId: 'sess_expired_real',
    createdAt: sim.now() - (SESSION_SAFETY_TIMEOUT_MS + 5000),
    updatedAt: sim.now() - (SESSION_SAFETY_TIMEOUT_MS + 5000),
  };
  assert.equal(
    isRemoteSessionStale(
      expiredServerSession,
      receiverLocalAfter2s,
      SESSION_SAFETY_TIMEOUT_MS,
      calibratedOffsetMs
    ),
    true
  );
  const expiredPick = selectRelevantTouchSessions(
    [expiredServerSession],
    'phoneB',
    receiverLocalAfter2s,
    { clockOffsetMs: calibratedOffsetMs }
  );
  assert.equal(expiredPick.incomingSession, null);

  // Conflict check respects calibrated offset (calibrated non-stale incoming still blocks outgoing conflict)
  assert.equal(
    canStartNewOutgoingSession({
      outgoingSession: null,
      incomingSession: freshSession,
      nowMs: receiverLocalAfter2s,
      clockOffsetMs: calibratedOffsetMs,
    }).allowed,
    false
  );
  assert.equal(
    canStartNewOutgoingSession({
      outgoingSession: null,
      incomingSession: expiredServerSession,
      nowMs: receiverLocalAfter2s,
      clockOffsetMs: calibratedOffsetMs,
    }).allowed,
    true
  );
});

test('appConfig defaults backend URL to Render service and supports env override', () => {
  const prev = process.env.EXPO_PUBLIC_JODE_WORKER_URL;
  try {
    delete process.env.EXPO_PUBLIC_JODE_WORKER_URL;
    assert.equal(DEFAULT_BACKEND_URL, 'https://jode-d9sq.onrender.com');
    assert.equal(getWorkerBaseUrl(), 'https://jode-d9sq.onrender.com');
    assert.equal(isWorkerPushConfigured(), true);

    process.env.EXPO_PUBLIC_JODE_WORKER_URL = 'https://custom.example.com///';
    assert.equal(getWorkerBaseUrl(), 'https://custom.example.com');
  } finally {
    if (prev === undefined) {
      delete process.env.EXPO_PUBLIC_JODE_WORKER_URL;
    } else {
      process.env.EXPO_PUBLIC_JODE_WORKER_URL = prev;
    }
  }
});

test('runWithInFlightMutex blocks duplicate concurrent start taps and resets cleanly in finally', async () => {
  const mutexRef = { current: false };
  let callCount = 0;
  let releasePending;

  const p1 = runWithInFlightMutex(mutexRef, async () => {
    callCount += 1;
    assert.equal(mutexRef.current, true);
    await new Promise((resolve) => {
      releasePending = resolve;
    });
    return { ok: true, session: { sessionId: 'sess_1' } };
  });

  // Synchronous lock is already active before first await resolves
  assert.equal(mutexRef.current, true);

  // Rapid second tap while p1 is still awaiting network must skip without dispatching
  const p2 = await runWithInFlightMutex(mutexRef, async () => {
    callCount += 1;
    return { ok: true };
  });
  assert.deepEqual(p2, { ok: false, skipped: true });
  assert.equal(callCount, 1);

  releasePending();
  const r1 = await p1;
  assert.equal(r1.ok, true);
  assert.equal(mutexRef.current, false);

  // Errors also release the mutex cleanly so a user can retry
  await assert.rejects(() =>
    runWithInFlightMutex(mutexRef, async () => {
      callCount += 1;
      throw new Error('network error');
    })
  );
  assert.equal(mutexRef.current, false);

  const r3 = await runWithInFlightMutex(mutexRef, async () => {
    callCount += 1;
    return { ok: true, session: { sessionId: 'sess_2' } };
  });
  assert.equal(r3.ok, true);
  assert.equal(callCount, 3);
});

test('executeWorkerFetch enforces bounded AbortController timeout and aborts cleanly', async () => {
  assert.ok(WORKER_REQUEST_TIMEOUT_MS >= 40000);

  let receivedSignal = null;
  await assert.rejects(
    () =>
      executeWorkerFetch({
        url: 'https://jode-api.example/v1/sessions',
        method: 'POST',
        idToken: 'tok',
        body: { receiverUids: ['uid-bob'] },
        timeoutMs: 25,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            receivedSignal = init.signal;
            init.signal.addEventListener('abort', () => {
              const err = new Error('The operation was aborted.');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      }),
    (err) => err?.isSessionError === true && err?.reason === 'request-timeout'
  );
  assert.equal(receivedSignal?.aborted, true);

  // Auth mismatch before dispatch blocks stale request without hitting fetch
  let fetchCalled = false;
  await assert.rejects(
    () =>
      executeWorkerFetch({
        url: 'https://jode-api.example/v1/sessions',
        method: 'POST',
        idToken: 'tok',
        verifyBeforeDispatch: () => false,
        fetchImpl: async () => {
          fetchCalled = true;
          return new Response('{}', { status: 200 });
        },
      }),
    (err) => err?.isSessionError === true && err?.reason === 'auth-changed'
  );
  assert.equal(fetchCalled, false);
});

test('Auth lifecycle guard: sign-out/account-switch aborts old request, isolates UI, and protects newer mutex', async () => {
  const mutexRef = { current: false };
  const tokenRef = { current: null };
  const abortRef = { current: null };
  const generationRef = { current: 1 };
  let activeUid = 'uid-alice';
  let sessionConnecting = false;
  let sessionSyncError = '';

  const runStart = (uidAtTap, fetcher, timeoutMs) =>
    runWithInFlightMutex(
      mutexRef,
      async ({ signal, isCurrent }) => {
        if (!isCurrent() || !uidAtTap) {
          return { ok: false, message: 'Sign in required.' };
        }
        sessionSyncError = '';
        sessionConnecting = true;
        try {
          const payload = await executeWorkerFetch({
            url: 'https://jode-api.example/v1/sessions',
            method: 'POST',
            idToken: `tok-${uidAtTap}`,
            body: { receiverUids: ['uid-friend'] },
            timeoutMs,
            signal,
            verifyBeforeDispatch: () => activeUid === uidAtTap,
            fetchImpl: fetcher,
          });
          if (!isCurrent()) {
            return { ok: false, skipped: true };
          }
          return { ok: true, session: payload.session };
        } catch (err) {
          if (!isCurrent()) {
            return { ok: false, skipped: true };
          }
          sessionSyncError = err.message;
          return { ok: false, message: err.message };
        } finally {
          if (isCurrent()) {
            sessionConnecting = false;
          }
        }
      },
      {
        generationRef,
        activeTokenRef: tokenRef,
        abortControllerRef: abortRef,
      }
    );

  // 1. Account A starts a slow request, then signs out before fetch settles
  let resolveSlowA;
  let signalA = null;
  const pA = runStart('uid-alice', (_url, init) => {
    signalA = init.signal;
    return new Promise((resolve) => {
      resolveSlowA = resolve;
    });
  });

  assert.equal(mutexRef.current, true);
  assert.equal(sessionConnecting, true);
  assert.equal(signalA?.aborted, false);

  // Simulate sign-out -> account B signs in immediately while A's network promise hasn't resolved yet
  activeUid = null;
  invalidateRequestLifecycle({
    generationRef,
    inFlightRef: mutexRef,
    activeTokenRef: tokenRef,
    abortControllerRef: abortRef,
  });
  sessionConnecting = false;
  sessionSyncError = '';

  assert.equal(signalA?.aborted, true);
  assert.equal(mutexRef.current, false);
  assert.equal(sessionConnecting, false);

  activeUid = 'uid-bob';
  let releaseB;
  const pB = runStart('uid-bob', () => {
    return new Promise((resolve) => {
      releaseB = () =>
        resolve(
          new Response(
            JSON.stringify({ ok: true, session: { sessionId: 'sess_bob_1' } }),
            { status: 201 }
          )
        );
    });
  });

  assert.equal(mutexRef.current, true);
  assert.equal(sessionConnecting, true);

  // Now Account A's delayed response finally resolves AFTER Account B started -> MUST NOT unlock B or mutate B's UI!
  resolveSlowA(
    new Response(
      JSON.stringify({ ok: true, session: { sessionId: 'sess_alice_stale' } }),
      { status: 201 }
    )
  );
  const resA = await pA;
  assert.deepEqual(resA, { ok: false, skipped: true });
  assert.equal(mutexRef.current, true);
  assert.equal(sessionConnecting, true);
  assert.equal(sessionSyncError, '');

  // Account B finishes cleanly and releases mutex
  releaseB();
  const resB = await pB;
  assert.equal(resB.ok, true);
  assert.equal(resB.session.sessionId, 'sess_bob_1');
  assert.equal(mutexRef.current, false);
  assert.equal(sessionConnecting, false);

  // 2. Timeout failure also releases mutex cleanly so next attempt succeeds
  const resTimeout = await runStart(
    'uid-bob',
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    15
  );
  assert.equal(resTimeout.ok, false);
  assert.match(resTimeout.message, /timed out/i);
  assert.equal(mutexRef.current, false);
  assert.equal(sessionConnecting, false);

  // 3. Early return releases mutex cleanly
  const resEarly = await runWithInFlightMutex(
    mutexRef,
    async () => ({ ok: false, message: 'Sign in required.' }),
    { generationRef, activeTokenRef: tokenRef, abortControllerRef: abortRef }
  );
  assert.equal(resEarly.ok, false);
  assert.equal(mutexRef.current, false);
});

test('Phase 1 lifecycle: launch never sends empty native stop, foreground triggers native start, and ack waits for confirmation', () => {
  // 1. Initial launch / unloaded sessions / pending clock calibration MUST NOT stop active native vibration
  assert.equal(
    decideNativeStopSessionId({
      incomingSession: null,
      prevIncomingSessionId: null,
      sessionsLoaded: false,
      needsClockCalibration: false,
    }),
    null
  );
  assert.equal(
    decideNativeStopSessionId({
      incomingSession: null,
      prevIncomingSessionId: 'sess_1',
      sessionsLoaded: false,
      needsClockCalibration: false,
    }),
    null
  );
  assert.equal(
    decideNativeStopSessionId({
      incomingSession: null,
      prevIncomingSessionId: 'sess_1',
      sessionsLoaded: true,
      needsClockCalibration: true,
    }),
    null
  );
  // Once loaded & calibrated and the prior incoming session ended/disappeared, stops ONLY that exact sessionId
  assert.equal(
    decideNativeStopSessionId({
      incomingSession: null,
      prevIncomingSessionId: 'sess_1',
      sessionsLoaded: true,
      needsClockCalibration: false,
    }),
    'sess_1'
  );

  // 2. Open app / fallback-notification launch triggers native FGS start once per rhythm/intensity key
  const incoming = {
    sessionId: 'sess_fg_1',
    status: 'waiting',
    rhythmId: 'steady',
    intensityId: 'medium',
  };
  const fg1 = shouldTriggerNativeForegroundStart({
    incomingSession: incoming,
    nativeOwnsRemoteVibration: true,
    appState: 'active',
    lastTriggeredKey: null,
  });
  assert.equal(fg1.shouldStart, true);
  assert.equal(fg1.targetKey, 'sess_fg_1:steady:medium');

  const dup = shouldTriggerNativeForegroundStart({
    incomingSession: incoming,
    nativeOwnsRemoteVibration: true,
    appState: 'active',
    lastTriggeredKey: fg1.targetKey,
  });
  assert.equal(dup.shouldStart, false);

  const rhythmChange = shouldTriggerNativeForegroundStart({
    incomingSession: { ...incoming, rhythmId: 'rapid' },
    nativeOwnsRemoteVibration: true,
    appState: 'active',
    lastTriggeredKey: fg1.targetKey,
  });
  assert.equal(rhythmChange.shouldStart, true);
  assert.equal(rhythmChange.targetKey, 'sess_fg_1:rapid:medium');

  // 3. Receiver ack is blocked until vibration is genuinely confirmed (and never when muted)
  assert.equal(
    canAcknowledgeIncomingVibration({
      incomingSession: incoming,
      nativeOwnsRemoteVibration: true,
      confirmedNativeSessionId: '',
      vibrationEnabled: true,
    }),
    false
  );
  assert.equal(
    canAcknowledgeIncomingVibration({
      incomingSession: incoming,
      nativeOwnsRemoteVibration: true,
      confirmedNativeSessionId: 'sess_fg_1',
      vibrationEnabled: false,
    }),
    false
  );
  assert.equal(
    canAcknowledgeIncomingVibration({
      incomingSession: incoming,
      nativeOwnsRemoteVibration: true,
      confirmedNativeSessionId: 'sess_fg_1',
      vibrationEnabled: true,
    }),
    true
  );
  assert.equal(
    canAcknowledgeIncomingVibration({
      incomingSession: incoming,
      nativeOwnsRemoteVibration: false,
      jsVibratingKey: null,
      vibrationEnabled: true,
    }),
    false
  );
  assert.equal(
    canAcknowledgeIncomingVibration({
      incomingSession: incoming,
      nativeOwnsRemoteVibration: false,
      jsVibratingKey: 'sess_fg_1:steady:medium',
      vibrationEnabled: true,
    }),
    true
  );
});

test('Android notification channels: visible UI shows only Incoming Touches & Friend Requests while hiding internal Background Service', () => {
  assert.deepEqual(
    NOTIFICATION_CATEGORIES.map((c) => c.id),
    [
      'incoming_touches',
      'friend_requests',
    ]
  );
  assert.equal(LEGACY_NOTIFICATION_CHANNEL_ID, 'jode_touch_wave');
  const incomingDefault = NOTIFICATION_CATEGORIES.find((c) => c.id === 'incoming_touches');
  assert.equal(incomingDefault?.defaultLockscreenVisibilityLabel, 'Hide sensitive');

  // External OS settings across visible categories + internal background_service filtered from UI
  const refreshedState = normalizeAndroidNotificationState(
    {
      permissionStatus: 'granted',
      notificationsEnabled: true,
      androidApiLevel: 34,
      deviceManufacturer: 'samsung',
      supportsChannels: true,
      channels: [
        {
          id: 'incoming_touches',
          name: 'Incoming Touches',
          enabled: true,
          importance: 4,
          importanceLabel: 'High (Pop on screen)',
          vibrationEnabled: false, // Incoming Touches vibration disabled externally
          soundEnabled: false, // Incoming Touches sound disabled externally
          lockscreenVisibilityLabel: 'Hide sensitive',
        },
        {
          id: 'friend_requests',
          name: 'Friend Requests',
          enabled: false, // Friend Requests disabled
          importance: 0,
          importanceLabel: 'Blocked',
          vibrationEnabled: false,
          soundEnabled: false,
        },
        {
          id: 'background_service',
          name: 'Background Service',
          enabled: true,
          importance: 2,
          importanceLabel: 'Low (Silent)',
          vibrationEnabled: false,
          soundEnabled: false,
        },
      ],
    },
    { platformOs: 'android', nativeModuleAvailable: true }
  );

  const byId = Object.fromEntries(refreshedState.categories.map((c) => [c.id, c]));
  assert.equal(refreshedState.categories.length, 2);
  assert.equal(refreshedState.permissionStatus, 'granted');
  assert.equal(refreshedState.notificationsEnabled, true);
  assert.equal(refreshedState.isSamsungDevice, true);
  assert.equal(byId.incoming_touches.enabled, true);
  assert.equal(byId.incoming_touches.vibrationEnabled, false);
  assert.equal(byId.incoming_touches.soundEnabled, false);
  assert.equal(byId.friend_requests.enabled, false);
  assert.equal(byId.background_service, undefined);

  // 8-9: Notification permission denied or app notifications disabled disables all channels in UI status
  const permDenied = normalizeAndroidNotificationState(
    {
      permissionStatus: 'denied',
      notificationsEnabled: false,
      channels: [
        {
          id: 'incoming_touches',
          enabled: true,
          importance: 4,
          vibrationEnabled: true,
          soundEnabled: true,
        },
      ],
    },
    { platformOs: 'android', nativeModuleAvailable: true }
  );
  assert.equal(permDenied.permissionStatus, 'denied');
  assert.equal(permDenied.notificationsEnabled, false);
  assert.equal(
    permDenied.categories.every((c) => c.enabled === false),
    true
  );

  // 12: Remote session vibration remains functional when Android notification-channel vibration is disabled
  const planChannelMuted = resolveRemoteTouchVibrationPlan({
    remoteVibrationEnabled: true,
    incomingTouchesChannel: byId.incoming_touches, // channel vibrationEnabled === false
  });
  assert.equal(planChannelMuted.shouldRunRemoteVibrationEngine, true);
  assert.equal(planChannelMuted.blockedByChannelVibrationOff, false);
  assert.equal(planChannelMuted.shouldStillHandleAndShowSession, true);

  // When user disables JoDe remote vibration, incoming sessions still handle & show without vibrating
  const planRemoteDisabled = resolveRemoteTouchVibrationPlan({
    remoteVibrationEnabled: false,
    incomingTouchesChannel: { id: 'incoming_touches', vibrationEnabled: true },
  });
  assert.equal(planRemoteDisabled.shouldRunRemoteVibrationEngine, false);
  assert.equal(planRemoteDisabled.shouldStillHandleAndShowSession, true);
});

test('resolveActiveIncomingExperience opens native active incoming immediately and blocks tombstoned or stale sessions', () => {
  const now = 1_700_000_050_000;
  const freshNative = {
    sessionId: 'sess_native_open_1',
    status: 'active',
    senderUid: 'friend_1',
    senderDisplayName: 'Maya',
    customMessage: 'Hey there',
    rhythmId: 'pulse',
    senderIdentityVisible: true,
    expiresAtMs: now + 110_000,
  };

  // 1. Cold/warm launch or notification tap before Firestore listener delivers docs
  const beforeFirestore = resolveActiveIncomingExperience({
    firestoreIncomingSession: null,
    nativeActiveSession: freshNative,
    touchSessions: [],
    locallyEndedSessions: {},
    nowMs: now,
  });
  assert.equal(beforeFirestore?.sessionId, 'sess_native_open_1');
  assert.equal(beforeFirestore?.senderDisplayName, 'Maya');
  assert.equal(beforeFirestore?.rhythmId, 'pulse');
  assert.equal(beforeFirestore?.isNativeHydrated, true);

  // 2. Local STOP tombstone immediately dismisses full-screen UI before network completes
  const afterLocalStop = resolveActiveIncomingExperience({
    firestoreIncomingSession: { ...freshNative, id: 'sess_native_open_1', createdAt: now - 10_000 },
    nativeActiveSession: freshNative,
    touchSessions: [{ ...freshNative, id: 'sess_native_open_1', createdAt: now - 10_000 }],
    locallyEndedSessions: {
      sess_native_open_1: { stoppedByRole: 'receiver', endedAtMs: now },
    },
    nowMs: now,
  });
  assert.equal(afterLocalStop, null);

  // 3. Firestore session marked ended prevents stale native fallback resurrection
  const afterRemoteEnd = resolveActiveIncomingExperience({
    firestoreIncomingSession: null,
    nativeActiveSession: freshNative,
    touchSessions: [
      {
        sessionId: 'sess_native_open_1',
        status: 'ended',
        stoppedByRole: 'sender',
      },
    ],
    locallyEndedSessions: {},
    nowMs: now,
  });
  assert.equal(afterRemoteEnd, null);

  // 4. Expired (>120s) native session does not reopen
  const expiredNative = resolveActiveIncomingExperience({
    firestoreIncomingSession: null,
    nativeActiveSession: {
      ...freshNative,
      sessionId: 'sess_expired_native',
      expiresAtMs: now - 10_000,
    },
    touchSessions: [],
    locallyEndedSessions: {},
    nowMs: now,
  });
  assert.equal(expiredNative, null);

  // 5. Tombstone on old session does not block a brand-new incoming session
  const newerSession = resolveActiveIncomingExperience({
    firestoreIncomingSession: {
      id: 'sess_new_2',
      sessionId: 'sess_new_2',
      senderUid: 'friend_1',
      senderDisplayName: 'Maya',
      rhythmId: 'rapid',
      status: 'active',
      createdAt: now - 1000,
    },
    nativeActiveSession: null,
    touchSessions: [],
    locallyEndedSessions: {
      sess_native_open_1: { stoppedByRole: 'receiver', endedAtMs: now - 5000 },
    },
    nowMs: now,
  });
  assert.equal(newerSession?.sessionId, 'sess_new_2');
});

test('selectRelevantTouchSessions hides locally ended outgoing and incoming sessions immediately', () => {
  const now = 1_700_000_100_000;
  const sessions = [
    {
      id: 'sess_out_1',
      sessionId: 'sess_out_1',
      senderUid: 'user_a',
      receiverUids: ['user_b'],
      participantIds: ['user_a', 'user_b'],
      status: 'active',
      createdAt: now - 4000,
      updatedAt: now - 2000,
    },
    {
      id: 'sess_in_1',
      sessionId: 'sess_in_1',
      senderUid: 'user_b',
      receiverUids: ['user_a'],
      participantIds: ['user_b', 'user_a'],
      status: 'active',
      createdAt: now - 3000,
      updatedAt: now - 1000,
    },
  ];

  const activeSelection = selectRelevantTouchSessions(sessions, 'user_a', now);
  assert.equal(activeSelection.outgoingSession?.sessionId, 'sess_out_1');
  assert.equal(activeSelection.incomingSession?.sessionId, 'sess_in_1');

  const stoppedSelection = selectRelevantTouchSessions(sessions, 'user_a', now, {
    locallyEndedSessions: {
      sess_out_1: { stoppedByRole: 'sender', endedAtMs: now },
      sess_in_1: { stoppedByRole: 'receiver', endedAtMs: now },
    },
  });
  assert.equal(stoppedSelection.outgoingSession, null);
  assert.equal(stoppedSelection.incomingSession, null);
  assert.equal(stoppedSelection.lastEndedOutgoing?.sessionId, 'sess_out_1');
});

test('getStopConfirmationNotice maps accurate stop and expiration messages', () => {
  assert.equal(
    getStopConfirmationNotice({ stoppedByRole: 'sender', actorRole: 'sender' }),
    'Session stopped by you'
  );
  assert.equal(
    getStopConfirmationNotice({ stoppedByRole: 'receiver', actorRole: 'receiver' }),
    'Stopped by you'
  );
  assert.equal(
    getStopConfirmationNotice({ stoppedByRole: 'sender', actorRole: 'receiver' }),
    'Stopped by sender'
  );
  assert.equal(
    getStopConfirmationNotice({ stoppedByRole: 'receiver', actorRole: 'sender' }),
    'Stopped by receiver'
  );
  assert.equal(
    getStopConfirmationNotice({ stoppedByRole: 'declined' }),
    'Declined by receiver'
  );
  assert.equal(
    getStopConfirmationNotice({ stoppedByRole: 'timeout' }),
    'Session expired after 120 seconds'
  );
  assert.match(
    getStopConfirmationNotice({ errorReason: 'network' }),
    /stopped locally/i
  );
});

test('notification preferences normalize, detect unsaved edits, and preserve Save/Reset state', () => {
  assert.equal(DEFAULT_NOTIFICATION_PREFS.lockScreenVisibility, 'private');
  assert.equal(DEFAULT_NOTIFICATION_PREFS.previewEnabled, true);

  const normalized = normalizeNotificationPrefs({
    customMessage: 'Hello wave!',
    previewEnabled: false,
    vibrationEnabled: true,
    lockScreenVisibility: 'secret',
  });
  assert.equal(normalized.customMessage, 'Hello wave!');
  assert.equal(normalized.previewEnabled, false);
  assert.equal(normalized.vibrationEnabled, true);
  assert.equal(normalized.lockScreenVisibility, 'secret');

  // Empty custom message falls back safely; invalid visibility falls back to default
  const fallback = normalizeNotificationPrefs({
    customMessage: '',
    lockScreenVisibility: 'invalid',
  });
  assert.equal(fallback.customMessage, DEFAULT_NOTIFICATION_PREFS.customMessage);
  assert.equal(
    fallback.lockScreenVisibility,
    DEFAULT_NOTIFICATION_PREFS.lockScreenVisibility
  );

  // Equality check for Unsaved indicator & Done navigation prompt
  assert.equal(areNotificationPrefsEqual(normalized, { ...normalized }), true);
  assert.equal(
    areNotificationPrefsEqual(normalized, { ...normalized, previewEnabled: true }),
    false
  );

  // Round-trip persistence check (JSON stringify/parse used with AsyncStorage)
  const roundTripped = normalizeNotificationPrefs(
    JSON.parse(JSON.stringify(normalized))
  );
  assert.equal(areNotificationPrefsEqual(normalized, roundTripped), true);
});

test('formatRecipientsLabel handles empty, invalid, single, and multi-friend selections safely', () => {
  assert.equal(formatRecipientsLabel(), '0 friends selected');
  assert.equal(formatRecipientsLabel(null), '0 friends selected');
  assert.equal(formatRecipientsLabel([]), '0 friends selected');
  assert.equal(formatRecipientsLabel([null, undefined]), '0 friends selected');

  assert.equal(
    formatRecipientsLabel([{ uid: 'u1', displayName: 'Maya', joDeId: 'maya_wave' }]),
    'Maya (@maya_wave)'
  );
  assert.equal(
    formatRecipientsLabel([{ uid: 'u1', displayName: 'Maya' }]),
    'Maya'
  );
  assert.equal(
    formatRecipientsLabel([{ uid: 'u1', joDeId: 'maya_wave' }]),
    '@maya_wave'
  );
  assert.equal(
    formatRecipientsLabel([{ uid: 'u1' }]),
    '1 friend selected'
  );

  assert.equal(
    formatRecipientsLabel([
      { uid: 'u1', displayName: 'Maya', joDeId: 'maya_wave' },
      { uid: 'u2', displayName: 'Arjun', joDeId: 'arjun_k' },
    ]),
    '2 friends (@maya_wave, @arjun_k)'
  );
  assert.equal(
    formatRecipientsLabel([
      { uid: 'u1', displayName: 'Maya', joDeId: 'maya_wave' },
      { uid: 'u2', displayName: 'Arjun', joDeId: 'arjun_k' },
      { uid: 'u3', displayName: 'Nina', joDeId: 'nina_9' },
    ]),
    '3 friends (@maya_wave, @arjun_k, ...)'
  );
  assert.equal(
    formatRecipientsLabel([{ uid: 'u1' }, { uid: 'u2' }]),
    '2 friends selected'
  );
});

test('evaluateDeviceRegistrationNeed deduplicates calls and permits retries on failure or token change', () => {
  const baseNow = 1_765_920_000_000;

  assert.equal(
    evaluateDeviceRegistrationNeed({ uid: null, regState: null }).shouldAttempt,
    false
  );

  // Initial sign-in triggers registration
  assert.deepEqual(
    evaluateDeviceRegistrationNeed({
      uid: 'u1',
      regState: { uid: 'u1', status: 'idle', inFlight: false, lastAttemptAtMs: 0 },
      nowMs: baseNow,
    }),
    { shouldAttempt: true, reason: 'initial' }
  );

  // Concurrent in-flight request is blocked
  assert.deepEqual(
    evaluateDeviceRegistrationNeed({
      uid: 'u1',
      regState: { uid: 'u1', status: 'idle', inFlight: true, lastAttemptAtMs: baseNow },
      nowMs: baseNow + 100,
    }),
    { shouldAttempt: false, reason: 'in-flight' }
  );

  // Already registered device skips redundant foreground calls
  assert.deepEqual(
    evaluateDeviceRegistrationNeed({
      uid: 'u1',
      regState: {
        uid: 'u1',
        status: 'registered',
        registeredToken: 'tok_a',
        inFlight: false,
        lastAttemptAtMs: baseNow,
      },
      nowMs: baseNow + 60_000,
    }),
    { shouldAttempt: false, reason: 'already-registered' }
  );

  // Same refreshed token is ignored; rotated token triggers re-registration
  assert.deepEqual(
    evaluateDeviceRegistrationNeed({
      uid: 'u1',
      regState: {
        uid: 'u1',
        status: 'registered',
        registeredToken: 'tok_a',
        inFlight: false,
        lastAttemptAtMs: baseNow,
      },
      overrideToken: 'tok_a',
      nowMs: baseNow + 1000,
    }),
    { shouldAttempt: false, reason: 'token-unchanged' }
  );
  assert.deepEqual(
    evaluateDeviceRegistrationNeed({
      uid: 'u1',
      regState: {
        uid: 'u1',
        status: 'registered',
        registeredToken: 'tok_a',
        inFlight: false,
        lastAttemptAtMs: baseNow,
      },
      overrideToken: 'tok_b',
      nowMs: baseNow + 1000,
    }),
    { shouldAttempt: true, reason: 'token-refresh' }
  );

  // Cooldown prevents tight retry loops, then retries cleanly after cooldown
  const failedState = {
    uid: 'u1',
    status: 'failed',
    inFlight: false,
    lastAttemptAtMs: baseNow,
  };
  assert.deepEqual(
    evaluateDeviceRegistrationNeed({
      uid: 'u1',
      regState: failedState,
      nowMs: baseNow + 3000,
    }),
    { shouldAttempt: false, reason: 'cooldown' }
  );
  assert.deepEqual(
    evaluateDeviceRegistrationNeed({
      uid: 'u1',
      regState: failedState,
      nowMs: baseNow + 9000,
    }),
    { shouldAttempt: true, reason: 'retry-after-failure' }
  );

  // Bounded backoff delays
  assert.equal(getDeviceRetryDelayMs(0), 10000);
  assert.equal(getDeviceRetryDelayMs(1), 25000);
  assert.equal(getDeviceRetryDelayMs(2), null);
});

test('getTimestampMs and formatElapsedClock handle Firestore, ISO, and invalid inputs safely', () => {
  const createdMs = 1_770_000_000_000;
  assert.equal(getTimestampMs({ toMillis: () => createdMs }), createdMs);
  assert.equal(getTimestampMs({ seconds: 1_770_000_000, nanoseconds: 0 }), createdMs);
  assert.equal(getTimestampMs(createdMs), createdMs);
  assert.equal(getTimestampMs(null), null);
  assert.equal(getTimestampMs(undefined), null);
  assert.equal(getTimestampMs(0), null);
  assert.equal(getTimestampMs(Number.NaN), null);

  assert.equal(formatElapsedClock(0), '00:00');
  assert.equal(formatElapsedClock(9), '00:09');
  assert.equal(formatElapsedClock(65), '01:05');
  assert.equal(formatElapsedClock(120), '02:00');
  assert.equal(formatElapsedClock(-12), '00:00');
  assert.equal(formatElapsedClock(Number.NaN), '00:00');
  assert.equal(formatElapsedClock(undefined), '00:00');
});

test('buildIncomingTouchViewState renders active incoming session, optional data, rhythms, themes, STOP, and hydration', () => {
  const baseStartMs = 1_770_000_000_000;
  const rhythmOptions = [
    { id: 'steady', label: 'Steady' },
    { id: 'pulse', label: 'Pulse' },
    { id: 'double-beat', label: 'Double Beat' },
    { id: 'rapid', label: 'Rapid' },
  ];

  // 1. Valid active session
  const validView = buildIncomingTouchViewState({
    session: {
      id: 'sess-valid',
      senderUid: 'u1',
      senderDisplayName: 'Alex Rivera',
      senderIdentityVisible: true,
      rhythmId: 'double-beat',
      customMessage: 'Thinking of you',
      stickerLabel: 'Coastal Wave',
      createdAt: { toMillis: () => baseStartMs },
    },
    themeId: 'coastal',
    senderUsername: '@alex_r',
    vibrationEnabled: true,
    clockOffsetMs: 500,
    nowMs: baseStartMs + 42_000,
    rhythmOptions,
  });
  assert.equal(validView.themeId, 'coastal');
  assert.equal(validView.rhythmLabel, 'Double Beat');
  assert.equal(validView.elapsedSec, 42);
  assert.equal(validView.elapsedLabel, '00:42');
  assert.equal(validView.isPrivateSender, false);
  assert.equal(validView.senderDisplayName, 'Alex Rivera');
  assert.equal(validView.cleanHandle, '@alex_r');
  assert.equal(validView.customMessage, 'Thinking of you');
  assert.equal(validView.stickerLabel, 'Coastal Wave');

  // 2. Missing optional sender and sticker info + legacy theme coercion + privacy masking
  const minimalView = buildIncomingTouchViewState({
    session: {
      id: 'sess-minimal',
      rhythmId: 'pulse',
      createdAt: null,
    },
    themeId: 'sunset',
    senderUsername: '',
    vibrationEnabled: false,
    nowMs: baseStartMs + 10_000,
    rhythmOptions,
  });
  assert.equal(minimalView.themeId, 'coastal');
  assert.equal(minimalView.rhythmLabel, 'Pulse');
  assert.equal(minimalView.elapsedLabel, '00:00');
  assert.equal(minimalView.senderDisplayName, 'JoDe Friend');
  assert.equal(minimalView.cleanHandle, '');
  assert.equal(minimalView.customMessage, 'You received a touch!');
  assert.equal(minimalView.stickerLabel, null);
  assert.equal(minimalView.vibrationEnabled, false);

  const privateView = buildIncomingTouchViewState({
    session: {
      id: 'sess-private',
      senderDisplayName: 'Alex Rivera',
      senderIdentityVisible: false,
      rhythmId: 'rapid',
      createdAt: baseStartMs,
    },
    themeId: 'ocean',
    senderUsername: 'alex_r',
    nowMs: baseStartMs + 150_000,
    rhythmOptions,
  });
  assert.equal(privateView.themeId, 'coastal');
  assert.equal(privateView.isPrivateSender, true);
  assert.equal(privateView.senderDisplayName, 'Private Touch');
  assert.equal(privateView.cleanHandle, '');
  assert.equal(privateView.rhythmLabel, 'Rapid');
  assert.equal(privateView.elapsedSec, 120);
  assert.equal(privateView.elapsedLabel, '02:00');

  // 3. Unknown or missing rhythm safely falls back to Steady
  const fallbackRhythmView = buildIncomingTouchViewState({
    session: { id: 'sess-rhythm', rhythmId: 'custom-unknown' },
    rhythmOptions,
  });
  assert.equal(fallbackRhythmView.rhythmLabel, 'Steady');

  // 4. Launch session hydration flows cleanly into IncomingTouchViewState
  const hydratedNativeSession = {
    sessionId: 'sess-hydrated',
    senderUid: 'u1',
    rhythmId: 'steady',
    intensityId: 'medium',
    senderIdentityVisible: true,
    senderDisplayName: 'Alex Rivera',
    customMessage: 'You received a touch!',
    expiresAtMs: baseStartMs + SESSION_SAFETY_TIMEOUT_MS,
  };
  const resolvedIncoming = resolveActiveIncomingExperience({
    firestoreIncomingSession: null,
    nativeActiveSession: hydratedNativeSession,
    touchSessions: [],
    locallyEndedSessions: {},
    nowMs: baseStartMs + 5000,
    clockOffsetMs: 0,
  });
  assert.equal(resolvedIncoming?.sessionId, 'sess-hydrated');
  assert.equal(resolvedIncoming?.isNativeHydrated, true);
  const hydratedView = buildIncomingTouchViewState({
    session: resolvedIncoming,
    themeId: 'coastal',
    nowMs: baseStartMs + 5000,
    rhythmOptions,
  });
  assert.equal(hydratedView.themeId, 'coastal');
  assert.equal(hydratedView.rhythmLabel, 'Steady');
  assert.equal(hydratedView.elapsedLabel, '00:05');

  // 5. STOP clears active incoming experience and produces confirmation for returning Home
  const afterStopIncoming = resolveActiveIncomingExperience({
    firestoreIncomingSession: {
      ...resolvedIncoming,
      status: 'active',
    },
    nativeActiveSession: hydratedNativeSession,
    touchSessions: [{ sessionId: 'sess-hydrated', status: 'active' }],
    locallyEndedSessions: { 'sess-hydrated': baseStartMs + 6000 },
    nowMs: baseStartMs + 6000,
    clockOffsetMs: 0,
  });
  assert.equal(afterStopIncoming, null);
  assert.equal(
    getStopConfirmationNotice({ stoppedByRole: 'receiver', actorRole: 'receiver' }),
    'Stopped by you'
  );
});

test('homeViewRules selects up to 4 real friends cleanly without fabricating online status', () => {
  assert.equal(getProfileInitials('Alex Rivera', 'alex_r'), 'AR');
  assert.equal(getProfileInitials('Maya', 'maya_j'), 'M');
  assert.equal(getProfileInitials('', '@sunny_99'), 'S');
  assert.equal(getProfileInitials('', ''), 'J');

  const friends = [
    { uid: 'u1', displayName: 'Alex Rivera', joDeId: 'alex_r' },
    { uid: 'u2', displayName: 'Maya Chen', joDeId: 'maya_c' },
    { uid: 'u3', displayName: 'Liam Patel', joDeId: 'liam_p' },
    { uid: 'u4', displayName: 'Noah Brooks', joDeId: 'noah_b' },
    { uid: 'u5', displayName: 'Zoe Kim', joDeId: 'zoe_k' },
  ];

  // Prioritizes selected friend #5 inside the 4-friend Home cap
  const preview = selectHomePreviewFriends(friends, [friends[4]], MAX_HOME_FRIENDS);
  assert.equal(preview.visibleFriends.length, 4);
  assert.equal(preview.visibleFriends[0].uid, 'u5');
  assert.equal(preview.totalCount, 5);
  assert.equal(preview.selectedCount, 1);
  assert.equal(preview.hiddenCount, 1);
  assert.equal(formatHomeFriendsSummary(preview), '1 selected');

  const unselected = selectHomePreviewFriends(friends, [], MAX_HOME_FRIENDS);
  assert.equal(unselected.selectedCount, 0);
  assert.equal(formatHomeFriendsSummary(unselected), '5 friends');

  const empty = selectHomePreviewFriends([], []);
  assert.deepEqual(empty, {
    visibleFriends: [],
    totalCount: 0,
    selectedCount: 0,
    hiddenCount: 0,
  });
  assert.equal(formatHomeFriendsSummary(empty), 'No friends yet');
});

test('resolveBackdropMode always resolves to Coastal Neutral and keeps animations disabled', () => {
  assert.deepEqual(
    resolveBackdropMode({
      themeId: 'coastal',
      useHomePhoto: false,
      animate: true,
      isVisible: true,
      appState: 'active',
      reduceMotionEnabled: false,
    }),
    { mode: 'coastal', shouldAnimate: false }
  );

  // Even stale legacy inputs resolve safely to static Coastal Neutral
  assert.deepEqual(
    resolveBackdropMode({
      themeId: 'ocean',
      useHomePhoto: true,
      animate: true,
      isVisible: true,
      appState: 'active',
      reduceMotionEnabled: false,
    }),
    { mode: 'coastal', shouldAnimate: false }
  );
  assert.deepEqual(
    resolveBackdropMode({
      themeId: 'sunset',
      useHomePhoto: true,
      animate: true,
      isVisible: true,
      appState: 'active',
      reduceMotionEnabled: false,
    }),
    { mode: 'coastal', shouldAnimate: false }
  );
});

test('buildSenderDiagnosticSummary computes monotonic timings, preserves Not measurable gaps, and never equates FCM API acceptance with receiver delivery', () => {
  assert.equal(computeDurationMs(1000.4, 1452.9), 453);
  assert.equal(computeDurationMs(1000, null), null);
  assert.equal(computeUtcDeltaMs(1_770_000_000_000, 1_770_000_001_250), 1250);
  assert.equal(computeUtcDeltaMs(0, 1_770_000_001_250), null);
  assert.equal(formatDiagnosticMs(42), '42 ms');
  assert.equal(formatDiagnosticMs(null), 'Not measurable');

  const summary = buildSenderDiagnosticSummary({
    sessionId: 'sess_diag_101',
    tapUtcMs: 1_770_000_000_000,
    tapMonoMs: 5000,
    tokenStartMonoMs: 5005,
    tokenEndMonoMs: 5030,
    httpStartMonoMs: 5031,
    httpEndMonoMs: 5981,
    responseUtcMs: 1_770_000_000_985,
    responseMonoMs: 5985,
    workerDiagnostics: {
      requestReceivedUtcMs: 1_770_000_000_420,
      fcmDispatchedUtcMs: 1_770_000_000_820,
      durationsMs: {
        authMs: 8,
        prechecksMs: 120,
        lockReadMs: 45,
        firestoreCommitMs: 95,
        fcmOauthMs: 2,
        fcmLookupMs: 38,
        fcmSendMs: 105,
        workerTotalMs: 420,
      },
    },
    receiverAckUtcMs: 1_770_000_004_200,
    receiverAckMonoMs: 9200,
  });

  assert.equal(summary.metrics.firebaseTokenMs, 25);
  assert.equal(summary.metrics.workerHttpDurationMs, 950);
  assert.equal(summary.metrics.senderToWorkerNetworkOverheadMs, 530);
  assert.equal(summary.metrics.workerTotalMs, 420);
  assert.equal(summary.metrics.tapToResponseMs, 985);
  assert.equal(summary.metrics.tapToReceiverAckMs, 4200);
  assert.match(summary.formattedText, /FCM delivery to receiver: Not measurable from sender/);
  assert.match(summary.formattedText, /Subject to clock skew/i);

  const partial = buildSenderDiagnosticSummary({ sessionId: 'sess_partial' });
  assert.equal(partial.metrics.firebaseTokenMs, null);
  assert.equal(partial.metrics.tapToReceiverAckMs, null);
  assert.match(partial.formattedText, /Firebase token retrieval \(monotonic\): Not measurable/);
  assert.match(partial.formattedText, /Worker total processing time: Not measurable/);
});

test('floating overlay permission rules represent enabled, not_enabled, and unavailable states safely', () => {
  assert.equal(FLOATING_OVERLAY_COPY.title, 'Floating Incoming Touch');
  assert.match(FLOATING_OVERLAY_COPY.description, /over other apps/i);

  const webUnavailable = normalizeOverlayCapabilityState(null, {
    platformOs: 'web',
    nativeModuleAvailable: false,
  });
  assert.equal(webUnavailable.state, OVERLAY_PERMISSION_STATES.UNAVAILABLE);
  assert.equal(webUnavailable.stateLabel, 'Not supported');
  assert.deepEqual(resolveOverlayActionBehavior(webUnavailable), {
    action: 'none',
    requiresOsSettings: false,
  });

  const lowRamUnavailable = normalizeOverlayCapabilityState(
    {
      supported: false,
      canDrawOverlays: false,
      featureEnabled: true,
      isLowRamDevice: true,
      androidApiLevel: 34,
      reason: 'low-ram-device-unsupported',
    },
    { platformOs: 'android', nativeModuleAvailable: true }
  );
  assert.equal(lowRamUnavailable.state, OVERLAY_PERMISSION_STATES.UNAVAILABLE);
  assert.match(lowRamUnavailable.detailText, /low-RAM/i);

  const osDenied = normalizeOverlayCapabilityState(
    {
      supported: true,
      canDrawOverlays: false,
      featureEnabled: true,
      androidApiLevel: 34,
      settingsIntentAvailable: true,
    },
    { platformOs: 'android', nativeModuleAvailable: true }
  );
  assert.equal(osDenied.state, OVERLAY_PERMISSION_STATES.NOT_ENABLED);
  assert.equal(osDenied.stateLabel, 'Not enabled');
  assert.deepEqual(resolveOverlayActionBehavior(osDenied), {
    action: 'explain_then_open_settings',
    requiresOsSettings: true,
  });

  const osGrantedButDisabledInApp = normalizeOverlayCapabilityState(
    {
      supported: true,
      canDrawOverlays: true,
      featureEnabled: false,
      androidApiLevel: 34,
      settingsIntentAvailable: true,
    },
    { platformOs: 'android', nativeModuleAvailable: true }
  );
  assert.equal(osGrantedButDisabledInApp.state, OVERLAY_PERMISSION_STATES.NOT_ENABLED);
  assert.deepEqual(resolveOverlayActionBehavior(osGrantedButDisabledInApp), {
    action: 'enable_in_app',
    requiresOsSettings: false,
  });

  const fullyEnabled = normalizeOverlayCapabilityState(
    {
      supported: true,
      canDrawOverlays: true,
      featureEnabled: true,
      androidApiLevel: 34,
      settingsIntentAvailable: true,
    },
    { platformOs: 'android', nativeModuleAvailable: true }
  );
  assert.equal(fullyEnabled.state, OVERLAY_PERMISSION_STATES.ENABLED);
  assert.equal(fullyEnabled.stateLabel, 'Enabled');
  assert.deepEqual(resolveOverlayActionBehavior(fullyEnabled), {
    action: 'disable_in_app',
    requiresOsSettings: false,
  });
});
