import { toMillis } from './joDeIdRules.js';

export const MAX_SESSION_RECIPIENTS = 8;
export const SESSION_SAFETY_TIMEOUT_MS = 120000;
export const VALID_RHYTHM_IDS = ['steady', 'pulse', 'double-beat', 'rapid'];
export const VALID_INTENSITY_IDS = ['light', 'medium', 'heavy', 'soft', 'rigid'];

const RHYTHM_FALLBACK_LABELS = {
  steady: 'Steady',
  pulse: 'Pulse',
  'double-beat': 'Double Beat',
  rapid: 'Rapid',
};

/**
 * Safely normalizes Firestore Timestamp, serialized timestamp object, ISO string,
 * or numeric epoch value to milliseconds, returning null when unavailable.
 */
export function getTimestampMs(value) {
  const ms = toMillis(value);
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : null;
}

/**
 * Formats a non-negative duration in seconds as MM:SS for active session timers.
 */
export function formatElapsedClock(totalSeconds) {
  const safeSeconds =
    typeof totalSeconds === 'number' && Number.isFinite(totalSeconds)
      ? Math.max(0, Math.floor(totalSeconds))
      : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Computes safe display values for IncomingTouchScreen with optional sender,
 * sticker, rhythm, theme, and timestamp fallbacks.
 */
export function buildIncomingTouchViewState({
  session = null,
  themeId = 'coastal',
  senderUsername = '',
  vibrationEnabled = true,
  clockOffsetMs = 0,
  nowMs = Date.now(),
  rhythmOptions = [],
} = {}) {
  const patterns = Array.isArray(rhythmOptions) ? rhythmOptions : [];
  const rawRhythmId =
    typeof session?.rhythmId === 'string' && session.rhythmId.trim()
      ? session.rhythmId.trim()
      : 'steady';
  const matchedRhythm = patterns.find((pattern) => pattern && pattern.id === rawRhythmId);
  const rhythmLabel =
    (typeof matchedRhythm?.label === 'string' && matchedRhythm.label.trim()) ||
    RHYTHM_FALLBACK_LABELS[rawRhythmId] ||
    'Steady';

  const startMs = getTimestampMs(session?.createdAt);
  const safeNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const safeOffsetMs =
    typeof clockOffsetMs === 'number' && Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  const maxSeconds = Math.floor(SESSION_SAFETY_TIMEOUT_MS / 1000);
  const elapsedSec = startMs
    ? Math.min(maxSeconds, Math.floor(Math.max(0, safeNowMs + safeOffsetMs - startMs) / 1000))
    : 0;
  const elapsedLabel = formatElapsedClock(elapsedSec);

  const isPrivateSender = session?.senderIdentityVisible === false;
  const rawSenderName =
    typeof session?.senderDisplayName === 'string' ? session.senderDisplayName.trim() : '';
  const senderDisplayName = isPrivateSender ? 'Private Touch' : rawSenderName || 'JoDe Friend';
  const normalizedHandle =
    typeof senderUsername === 'string' ? senderUsername.trim().replace(/^@+/, '') : '';
  const cleanHandle = !isPrivateSender && normalizedHandle ? `@${normalizedHandle}` : '';

  const rawMessage =
    typeof session?.customMessage === 'string' ? session.customMessage.trim() : '';
  const customMessage = rawMessage || 'You received a touch!';

  const rawStickerLabel =
    typeof session?.stickerLabel === 'string'
      ? session.stickerLabel.trim()
      : typeof session?.sticker?.label === 'string'
        ? session.sticker.label.trim()
        : '';
  const stickerLabel = rawStickerLabel || null;

  const resolvedThemeId = 'coastal';

  return {
    themeId: resolvedThemeId,
    rhythmId: rawRhythmId,
    rhythmLabel,
    elapsedSec,
    elapsedLabel,
    isPrivateSender,
    senderDisplayName,
    cleanHandle,
    customMessage,
    stickerLabel,
    vibrationEnabled: vibrationEnabled !== false,
  };
}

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
  const locallyEndedSessions =
    options && typeof options === 'object' ? options.locallyEndedSessions || null : null;

  const isLocallyEnded = (s) => {
    if (!locallyEndedSessions) return false;
    const sid = s?.sessionId || s?.id;
    return Boolean(sid && locallyEndedSessions[sid]);
  };

  const getEffectiveStatus = (s) => (isLocallyEnded(s) ? 'ended' : s?.status);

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
        (getEffectiveStatus(s) === 'waiting' ||
          getEffectiveStatus(s) === 'active') &&
        !isRemoteSessionStale(s, nowMs, SESSION_SAFETY_TIMEOUT_MS, clockOffsetMs)
    ) || null;

  const incomingSession =
    sorted.find(
      (s) =>
        Array.isArray(s.receiverUids) &&
        s.receiverUids.includes(currentUid) &&
        (getEffectiveStatus(s) === 'waiting' ||
          getEffectiveStatus(s) === 'active') &&
        !isRemoteSessionStale(s, nowMs, SESSION_SAFETY_TIMEOUT_MS, clockOffsetMs)
    ) || null;

  const lastEndedOutgoing = !outgoingSession
    ? sorted.find(
        (s) => s.senderUid === currentUid && getEffectiveStatus(s) === 'ended'
      ) || null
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

