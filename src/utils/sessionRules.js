import { toMillis } from './joDeIdRules.js';

export const MAX_SESSION_RECIPIENTS = 8;
export const SESSION_SAFETY_TIMEOUT_MS = 120000;
export const VALID_RHYTHM_IDS = ['steady', 'pulse', 'double-beat', 'rapid'];
export const VALID_INTENSITY_IDS = ['light', 'medium', 'heavy', 'soft', 'rigid'];

/**
 * Computes signed offset (serverMs - localNowMs) so future staleness checks
 * evaluate against estimated Firestore server time even when the device clock is skewed.
 */
export function computeClockOffsetMs(
  serverTimestampValue,
  localNowMs = Date.now()
) {
  const serverMs = toMillis(serverTimestampValue);
  if (typeof serverMs !== 'number' || !Number.isFinite(localNowMs)) {
    return null;
  }
  return serverMs - localNowMs;
}

export function isRemoteSessionStale(
  session,
  nowMs = Date.now(),
  timeoutMs = SESSION_SAFETY_TIMEOUT_MS,
  clockOffsetMs = 0
) {
  if (!session) return true;
  const createdMs = toMillis(session.createdAt);
  const updatedMs = toMillis(session.updatedAt);
  const referenceMs = updatedMs || createdMs;
  if (!referenceMs) return false;
  const safeOffsetMs = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  return nowMs + safeOffsetMs - referenceMs > timeoutMs;
}

export function needsServerClockCalibration(
  sessions = [],
  currentUid,
  nowMs = Date.now(),
  serverClockOffsetMs = null
) {
  if (
    typeof serverClockOffsetMs === 'number' ||
    !currentUid ||
    !Array.isArray(sessions)
  ) {
    return false;
  }
  return sessions.some((s) => {
    if (!s || (s.status !== 'waiting' && s.status !== 'active')) return false;
    const isParticipant =
      s.senderUid === currentUid ||
      (Array.isArray(s.receiverUids) && s.receiverUids.includes(currentUid));
    if (!isParticipant) return false;
    return isRemoteSessionStale(s, nowMs, SESSION_SAFETY_TIMEOUT_MS, 0);
  });
}

export function buildParticipantIds(senderUid, receiverUids = []) {
  const uniqueReceivers = Array.from(
    new Set(
      (Array.isArray(receiverUids) ? receiverUids : [])
        .map((uid) => String(uid || '').trim())
        .filter((uid) => uid && uid !== senderUid)
    )
  );
  return {
    receiverUids: uniqueReceivers,
    participantIds: [senderUid, ...uniqueReceivers],
  };
}

/**
 * Selects the newest active/waiting outgoing session (where user is sender)
 * and incoming session (where user is receiver) from a live listener snapshot,
 * ignoring stale or ended sessions.
 */
export function selectRelevantTouchSessions(
  sessions = [],
  currentUid,
  nowMs = Date.now(),
  options = {}
) {
  if (!currentUid || !Array.isArray(sessions)) {
    return {
      outgoingSession: null,
      incomingSession: null,
      lastEndedOutgoing: null,
    };
  }

  const clockOffsetMs =
    typeof options === 'number'
      ? options
      : Number.isFinite(options?.clockOffsetMs)
        ? options.clockOffsetMs
        : 0;

  const byUpdatedDesc = (a, b) => {
    const aRef = toMillis(a.updatedAt) || toMillis(a.createdAt);
    const bRef = toMillis(b.updatedAt) || toMillis(b.createdAt);
    // Unresolved pending serverTimestamp() writes on local cache belong at top
    const aMs = typeof aRef === 'number' ? aRef : Number.MAX_SAFE_INTEGER;
    const bMs = typeof bRef === 'number' ? bRef : Number.MAX_SAFE_INTEGER;
    return bMs - aMs;
  };

  const sorted = [...sessions].sort(byUpdatedDesc);

  const outgoingSession =
    sorted.find(
      (s) =>
        s.senderUid === currentUid &&
        (s.status === 'waiting' || s.status === 'active') &&
        !isRemoteSessionStale(s, nowMs, SESSION_SAFETY_TIMEOUT_MS, clockOffsetMs)
    ) || null;

  const incomingSession =
    sorted.find(
      (s) =>
        Array.isArray(s.receiverUids) &&
        s.receiverUids.includes(currentUid) &&
        (s.status === 'waiting' || s.status === 'active') &&
        !isRemoteSessionStale(s, nowMs, SESSION_SAFETY_TIMEOUT_MS, clockOffsetMs)
    ) || null;

  const lastEndedOutgoing = !outgoingSession
    ? sorted.find((s) => s.senderUid === currentUid && s.status === 'ended') ||
      null
    : null;

  return {
    outgoingSession,
    incomingSession,
    lastEndedOutgoing,
  };
}

