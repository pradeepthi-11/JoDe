import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from '../../firebase';
import { getWorkerBaseUrl } from '../constants/appConfig';
import { updateUserDisplayName } from './joDeIdService';
import {
  buildParticipantIds,
  buildSenderDiagnosticSummary,
  computeClockOffsetMs,
  executeWorkerFetch,
  getMonotonicNowMs,
  MAX_SESSION_RECIPIENTS,
  SESSION_SAFETY_TIMEOUT_MS,
  VALID_INTENSITY_IDS,
  VALID_RHYTHM_IDS,
  WORKER_REQUEST_TIMEOUT_MS,
} from '../utils/sessionRules';
import {
  startContinuousVibration,
  stopContinuousVibration,
} from './vibrationService';

export { SESSION_SAFETY_TIMEOUT_MS };

const MAX_SENDER_TRACES = 20;
const senderDiagnosticTraces = new Map();

function saveSenderDiagnosticTrace(sessionId, patch) {
  try {
    if (!sessionId) return null;
    const prev = senderDiagnosticTraces.get(sessionId) || { sessionId };
    const next = { ...prev, ...patch, sessionId };
    senderDiagnosticTraces.set(sessionId, next);
    if (senderDiagnosticTraces.size > MAX_SENDER_TRACES) {
      const oldestKey = senderDiagnosticTraces.keys().next().value;
      if (oldestKey) senderDiagnosticTraces.delete(oldestKey);
    }
    return buildSenderDiagnosticSummary(next);
  } catch {
    return null;
  }
}

export function recordSenderActivationAck({
  sessionId,
  observedUtcMs = Date.now(),
  observedMonoMs = getMonotonicNowMs(),
} = {}) {
  try {
    if (!sessionId) return null;
    const existing = senderDiagnosticTraces.get(sessionId);
    if (!existing || typeof existing.receiverAckMonoMs === 'number') {
      return existing ? buildSenderDiagnosticSummary(existing) : null;
    }
    const summary = saveSenderDiagnosticTrace(sessionId, {
      receiverAckUtcMs: observedUtcMs,
      receiverAckMonoMs: observedMonoMs,
    });
    if (summary) {
      console.info(summary.formattedText);
    }
    return summary;
  } catch {
    return null;
  }
}

export function getLatestSenderSessionDiagnostics(sessionId = null) {
  try {
    if (sessionId && senderDiagnosticTraces.has(sessionId)) {
      return buildSenderDiagnosticSummary(senderDiagnosticTraces.get(sessionId));
    }
    const keys = Array.from(senderDiagnosticTraces.keys());
    const lastKey = keys[keys.length - 1];
    return lastKey
      ? buildSenderDiagnosticSummary(senderDiagnosticTraces.get(lastKey))
      : null;
  } catch {
    return null;
  }
}

function createSessionError(message, reason) {
  const err = new Error(message);
  err.isSessionError = true;
  err.reason = reason;
  return err;
}

async function callWorkerSessionApi(
  workerBaseUrl,
  method,
  path,
  body,
  options = {}
) {
  const {
    expectedUid = null,
    signal = undefined,
    timeoutMs = WORKER_REQUEST_TIMEOUT_MS,
    onTimings = null,
  } = options || {};
  if (signal?.aborted) {
    throw createSessionError('Session request was cancelled.', 'request-aborted');
  }
  const currentUser = auth.currentUser;
  if (!currentUser || (expectedUid && currentUser.uid !== expectedUid)) {
    throw createSessionError(
      'Please sign in before syncing touch sessions.',
      'unauthenticated'
    );
  }
  const tokenStartMonoMs = getMonotonicNowMs();
  const idToken = await currentUser.getIdToken();
  const tokenEndMonoMs = getMonotonicNowMs();
  const httpStartMonoMs = getMonotonicNowMs();
  const payload = await executeWorkerFetch({
    url: `${workerBaseUrl}${path}`,
    method,
    idToken,
    body,
    timeoutMs,
    signal,
    verifyBeforeDispatch: () => {
      const liveUid = auth.currentUser?.uid || null;
      return Boolean(liveUid) && (!expectedUid || liveUid === expectedUid);
    },
  });
  const httpEndMonoMs = getMonotonicNowMs();
  if (typeof onTimings === 'function') {
    try {
      onTimings({
        tokenStartMonoMs,
        tokenEndMonoMs,
        httpStartMonoMs,
        httpEndMonoMs,
      });
    } catch {
      // Never allow diagnostic capture to interrupt session responses
    }
  }
  return payload;
}

