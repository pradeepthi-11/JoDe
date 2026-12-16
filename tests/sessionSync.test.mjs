import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildParticipantIds,
  canAcknowledgeIncomingVibration,
  canStartNewOutgoingSession,
  computeClockOffsetMs,
  decideNativeStopSessionId,
  executeWorkerFetch,
  getReceiverVibrationKey,
  getSenderConnectionState,
  invalidateRequestLifecycle,
  isRemoteSessionStale,
  MAX_SESSION_RECIPIENTS,
  needsServerClockCalibration,
  runWithInFlightMutex,
  selectRelevantTouchSessions,
  SESSION_SAFETY_TIMEOUT_MS,
  shouldTriggerNativeForegroundStart,
  WORKER_REQUEST_TIMEOUT_MS,
} from '../src/utils/sessionRules.js';
import { buildPairId } from '../src/utils/friendRules.js';
import {
  DEFAULT_BACKEND_URL,
  getWorkerBaseUrl,
  isWorkerPushConfigured,
} from '../src/constants/appConfig.js';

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
