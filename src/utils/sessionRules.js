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