export function mapSessionError(error) {
  if (error?.isSessionError) {
    return error.message;
  }
  if (error?.name === 'AbortError') {
    return 'Request timed out while waiting for the server. Please try again.';
  }
  const code = error?.code || '';
  switch (code) {
    case 'permission-denied':
      return 'Permission denied by Firestore security rules. Make sure your updated firestore.rules are published and recipients are accepted friends.';
    case 'unavailable':
    case 'network-request-failed':
    case 'deadline-exceeded':
      return 'Unable to reach Firestore right now. Check your internet connection and try again.';
    case 'unauthenticated':
      return 'Please sign in before starting a touch session.';
    default:
      return error?.message || 'Unable to sync touch session right now.';
  }
}

/**
 * Subscribes once to all touchSessions where currentUid is a participant
 * (either sender or one of receiverUids).
 */
export function subscribeToTouchSessions(currentUid, onData, onError) {
  if (!currentUid) {
    onData([]);
    return () => {};
  }

  const q = query(
    collection(db, 'touchSessions'),
    where('participantIds', 'array-contains', currentUid)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        ...docSnap.data(),
      }));
      onData(items);
    },
    (error) => {
      if (auth.currentUser?.uid !== currentUid) return;
      if (onError) onError(error);
    }
  );
}

/**
 * Forces a fresh server read of all touchSessions involving currentUid.
 */
export async function fetchTouchSessionsSnapshot(currentUid) {
  if (!currentUid) return [];
  const q = query(
    collection(db, 'touchSessions'),
    where('participantIds', 'array-contains', currentUid)
  );
  const snapshot = await getDocsFromServer(q);
  return snapshot.docs.map((docSnap) => ({
    id: docSnap.id,
    ...docSnap.data(),
  }));
}

/**
 * SENDER ONLY: Creates a remote Continuous Wave session document in Firestore.
 * NEVER triggers local continuous vibration on the sender's device.
 */