/**
 * Resolves the authoritative incoming touch session for the full-screen receiver UI
 * across cold launch, warm launch, notification tap, foregrounding, and background resume,
 * filtering out stale (>120s) or locally stopped sessions so stopped waves never reappear.
 */
export function resolveActiveIncomingExperience({
  firestoreIncomingSession = null,
  nativeActiveSession = null,
  touchSessions = [],
  locallyEndedSessions = null,
  nowMs = Date.now(),
  clockOffsetMs = 0,
}) {
  if (firestoreIncomingSession?.sessionId) {
    const sid = firestoreIncomingSession.sessionId;
    if (
      !locallyEndedSessions?.[sid] &&
      (firestoreIncomingSession.status === 'waiting' ||
        firestoreIncomingSession.status === 'active') &&
      !isRemoteSessionStale(
        firestoreIncomingSession,
        nowMs,
        SESSION_SAFETY_TIMEOUT_MS,
        clockOffsetMs
      )
    ) {
      return firestoreIncomingSession;
    }
    return null;
  }

  const nativeSid = nativeActiveSession?.sessionId;
  if (!nativeSid || locallyEndedSessions?.[nativeSid]) {
    return null;
  }

  // If Firestore snapshot already lists this session as ended, never resurrect native state
  const fsDoc = Array.isArray(touchSessions)
    ? touchSessions.find((s) => (s?.sessionId || s?.id) === nativeSid)
    : null;
  if (fsDoc && fsDoc.status === 'ended') {
    return null;
  }

  const expiresAtMs = Number(nativeActiveSession.expiresAtMs);
  if (Number.isFinite(expiresAtMs) && expiresAtMs > 0 && nowMs > expiresAtMs) {
    return null;
  }

  const createdApproxMs =
    Number.isFinite(expiresAtMs) && expiresAtMs > SESSION_SAFETY_TIMEOUT_MS
      ? expiresAtMs - SESSION_SAFETY_TIMEOUT_MS
      : nowMs;

  return {
    sessionId: nativeSid,
    status: 'active',
    senderUid: nativeActiveSession.senderUid || '',
    rhythmId: nativeActiveSession.rhythmId || 'steady',
    intensityId: nativeActiveSession.intensityId || 'medium',
    senderIdentityVisible: Boolean(nativeActiveSession.senderIdentityVisible),
    senderDisplayName: nativeActiveSession.senderDisplayName || 'JoDe Friend',
    customMessage: nativeActiveSession.customMessage || 'You received a touch!',
    createdAt: createdApproxMs,
    updatedAt: createdApproxMs,
    isNativeHydrated: true,
  };
}

/**
 * Evaluates whether a device FCM registration attempt should run right now,
 * preventing duplicate concurrent or redundant calls while allowing retries
 * on failure, foreground resume, network recovery, or token rotation.
 */
export function evaluateDeviceRegistrationNeed({
  uid,
  regState,
  overrideToken = null,
  force = false,
  nowMs = Date.now(),
  cooldownMs = 8000,
}) {
  if (!uid) {
    return { shouldAttempt: false, reason: 'missing-uid' };
  }
  const state = regState && regState.uid === uid ? regState : null;
  if (state?.inFlight) {
    return { shouldAttempt: false, reason: 'in-flight' };
  }

  const cleanOverride = String(overrideToken || '').trim();
  if (cleanOverride) {
    if (
      !force &&
      state?.status === 'registered' &&
      state?.registeredToken === cleanOverride
    ) {
      return { shouldAttempt: false, reason: 'token-unchanged' };
    }
    return { shouldAttempt: true, reason: 'token-refresh' };
  }

  if (!force && state?.status === 'registered') {
    return { shouldAttempt: false, reason: 'already-registered' };
  }

  if (
    !force &&
    state?.lastAttemptAtMs > 0 &&
    nowMs - state.lastAttemptAtMs < cooldownMs
  ) {
    return { shouldAttempt: false, reason: 'cooldown' };
  }

  return {
    shouldAttempt: true,
    reason: state?.status === 'failed' ? 'retry-after-failure' : 'initial',
  };
}