export function getSenderConnectionState(session, isConnecting = false) {
  if (isConnecting) {
    return {
      key: 'connecting',
      label: 'Connecting',
      detail: 'Sending session command to Firestore...',
    };
  }
  if (!session) {
    return {
      key: 'idle',
      label: 'Disconnected',
      detail: 'Select accepted friends and press IRRITATE.',
    };
  }
  if (session.status === 'waiting') {
    return {
      key: 'waiting',
      label: 'Waiting for Receiver',
      detail: 'Waiting for recipient device to activate vibration...',
    };
  }
  if (session.status === 'active') {
    const activeCount = Array.isArray(session.activeReceiverUids)
      ? session.activeReceiverUids.length
      : 0;
    return {
      key: 'active',
      label: 'Connected • Active',
      detail:
        activeCount > 1
          ? `${activeCount} recipients vibrating right now`
          : 'Recipient device is vibrating right now',
    };
  }
  if (session.status === 'ended') {
    const stoppedDetail =
      session.stoppedByRole === 'receiver'
        ? 'Stopped or declined by receiver'
        : session.stoppedByRole === 'timeout'
          ? 'Stopped automatically after safety timeout'
          : session.stoppedByRole === 'system'
            ? 'Disconnected when app left foreground'
            : 'Session stopped by sender';
    return {
      key: 'ended',
      label: 'Disconnected',
      detail: stoppedDetail,
    };
  }
  return {
    key: 'idle',
    label: 'Disconnected',
    detail: 'Ready to send a remote touch.',
  };
}

/**
 * Pure deduplication key for receiver vibration playback so unchanged
 * snapshots never restart or duplicate vibration loops.
 */
export function canStartNewOutgoingSession({
  outgoingSession,
  incomingSession,
  nowMs = Date.now(),
  clockOffsetMs = 0,
}) {
  if (
    outgoingSession &&
    (outgoingSession.status === 'waiting' || outgoingSession.status === 'active') &&
    !isRemoteSessionStale(
      outgoingSession,
      nowMs,
      SESSION_SAFETY_TIMEOUT_MS,
      clockOffsetMs
    )
  ) {
    return {
      allowed: false,
      reason: 'Stop your active outgoing session before starting a new one.',
    };
  }
  if (
    incomingSession &&
    (incomingSession.status === 'waiting' || incomingSession.status === 'active') &&
    !isRemoteSessionStale(
      incomingSession,
      nowMs,
      SESSION_SAFETY_TIMEOUT_MS,
      clockOffsetMs
    )
  ) {
    return {
      allowed: false,
      reason: 'Stop the active incoming wave before starting your own session.',
    };
  }
  return { allowed: true, reason: null };
}

export function getReceiverVibrationKey(session) {
  if (
    !session ||
    (session.status !== 'waiting' && session.status !== 'active')
  ) {
    return null;
  }
  return `${session.sessionId || session.id}:${session.rhythmId || 'steady'}:${session.intensityId || 'medium'}`;
}

export const WORKER_REQUEST_TIMEOUT_MS = 45000;

function makeSessionSyncError(message, reason) {
  const err = new Error(message);
  err.isSessionError = true;
  err.reason = reason;
  return err;
}

/**
 * Cancels any pending start-session fetch and advances the auth/request generation
 * so an older signed-out or interrupted request cannot mutate state or unlock a newer request.
 */
export function invalidateRequestLifecycle({
  generationRef,
  inFlightRef,
  activeTokenRef,
  abortControllerRef,
} = {}) {
  if (generationRef) {
    generationRef.current = (Number(generationRef.current) || 0) + 1;
  }
  if (activeTokenRef) {
    activeTokenRef.current = null;
  }
  if (inFlightRef) {
    inFlightRef.current = false;
  }
  if (abortControllerRef?.current) {
    try {
      abortControllerRef.current.abort();
    } catch {
      // Ignore abort errors if controller is already aborted
    }
    abortControllerRef.current = null;
  }
}

/**
 * Synchronous in-flight mutex helper used with a React ref (`{ current: boolean }`)
 * so rapid double-taps cannot dispatch concurrent POST /v1/sessions calls
 * before React commits the connecting loading state, and stale requests after
 * sign-out or account switch cannot release a newer request's lock.
 */