export async function createRemoteWaveSession({
  senderUid,
  senderDisplayName,
  senderIdentityVisible = true,
  customMessage = 'You received a touch!',
  receiverUids = [],
  rhythmId = 'steady',
  intensityId = 'medium',
  signal = undefined,
  timeoutMs = WORKER_REQUEST_TIMEOUT_MS,
  diagnosticContext = null,
}) {
  const tapUtcMs =
    typeof diagnosticContext?.tapUtcMs === 'number'
      ? diagnosticContext.tapUtcMs
      : Date.now();
  const tapMonoMs =
    typeof diagnosticContext?.tapMonoMs === 'number'
      ? diagnosticContext.tapMonoMs
      : getMonotonicNowMs();
  if (signal?.aborted) {
    throw createSessionError('Session request was cancelled.', 'request-aborted');
  }
  const activeUid = senderUid || auth.currentUser?.uid || null;
  if (!activeUid || !auth.currentUser || auth.currentUser.uid !== activeUid) {
    throw createSessionError(
      'Please sign in before sending a touch.',
      'unauthenticated'
    );
  }

  const { receiverUids: normalizedReceivers, participantIds } =
    buildParticipantIds(activeUid, receiverUids);

  if (normalizedReceivers.length === 0) {
    throw createSessionError(
      'Select at least 1 accepted friend before pressing IRRITATE.',
      'no-recipients'
    );
  }
  if (normalizedReceivers.length > MAX_SESSION_RECIPIENTS) {
    throw createSessionError(
      `Select up to ${MAX_SESSION_RECIPIENTS} friends per session.`,
      'too-many-recipients'
    );
  }

  const safeRhythmId = VALID_RHYTHM_IDS.includes(rhythmId)
    ? rhythmId
    : 'steady';
  const safeIntensityId = VALID_INTENSITY_IDS.includes(intensityId)
    ? intensityId
    : 'medium';
  const safeMessage =
    String(customMessage || '').trim().slice(0, 140) || 'You received a touch!';
  const visible = Boolean(senderIdentityVisible);

  const workerUrl = getWorkerBaseUrl();
  if (workerUrl && auth.currentUser?.uid === activeUid) {
    let apiTimings = null;
    const res = await callWorkerSessionApi(
      workerUrl,
      'POST',
      '/v1/sessions',
      {
        receiverUids: normalizedReceivers,
        rhythmId: safeRhythmId,
        intensityId: safeIntensityId,
        senderIdentityVisible: visible,
        senderDisplayName: visible
          ? String(senderDisplayName || '').trim() || 'JoDe Friend'
          : undefined,
        customMessage: safeMessage,
      },
      {
        expectedUid: activeUid,
        signal,
        timeoutMs,
        onTimings: (timings) => {
          apiTimings = timings;
        },
      }
    );
    try {
      const responseUtcMs = Date.now();
      const responseMonoMs = getMonotonicNowMs();
      const summary = saveSenderDiagnosticTrace(res.session?.sessionId, {
        tapUtcMs,
        tapMonoMs,
        ...(apiTimings || {}),
        responseUtcMs,
        responseMonoMs,
        workerDiagnostics: res.diagnostics || null,
      });
      if (summary) {
        console.info(summary.formattedText);
      }
    } catch {
      // Never allow diagnostic formatting to interrupt session creation
    }
    return res.session;
  }

  const safeSenderName = visible
    ? String(senderDisplayName || '').trim() || 'JoDe Friend'
    : 'Private Touch';

  const randomSuffix = Math.random().toString(36).slice(2, 8);
  const sessionId = `sess_${activeUid.slice(0, 8)}_${Date.now()}_${randomSuffix}`;
  const sessionRef = doc(db, 'touchSessions', sessionId);

  const payload = {
    sessionId,
    senderUid: activeUid,
    senderDisplayName: safeSenderName,
    senderIdentityVisible: visible,
    customMessage: safeMessage,
    receiverUids: normalizedReceivers,
    participantIds,
    activeReceiverUids: [],
    rhythmId: safeRhythmId,
    intensityId: safeIntensityId,
    mode: 'continuous',
    status: 'waiting',
    stoppedByUid: null,
    stoppedByRole: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(sessionRef, payload);

  return {
    ...payload,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

/**
 * SENDER ONLY: Updates rhythm or intensity of an active/waiting remote session.
 * NEVER triggers local vibration on the sender's device.
 */
export async function updateRemoteWaveRhythm({
  sessionId,
  senderUid,
  rhythmId,
  intensityId,
}) {
  const activeUid = senderUid || auth.currentUser?.uid || null;
  if (!activeUid || !sessionId) {
    throw createSessionError('Missing active session.', 'invalid-session');
  }

  const workerUrl = getWorkerBaseUrl();
  if (workerUrl && auth.currentUser?.uid === activeUid) {
    const res = await callWorkerSessionApi(
      workerUrl,
      'PATCH',
      `/v1/sessions/${encodeURIComponent(sessionId)}/rhythm`,
      {
        rhythmId,
        intensityId,
      }
    );
    return res.session;
  }

  return runTransaction(db, async (transaction) => {
    const sessionRef = doc(db, 'touchSessions', sessionId);
    const snap = await transaction.get(sessionRef);
    if (!snap.exists()) {
      throw createSessionError('Touch session not found.', 'not-found');
    }
    const data = snap.data();
    if (data.senderUid !== activeUid) {
      throw createSessionError(
        'Only the sender can change the session rhythm.',
        'not-sender'
      );
    }
    if (data.status === 'ended') {
      return { alreadyEnded: true, status: 'ended' };
    }

    const nextRhythm = VALID_RHYTHM_IDS.includes(rhythmId)
      ? rhythmId
      : data.rhythmId;
    const nextIntensity = VALID_INTENSITY_IDS.includes(intensityId)
      ? intensityId
      : data.intensityId;

    transaction.update(sessionRef, {
      rhythmId: nextRhythm,
      intensityId: nextIntensity,
      updatedAt: serverTimestamp(),
    });

    return {
      alreadyEnded: false,
      rhythmId: nextRhythm,
      intensityId: nextIntensity,
    };
  });
}

/**
 * RECEIVER ONLY: Marks a waiting/active incoming session as active once local
 * receiver vibration starts so the sender sees "Connected • Active".
 */
export async function acknowledgeRemoteWaveSession({ sessionId, receiverUid }) {
  const activeUid = receiverUid || auth.currentUser?.uid || null;
  if (!activeUid || !sessionId) return { ok: false };

  const workerUrl = getWorkerBaseUrl();
  if (workerUrl && auth.currentUser?.uid === activeUid) {
    return callWorkerSessionApi(
      workerUrl,
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/activate`,
      {}
    );
  }

  return runTransaction(db, async (transaction) => {
    const sessionRef = doc(db, 'touchSessions', sessionId);
    const snap = await transaction.get(sessionRef);
    if (!snap.exists()) {
      return { ok: false, reason: 'not-found' };
    }

    const data = snap.data();
    if (data.status === 'ended') {
      return { ok: false, alreadyEnded: true };
    }
    if (!Array.isArray(data.receiverUids) || !data.receiverUids.includes(activeUid)) {
      return { ok: false, reason: 'not-receiver' };
    }

    const prevActive = Array.isArray(data.activeReceiverUids)
      ? data.activeReceiverUids
      : [];
    if (data.status === 'active' && prevActive.includes(activeUid)) {
      return { ok: true, alreadyActive: true };
    }

    const nextActive = prevActive.includes(activeUid)
      ? prevActive
      : [...prevActive, activeUid];

    transaction.update(sessionRef, {
      status: 'active',
      activeReceiverUids: nextActive,
      updatedAt: serverTimestamp(),
    });

    return { ok: true, status: 'active' };
  });
}

/**
 * Ends an active or waiting remote session cleanly from either sender or receiver.
 */
export async function stopRemoteWaveSession({
  sessionId,
  actorUid,
  stoppedByRole = 'sender',
}) {
  const activeUid = actorUid || auth.currentUser?.uid || null;
  if (!activeUid || !sessionId) {
    return { alreadyEnded: true };
  }

  const workerUrl = getWorkerBaseUrl();
  if (workerUrl && auth.currentUser?.uid === activeUid) {
    return callWorkerSessionApi(
      workerUrl,
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/stop`,
      { stoppedByRole }
    );
  }

  return runTransaction(db, async (transaction) => {
    const sessionRef = doc(db, 'touchSessions', sessionId);
    const snap = await transaction.get(sessionRef);
    if (!snap.exists()) {
      return { alreadyEnded: true };
    }

    const data = snap.data();
    if (data.status === 'ended') {
      return { alreadyEnded: true };
    }

    const isSender = data.senderUid === activeUid;
    const isReceiver =
      Array.isArray(data.receiverUids) && data.receiverUids.includes(activeUid);
    if (!isSender && !isReceiver) {
      throw createSessionError(
        'Not authorized to stop this touch session.',
        'not-participant'
      );
    }

    const safeRole = isSender
      ? ['sender', 'timeout', 'system'].includes(stoppedByRole)
        ? stoppedByRole
        : 'sender'
      : ['receiver', 'timeout', 'system'].includes(stoppedByRole)
        ? stoppedByRole
        : 'receiver';

    transaction.update(sessionRef, {
      status: 'ended',
      stoppedByUid: activeUid,
      stoppedByRole: safeRole,
      updatedAt: serverTimestamp(),
    });

    return { alreadyEnded: false, status: 'ended', stoppedByRole: safeRole };
  });
}

/**
 * Isolated local-only vibration preview helpers for explicit test/preview UI.
 * Never invoked by remote sender flows.
 */
export function createIdleSessionState() {
  return {
    sessionId: null,
    status: 'idle',
    role: 'preview',
    rhythm: null,
    endedBy: null,
    endedReason: null,
    startedAt: null,
  };
}

export function startLocalWavePreview({ currentSession, rhythm, intensityId = 'medium' }) {
  if (currentSession?.status === 'active') {
    return {
      ok: false,
      session: currentSession,
      message: 'Local preview is already running.',
    };
  }

  const vibResult = startContinuousVibration(rhythm, intensityId);
  if (!vibResult.ok) {
    return {
      ok: false,
      session: currentSession || createIdleSessionState(),
      message: vibResult.message,
    };
  }

  return {
    ok: true,
    message: `Local "${rhythm.label}" preview running on this phone only`,
    session: {
      sessionId: `preview_${Date.now()}`,
      status: 'active',
      role: 'preview',
      rhythm,
      endedBy: null,
      endedReason: null,
      startedAt: Date.now(),
    },
  };
}

export function switchLocalPreviewRhythm({ currentSession, rhythm, intensityId = 'medium' }) {
  if (!currentSession || currentSession.status !== 'active') {
    return { ok: false, session: currentSession, message: 'No active preview.' };
  }
  const vibResult = startContinuousVibration(rhythm, intensityId);
  if (!vibResult.ok) {
    stopContinuousVibration();
    return {
      ok: false,
      session: { ...currentSession, status: 'ended', endedBy: 'system', endedReason: vibResult.message },
      message: vibResult.message,
    };
  }
  return {
    ok: true,
    message: `Local "${rhythm.label}" preview running`,
    session: { ...currentSession, rhythm },
  };
}

export function stopLocalWavePreview({ currentSession, reason = 'Local preview stopped' }) {
  stopContinuousVibration();
  return {
    ok: true,
    message: reason,
    session: {
      ...(currentSession || createIdleSessionState()),
      status: 'ended',
      endedBy: 'preview',
      endedReason: reason,
    },
  };
}

/**
 * Measures signed Firestore server clock offset (serverMs - localMs) via an
 * authorized displayName no-op transaction + server read when a fast local clock
 * would otherwise reject valid incoming sessions as stale.
 */
export async function measureServerClockOffset(user, displayName) {
  const trimmedName = String(displayName || '').trim();
  if (!user?.uid || !trimmedName) {
    return null;
  }
  const t0 = Date.now();
  await updateUserDisplayName(user, trimmedName);
  const userSnap = await getDocFromServer(doc(db, 'users', user.uid));
  const t1 = Date.now();
  if (!userSnap.exists()) {
    return null;
  }
  const midpointLocalMs = Math.round((t0 + t1) / 2);
  return computeClockOffsetMs(userSnap.data()?.updatedAt, midpointLocalMs);
}