/**
 * Returns bounded retry delay for failed device registration attempts,
 * or null when bounded automatic retries are exhausted (foreground/network recovery still retries).
 */
export function getDeviceRetryDelayMs(retryCount = 0) {
  const delays = [10000, 25000];
  return retryCount >= 0 && retryCount < delays.length ? delays[retryCount] : null;
}

/**
 * Formats an accurate recipient summary label with safe fallbacks for missing or partial items.
 */
export function formatRecipientsLabel(selectedFriends) {
  const safeFriends = Array.isArray(selectedFriends)
    ? selectedFriends.filter((f) => f && typeof f === 'object')
    : [];
  if (safeFriends.length === 0) {
    return '0 friends selected';
  }
  if (safeFriends.length === 1) {
    const first = safeFriends[0];
    const name = typeof first.displayName === 'string' ? first.displayName.trim() : '';
    const joDeId = typeof first.joDeId === 'string' ? first.joDeId.trim() : '';
    if (name && joDeId) return `${name} (@${joDeId})`;
    if (name) return name;
    if (joDeId) return `@${joDeId}`;
    return '1 friend selected';
  }
  const previews = safeFriends
    .slice(0, 2)
    .map((f) => {
      const joDeId = typeof f.joDeId === 'string' ? f.joDeId.trim() : '';
      const name = typeof f.displayName === 'string' ? f.displayName.trim() : '';
      return joDeId ? `@${joDeId}` : name;
    })
    .filter(Boolean);
  if (previews.length === 0) {
    return `${safeFriends.length} friends selected`;
  }
  return `${safeFriends.length} friends (${previews.join(', ')}${
    safeFriends.length > 2 ? ', ...' : ''
  })`;
}

/**
 * Formats an accurate post-STOP confirmation banner for Home / SendTouch.
 */
export function getStopConfirmationNotice({
  stoppedByRole,
  actorRole = 'receiver',
  errorReason = '',
}) {
  if (errorReason) {
    return 'Session stopped locally. Syncing confirmation failed — check connection.';
  }
  switch (stoppedByRole) {
    case 'sender':
      return actorRole === 'sender' ? 'Session stopped by you' : 'Stopped by sender';
    case 'declined':
      return 'Declined by receiver';
    case 'receiver':
      return actorRole === 'receiver' ? 'Stopped by you' : 'Stopped by receiver';
    case 'timeout':
      return 'Session expired after 120 seconds';
    case 'system':
      return 'Session ended by system';
    default:
      return 'Touch session ended';
  }
}

/**
 * Returns a monotonic millisecond clock via performance.now() when available,
 * falling back to Date.now() in minimal JS runtimes.
 */
export function getMonotonicNowMs() {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Computes a non-negative integer duration in milliseconds from two monotonic readings,
 * returning null when either endpoint is unavailable.
 */
export function computeDurationMs(startMonoMs, endMonoMs) {
  if (
    typeof startMonoMs !== 'number' ||
    typeof endMonoMs !== 'number' ||
    !Number.isFinite(startMonoMs) ||
    !Number.isFinite(endMonoMs)
  ) {
    return null;
  }
  return Math.max(0, Math.round(endMonoMs - startMonoMs));
}

/**
 * Computes signed millisecond delta between two UTC timestamps, or null if missing.
 */
export function computeUtcDeltaMs(earlierUtcMs, laterUtcMs) {
  if (
    typeof earlierUtcMs !== 'number' ||
    typeof laterUtcMs !== 'number' ||
    !Number.isFinite(earlierUtcMs) ||
    !Number.isFinite(laterUtcMs) ||
    earlierUtcMs <= 0 ||
    laterUtcMs <= 0
  ) {
    return null;
  }
  return Math.round(laterUtcMs - earlierUtcMs);
}

/**
 * Formats a millisecond metric or explicitly reports "Not measurable" when missing.
 */
export function formatDiagnosticMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return `${Math.round(value)} ms`;
  }
  return 'Not measurable';
}

function formatDiagnosticUtc(utcMs) {
  if (typeof utcMs !== 'number' || !Number.isFinite(utcMs) || utcMs <= 0) {
    return 'Not measurable';
  }
  return `${new Date(utcMs).toISOString()} (${Math.round(utcMs)})`;
}

/**
 * Builds a readable, zero-fabrication sender diagnostic summary for a touch session.
 */