export async function runWithInFlightMutex(
  inFlightRef,
  asyncTask,
  options = {}
) {
  if (inFlightRef?.current) {
    return { ok: false, skipped: true };
  }
  const {
    generationRef = null,
    activeTokenRef = null,
    abortControllerRef = null,
  } = options || {};

  const capturedGeneration = generationRef ? generationRef.current : null;
  const token = Symbol('inFlightRequest');
  const controller =
    typeof AbortController === 'function' ? new AbortController() : null;

  if (inFlightRef) {
    inFlightRef.current = true;
  }
  if (activeTokenRef) {
    activeTokenRef.current = token;
  }
  if (abortControllerRef && controller) {
    abortControllerRef.current = controller;
  }

  const isCurrent = () => {
    if (generationRef && generationRef.current !== capturedGeneration) {
      return false;
    }
    if (activeTokenRef && activeTokenRef.current !== token) {
      return false;
    }
    return true;
  };

  try {
    return await asyncTask({
      signal: controller?.signal,
      isCurrent,
      capturedGeneration,
    });
  } finally {
    if (isCurrent()) {
      if (activeTokenRef) {
        activeTokenRef.current = null;
      }
      if (inFlightRef) {
        inFlightRef.current = false;
      }
      if (abortControllerRef && abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }
}

/**
 * Executes a Worker HTTP JSON request with a bounded AbortController timeout
 * (sized for Render Free cold starts) and external cancellation propagation.
 */
export async function executeWorkerFetch({
  fetchImpl = globalThis.fetch,
  url,
  method = 'GET',
  idToken,
  body,
  timeoutMs = WORKER_REQUEST_TIMEOUT_MS,
  signal: externalSignal,
  verifyBeforeDispatch,
}) {
  if (externalSignal?.aborted) {
    throw makeSessionSyncError('Session request was cancelled.', 'request-aborted');
  }
  if (typeof verifyBeforeDispatch === 'function' && !verifyBeforeDispatch()) {
    throw makeSessionSyncError(
      'Please sign in before syncing touch sessions.',
      'auth-changed'
    );
  }

  const controller =
    typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  let externalAborted = Boolean(externalSignal?.aborted);
  let onExternalAbort = null;

  const timerId = controller
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  if (externalSignal && controller) {
    onExternalAbort = () => {
      externalAborted = true;
      controller.abort();
    };
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (externalAborted || externalSignal?.aborted) {
      throw makeSessionSyncError('Session request was cancelled.', 'request-aborted');
    }

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload?.ok) {
      const code = payload?.error?.code || `http-${res.status}`;
      const msg = payload?.error?.message || 'Unable to sync touch session.';
      throw makeSessionSyncError(msg, code);
    }
    return payload;
  } catch (error) {
    if (error?.isSessionError) {
      throw error;
    }
    if (externalAborted || externalSignal?.aborted) {
      throw makeSessionSyncError('Session request was cancelled.', 'request-aborted');
    }
    if (timedOut || error?.name === 'AbortError') {
      throw makeSessionSyncError(
        'Request timed out while waiting for the server. Please try again.',
        'request-timeout'
      );
    }
    throw error;
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Decides whether a specific ended/stale native vibration session should be stopped
 * from the JS lifecycle effect. Never returns an empty "" global stop ID, and never
 * tears down a native session while Firestore hasn't synced yet or clock calibration
 * is still pending.
 */
export function decideNativeStopSessionId({
  incomingSession,
  prevIncomingSessionId = null,
  sessionsLoaded = false,
  needsClockCalibration = false,
}) {
  if (incomingSession?.sessionId) {
    return null;
  }
  if (!sessionsLoaded || needsClockCalibration || !prevIncomingSessionId) {
    return null;
  }
  return prevIncomingSessionId;
}

/**
 * Determines whether the receiver has actually confirmed local vibration startup
 * before notifying the server (/activate) and sender ("vibrating right now").
 */
export function canAcknowledgeIncomingVibration({
  incomingSession,
  nativeOwnsRemoteVibration = false,
  confirmedNativeSessionId = '',
  jsVibratingKey = null,
  vibrationEnabled = true,
}) {
  const sid = incomingSession?.sessionId || null;
  if (!sid || vibrationEnabled === false) {
    return false;
  }
  if (nativeOwnsRemoteVibration) {
    return confirmedNativeSessionId === sid;
  }
  return typeof jsVibratingKey === 'string' && jsVibratingKey.startsWith(`${sid}:`);
}

/**
 * Determines whether the foreground app should invoke native foreground-service
 * startup/sync for an active/waiting incoming session (e.g., when open or launched
 * from a fallback notification).
 */
export function shouldTriggerNativeForegroundStart({
  incomingSession,
  nativeOwnsRemoteVibration = false,
  appState = 'active',
  lastTriggeredKey = null,
}) {
  if (
    !nativeOwnsRemoteVibration ||
    appState !== 'active' ||
    !incomingSession?.sessionId ||
    (incomingSession.status !== 'waiting' && incomingSession.status !== 'active')
  ) {
    return { shouldStart: false, targetKey: null };
  }
  const targetKey = getReceiverVibrationKey(incomingSession);
  if (!targetKey || lastTriggeredKey === targetKey) {
    return { shouldStart: false, targetKey };
  }
  return { shouldStart: true, targetKey };
}