export function buildSenderDiagnosticSummary(trace = {}) {
  const safe = trace && typeof trace === 'object' ? trace : {};
  const sessionId = String(safe.sessionId || '').trim() || 'Not measurable';

  const firebaseTokenMs = computeDurationMs(
    safe.tokenStartMonoMs,
    safe.tokenEndMonoMs
  );
  const workerHttpDurationMs = computeDurationMs(
    safe.httpStartMonoMs,
    safe.httpEndMonoMs
  );
  const workerDurations = safe.workerDiagnostics?.durationsMs || {};
  const workerTotalMs =
    typeof workerDurations.workerTotalMs === 'number' &&
    Number.isFinite(workerDurations.workerTotalMs)
      ? Math.max(0, Math.round(workerDurations.workerTotalMs))
      : null;

  const senderToWorkerNetworkOverheadMs =
    workerHttpDurationMs !== null && workerTotalMs !== null
      ? Math.max(0, workerHttpDurationMs - workerTotalMs)
      : null;

  const tapToResponseMs = computeDurationMs(
    safe.tapMonoMs,
    safe.responseMonoMs
  );
  const tapToReceiverAckMs = computeDurationMs(
    safe.tapMonoMs,
    safe.receiverAckMonoMs
  );

  const metrics = {
    sessionId,
    tapUtcMs: safe.tapUtcMs || null,
    responseUtcMs: safe.responseUtcMs || null,
    workerReceivedUtcMs: safe.workerDiagnostics?.requestReceivedUtcMs || null,
    fcmDispatchedUtcMs: safe.workerDiagnostics?.fcmDispatchedUtcMs || null,
    receiverAckUtcMs: safe.receiverAckUtcMs || null,
    firebaseTokenMs,
    workerHttpDurationMs,
    senderToWorkerNetworkOverheadMs,
    authMs:
      typeof workerDurations.authMs === 'number' ? workerDurations.authMs : null,
    prechecksMs:
      typeof workerDurations.prechecksMs === 'number'
        ? workerDurations.prechecksMs
        : null,
    lockReadMs:
      typeof workerDurations.lockReadMs === 'number'
        ? workerDurations.lockReadMs
        : null,
    firestoreCommitMs:
      typeof workerDurations.firestoreCommitMs === 'number'
        ? workerDurations.firestoreCommitMs
        : null,
    fcmOauthMs:
      typeof workerDurations.fcmOauthMs === 'number'
        ? workerDurations.fcmOauthMs
        : null,
    fcmLookupMs:
      typeof workerDurations.fcmLookupMs === 'number'
        ? workerDurations.fcmLookupMs
        : null,
    fcmSendMs:
      typeof workerDurations.fcmSendMs === 'number'
        ? workerDurations.fcmSendMs
        : null,
    workerTotalMs,
    tapToResponseMs,
    tapToReceiverAckMs,
  };

  const lines = [
    `[JoDe Sender Diagnostics] session=${sessionId}`,
    `  TOUCH tap (UTC): ${formatDiagnosticUtc(metrics.tapUtcMs)}`,
    `  Firebase token retrieval (monotonic): ${formatDiagnosticMs(firebaseTokenMs)}`,
    `  Worker HTTP request duration (monotonic): ${formatDiagnosticMs(workerHttpDurationMs)}`,
    `  Sender-to-Worker HTTP/cold-start overhead (HTTP - Worker): ${formatDiagnosticMs(senderToWorkerNetworkOverheadMs)}`,
    `  Worker request received (UTC, server clock): ${formatDiagnosticUtc(metrics.workerReceivedUtcMs)}`,
    `  Worker auth duration: ${formatDiagnosticMs(metrics.authMs)}`,
    `  Worker Firestore prechecks: ${formatDiagnosticMs(metrics.prechecksMs)}`,
    `  Worker lock document read: ${formatDiagnosticMs(metrics.lockReadMs)}`,
    `  Worker Firestore commit: ${formatDiagnosticMs(metrics.firestoreCommitMs)}`,
    `  Worker FCM OAuth token: ${formatDiagnosticMs(metrics.fcmOauthMs)}`,
    `  Worker FCM device lookup: ${formatDiagnosticMs(metrics.fcmLookupMs)}`,
    `  Worker FCM send API duration: ${formatDiagnosticMs(metrics.fcmSendMs)}`,
    `  Worker total processing time: ${formatDiagnosticMs(workerTotalMs)}`,
    `  FCM dispatched (UTC, server clock): ${formatDiagnosticUtc(metrics.fcmDispatchedUtcMs)}`,
    `  Session creation response (tap -> response, monotonic): ${formatDiagnosticMs(tapToResponseMs)}`,
    `  FCM delivery to receiver: Not measurable from sender (FCM HTTP 200 acceptance is not receiver delivery)`,
    `  Time until receiver activation ack (tap -> ack, monotonic): ${formatDiagnosticMs(tapToReceiverAckMs)}`,
    `  Note: Cross-device UTC comparisons are subject to clock skew between sender, server, and receiver devices.`,
  ];

  return {
    sessionId,
    metrics,
    lines,
    formattedText: lines.join('\n'),
  };
}
