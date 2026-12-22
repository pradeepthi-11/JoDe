import {
  buildPairId,
  isSessionExpired,
  isValidSessionId,
  MAX_CUSTOM_MESSAGE_LENGTH,
  MAX_SESSION_RECIPIENTS,
  SESSION_SAFETY_TIMEOUT_MS,
  toEpochMs,
  VALID_INTENSITY_IDS,
  VALID_RHYTHM_IDS,
} from '../constants/touchConfig.js';
import { ApiError } from '../utils/errors.js';
import { sha256Hex } from './deviceTokenService.js';
import { dispatchSessionFcmMessages } from './fcmService.js';

function nowMonotonicMs() {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function randomSessionSuffix() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function validateAndSanitizeReceivers(senderUid, rawReceiverUids) {
  if (!Array.isArray(rawReceiverUids) || rawReceiverUids.length === 0) {
    throw new ApiError(
      'Select at least 1 accepted friend before starting a touch session.',
      'no-recipients',
      400
    );
  }

  const cleaned = rawReceiverUids.map((uid) => String(uid || '').trim());
  if (cleaned.some((uid) => !uid || uid.includes('_'))) {
    throw new ApiError(
      'One or more receiver UIDs are invalid.',
      'invalid-receiver-uid',
      400
    );
  }

  if (cleaned.includes(senderUid)) {
    throw new ApiError(
      'Cannot send a remote touch session to yourself.',
      'self-session-not-allowed',
      400
    );
  }

  if (new Set(cleaned).size !== cleaned.length) {
    throw new ApiError(
      'Duplicate receiver UIDs are not allowed.',
      'duplicate-receiver',
      400
    );
  }

  if (cleaned.length > MAX_SESSION_RECIPIENTS) {
    throw new ApiError(
      `Cannot target more than ${MAX_SESSION_RECIPIENTS} receivers per session.`,
      'too-many-recipients',
      400
    );
  }

  return cleaned;
}

function assertRecipientPermitsSender(prefDoc, senderUid) {
  if (!prefDoc?.exists || !prefDoc.data) {
    return; // Default is 'all' accepted friends when no explicit preference doc exists
  }

  const mode = String(prefDoc.data.incomingPermissionMode || 'all');
  if (mode === 'nobody') {
    throw new ApiError(
      'A selected friend is not accepting incoming touches right now.',
      'recipient-not-permitting',
      403
    );
  }

  if (mode === 'selected') {
    const allowed = Array.isArray(prefDoc.data.allowedSenderUids)
      ? prefDoc.data.allowedSenderUids
      : [];
    if (!allowed.includes(senderUid)) {
      throw new ApiError(
        'A selected friend only accepts touches from chosen contacts.',
        'recipient-not-permitting',
        403
      );
    }
  }
}

/**
 * SENDER ONLY: Creates a remote Continuous Wave session after verifying identity,
 * friendships, recipient privacy preferences, and non-conflicting active state.
 */
export async function createRemoteSession({
  db,
  callerUid,
  body = {},
  nowMs = Date.now(),
  fcm = null,
  timingContext = null,
}) {
  const fnStartMono =
    typeof timingContext?.requestStartMonoMs === 'number'
      ? timingContext.requestStartMonoMs
      : nowMonotonicMs();
  const requestReceivedUtcMs =
    typeof timingContext?.requestReceivedUtcMs === 'number'
      ? timingContext.requestReceivedUtcMs
      : Date.now();
  const authMs =
    typeof timingContext?.authMs === 'number' ? timingContext.authMs : null;
  const claimedSender = body.senderUid ?? body.uid ?? body.userId;
  if (claimedSender !== undefined && String(claimedSender) !== callerUid) {
    throw new ApiError(
      'Cannot create a touch session on behalf of another user.',
      'sender-spoof-rejected',
      403
    );
  }

  const receiverUids = validateAndSanitizeReceivers(callerUid, body.receiverUids);

  const rhythmId =
    body.rhythmId === undefined ? 'steady' : String(body.rhythmId || '').trim();
  if (!VALID_RHYTHM_IDS.includes(rhythmId)) {
    throw new ApiError(
      'Unsupported vibration rhythm selected.',
      'invalid-rhythm',
      400
    );
  }

  const intensityId =
    body.intensityId === undefined
      ? 'medium'
      : String(body.intensityId || '').trim();
  if (!VALID_INTENSITY_IDS.includes(intensityId)) {
    throw new ApiError(
      'Unsupported vibration intensity selected.',
      'invalid-intensity',
      400
    );
  }

  const senderIdentityVisible =
    body.senderIdentityVisible === undefined
      ? true
      : Boolean(body.senderIdentityVisible);

  const customMessage =
    String(body.customMessage || '').trim().slice(0, MAX_CUSTOM_MESSAGE_LENGTH) ||
    'You received a touch!';

  // 1. Run read-only friendship, privacy, sender profile, and participant-session checks
  // BEFORE reading the sender lock so there are zero extra round-trips between lock read and commit.
  const friendshipPaths = receiverUids.map(
    (receiverUid) => `friendships/${buildPairId(callerUid, receiverUid)}`
  );
  const preferencePaths = receiverUids.map(
    (receiverUid) => `userPreferences/${receiverUid}`
  );
  const senderProfilePath = `users/${callerUid}`;

  const prechecksStartMono = nowMonotonicMs();
  const [docMap, participantSessions] = await Promise.all([
    db.batchGetDocuments([
      senderProfilePath,
      ...friendshipPaths,
      ...preferencePaths,
    ]),
    db.runQuery({
      from: [{ collectionId: 'touchSessions' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'participantIds' },
          op: 'ARRAY_CONTAINS',
          value: { stringValue: callerUid },
        },
      },
      limit: 25,
    }),
  ]);
  const prechecksMs = Math.max(
    0,
    Math.round(nowMonotonicMs() - prechecksStartMono)
  );

  for (let i = 0; i < receiverUids.length; i += 1) {
    const receiverUid = receiverUids[i];
    const fDoc = docMap.get(friendshipPaths[i]);
    const validFriendship =
      fDoc?.exists &&
      fDoc.data?.status === 'accepted' &&
      Array.isArray(fDoc.data?.userIds) &&
      fDoc.data.userIds.includes(callerUid) &&
      fDoc.data.userIds.includes(receiverUid);

    if (!validFriendship) {
      throw new ApiError(
        'Every touch recipient must be an accepted friend.',
        'not-friend',
        403
      );
    }

    const pDoc = docMap.get(preferencePaths[i]);
    assertRecipientPermitsSender(pDoc, callerUid);
  }

  const conflictingSession = participantSessions.find((doc) => {
    const s = doc.data;
    return (
      s &&
      (s.status === 'waiting' || s.status === 'active') &&
      !isSessionExpired(s, nowMs, SESSION_SAFETY_TIMEOUT_MS)
    );
  });

  if (conflictingSession) {
    throw new ApiError(
      'Finish or stop your active touch session before starting another one.',
      'active-session-conflict',
      409
    );
  }

  const senderDoc = docMap.get(senderProfilePath);
  const resolvedSenderName = senderIdentityVisible
    ? String(senderDoc?.data?.displayName || body.senderDisplayName || '').trim() ||
      'JoDe Friend'
    : 'Private Touch';

  const lockPath = `activeSessionLocks/${callerUid}`;
  const participantIds = [callerUid, ...receiverUids];
  const maxLockAttempts = 3; // 1 initial + up to 2 bounded retries for genuine lock/version conflicts
  let sessionId = null;
  let payload = null;
  let lockReadMs = 0;
  let firestoreCommitMs = 0;

  for (let attempt = 1; attempt <= maxLockAttempts; attempt += 1) {
    // 2. Read per-sender lock immediately before atomic commit
    const lockReadStartMono = nowMonotonicMs();
    const lockDoc = await db.getDocument(lockPath);
    let lockedExpiredSessionDoc = null;

    if (lockDoc?.exists && lockDoc.data) {
      const lockedSessionId = String(lockDoc.data.sessionId || '').trim();
      const lockedSession = isValidSessionId(lockedSessionId)
        ? await db.getDocument(`touchSessions/${lockedSessionId}`)
        : null;
      lockReadMs += Math.max(0, Math.round(nowMonotonicMs() - lockReadStartMono));

      if (lockedSession?.exists && lockedSession.data) {
        const lockedData = lockedSession.data;
        const isEnded = lockedData.status === 'ended';
        const isExpired = isSessionExpired(
          lockedData,
          nowMs,
          SESSION_SAFETY_TIMEOUT_MS
        );
        if (!isEnded && !isExpired) {
          throw new ApiError(
            'Finish or stop your active touch session before starting another one.',
            'active-session-conflict',
            409
          );
        }
        if (!isEnded && isExpired) {
          lockedExpiredSessionDoc = lockedSession;
        }
      }
      // Otherwise lock points to a deleted, ended, or expired session -> reclaimable atomically
    } else {
      lockReadMs += Math.max(0, Math.round(nowMonotonicMs() - lockReadStartMono));
    }

    sessionId = `sess_${callerUid.slice(0, 8)}_${nowMs}_${randomSessionSuffix()}`;
    payload = {
      sessionId,
      senderUid: callerUid,
      senderDisplayName: resolvedSenderName,
      senderIdentityVisible,
      customMessage,
      receiverUids,
      participantIds,
      activeReceiverUids: [],
      rhythmId,
      intensityId,
      mode: 'continuous',
      status: 'waiting',
      stoppedByUid: null,
      stoppedByRole: null,
    };

    const writes = [
      db.makeSetWrite(
        lockPath,
        {
          senderUid: callerUid,
          sessionId,
          status: 'active',
          expiresAtMs: nowMs + SESSION_SAFETY_TIMEOUT_MS,
        },
        ['createdAt', 'updatedAt'],
        lockDoc?.exists
          ? { updateTime: lockDoc.updateTime }
          : { exists: false }
      ),
      db.makeSetWrite(
        `touchSessions/${sessionId}`,
        payload,
        ['createdAt', 'updatedAt'],
        { exists: false }
      ),
    ];

    if (lockedExpiredSessionDoc?.exists) {
      writes.push(
        db.makeUpdateWrite(
          lockedExpiredSessionDoc.path,
          {
            status: 'ended',
            stoppedByUid: callerUid,
            stoppedByRole: 'timeout',
          },
          ['status', 'stoppedByUid', 'stoppedByRole'],
          ['updatedAt'],
          { updateTime: lockedExpiredSessionDoc.updateTime }
        )
      );
    }

    const commitStartMono = nowMonotonicMs();
    try {
      await db.commit(writes);
      firestoreCommitMs += Math.max(
        0,
        Math.round(nowMonotonicMs() - commitStartMono)
      );
      break;
    } catch (err) {
      firestoreCommitMs += Math.max(
        0,
        Math.round(nowMonotonicMs() - commitStartMono)
      );
      if (err?.code === 'firestore-conflict') {
        if (attempt < maxLockAttempts) {
          continue;
        }
        throw new ApiError(
          'Finish or stop your active touch session before starting another one.',
          'active-session-conflict',
          409
        );
      }
      throw err;
    }
  }

  const createdSession = {
    ...payload,
    createdAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
    timeoutMs: SESSION_SAFETY_TIMEOUT_MS,
  };

  let delivery = {
    mode: 'fcm-v1',
    fcmDispatched: false,
    targetedReceiverCount: receiverUids.length,
    deliveredDeviceCount: 0,
    invalidTokensRemoved: 0,
  };

  if (fcm) {
    delivery = {
      mode: 'fcm-v1',
      ...(await dispatchSessionFcmMessages({
        db,
        projectId: fcm.projectId,
        getFcmAccessToken: fcm.getFcmAccessToken,
        fetchImpl: fcm.fetchImpl,
        session: createdSession,
        type: 'SESSION_START',
        nowMs,
      })),
    };
  }

  const workerTotalMs = Math.max(0, Math.round(nowMonotonicMs() - fnStartMono));
  const workerResponseUtcMs = Date.now();
  const fcmTimings = delivery.timings || {};
  const diagnostics = {
    sessionId,
    requestReceivedUtcMs,
    fcmDispatchedUtcMs:
      typeof fcmTimings.fcmDispatchedUtcMs === 'number'
        ? fcmTimings.fcmDispatchedUtcMs
        : null,
    workerResponseUtcMs,
    fcmApiAcceptedCount: delivery.deliveredDeviceCount || 0,
    targetedReceiverCount: delivery.targetedReceiverCount || 0,
    durationsMs: {
      authMs,
      prechecksMs,
      lockReadMs,
      firestoreCommitMs,
      fcmOauthMs:
        typeof fcmTimings.fcmOauthMs === 'number' ? fcmTimings.fcmOauthMs : null,
      fcmLookupMs:
        typeof fcmTimings.fcmLookupMs === 'number'
          ? fcmTimings.fcmLookupMs
          : null,
      fcmSendMs:
        typeof fcmTimings.fcmSendMs === 'number' ? fcmTimings.fcmSendMs : null,
      workerTotalMs,
    },
  };

  console.info(
    `[DIAG] session_create sessionId=${sessionId} authMs=${authMs ?? 'Not measurable'} prechecksMs=${prechecksMs} lockReadMs=${lockReadMs} firestoreCommitMs=${firestoreCommitMs} fcmOauthMs=${diagnostics.durationsMs.fcmOauthMs ?? 'na'} fcmLookupMs=${diagnostics.durationsMs.fcmLookupMs ?? 'na'} fcmSendMs=${diagnostics.durationsMs.fcmSendMs ?? 'na'} workerTotalMs=${workerTotalMs} targeted=${diagnostics.targetedReceiverCount} fcmAccepted=${diagnostics.fcmApiAcceptedCount}`
  );

  return {
    ok: true,
    session: createdSession,
    delivery,
    diagnostics,
  };
}

/**
 * RECEIVER ONLY: Activates the caller's own receiver participation on a waiting/active session.
 * Rejects senders, non-participants, attempts to activate another receiver, ended, or expired sessions.
 */
export async function activateRemoteSession({
  db,
  callerUid,
  sessionId,
  body = {},
  nowMs = Date.now(),
}) {
  const claimedReceiver = body.receiverUid ?? body.uid ?? body.userId;
  if (claimedReceiver !== undefined && String(claimedReceiver) !== callerUid) {
    throw new ApiError(
      'A receiver can only activate their own participation.',
      'receiver-spoof-rejected',
      403
    );
  }

  const cleanId = String(sessionId || '').trim();
  if (!isValidSessionId(cleanId)) {
    throw new ApiError('Invalid session ID format.', 'invalid-session-id', 400);
  }

  const sessionPath = `touchSessions/${cleanId}`;
  const doc = await db.getDocument(sessionPath);
  if (!doc?.exists || !doc.data) {
    throw new ApiError('Touch session not found.', 'session-not-found', 404);
  }

  const session = doc.data;
  const receiverUids = Array.isArray(session.receiverUids)
    ? session.receiverUids
    : [];
  if (!receiverUids.includes(callerUid)) {
    throw new ApiError(
      'Only an intended session receiver can activate receiver vibration.',
      'not-session-receiver',
      403
    );
  }

  if (session.status === 'ended') {
    throw new ApiError(
      'This touch session has already ended.',
      'session-ended',
      409
    );
  }

  if (isSessionExpired(session, nowMs, SESSION_SAFETY_TIMEOUT_MS)) {
    throw new ApiError(
      'This touch session has expired.',
      'session-expired',
      410
    );
  }

  const prevActive = Array.isArray(session.activeReceiverUids)
    ? session.activeReceiverUids
    : [];
  if (session.status === 'active' && prevActive.includes(callerUid)) {
    return {
      ok: true,
      alreadyActive: true,
      session,
    };
  }

  const nextActive = prevActive.includes(callerUid)
    ? prevActive
    : [...prevActive, callerUid];

  await db.commit([
    db.makeUpdateWrite(
      sessionPath,
      {
        status: 'active',
        activeReceiverUids: nextActive,
      },
      ['status', 'activeReceiverUids'],
      ['updatedAt'],
      { updateTime: doc.updateTime }
    ),
  ]);

  return {
    ok: true,
    alreadyActive: false,
    session: {
      ...session,
      status: 'active',
      activeReceiverUids: nextActive,
      updatedAt: new Date(nowMs).toISOString(),
    },
  };
}

/**
 * SENDER ONLY: Updates rhythm/intensity on an active/waiting session (matching firestore.rules).
 */
export async function updateRemoteSessionRhythm({
  db,
  callerUid,
  sessionId,
  body = {},
  nowMs = Date.now(),
  fcm = null,
}) {
  const cleanId = String(sessionId || '').trim();
  if (!isValidSessionId(cleanId)) {
    throw new ApiError('Invalid session ID format.', 'invalid-session-id', 400);
  }

  if (typeof body.rhythmId !== 'string' || !VALID_RHYTHM_IDS.includes(body.rhythmId)) {
    throw new ApiError(
      'Invalid vibration rhythm value.',
      'invalid-rhythm',
      400
    );
  }

  if (
    body.intensityId !== undefined &&
    (typeof body.intensityId !== 'string' ||
      !VALID_INTENSITY_IDS.includes(body.intensityId))
  ) {
    throw new ApiError(
      'Invalid vibration intensity value.',
      'invalid-intensity',
      400
    );
  }

  const sessionPath = `touchSessions/${cleanId}`;
  const doc = await db.getDocument(sessionPath);
  if (!doc?.exists || !doc.data) {
    throw new ApiError('Touch session not found.', 'session-not-found', 404);
  }

  const session = doc.data;
  if (session.senderUid !== callerUid) {
    throw new ApiError(
      'Only the session sender can change rhythm or intensity.',
      'not-session-sender',
      403
    );
  }

  if (session.status === 'ended') {
    throw new ApiError(
      'Cannot update a touch session that has already ended.',
      'session-ended',
      409
    );
  }

  if (isSessionExpired(session, nowMs, SESSION_SAFETY_TIMEOUT_MS)) {
    throw new ApiError(
      'This touch session has expired.',
      'session-expired',
      410
    );
  }

  const nextRhythm = body.rhythmId;
  const nextIntensity = body.intensityId || session.intensityId || 'medium';

  await db.commit([
    db.makeUpdateWrite(
      sessionPath,
      {
        rhythmId: nextRhythm,
        intensityId: nextIntensity,
      },
      ['rhythmId', 'intensityId'],
      ['updatedAt'],
      { updateTime: doc.updateTime }
    ),
  ]);

  const updatedSession = {
    ...session,
    rhythmId: nextRhythm,
    intensityId: nextIntensity,
    updatedAt: new Date(nowMs).toISOString(),
  };

  let delivery = null;
  if (fcm) {
    delivery = await dispatchSessionFcmMessages({
      db,
      projectId: fcm.projectId,
      getFcmAccessToken: fcm.getFcmAccessToken,
      fetchImpl: fcm.fetchImpl,
      session: updatedSession,
      type: 'SESSION_RHYTHM_UPDATE',
      nowMs,
    });
  }

  return {
    ok: true,
    session: updatedSession,
    ...(delivery ? { delivery } : {}),
  };
}

/**
 * AUTHORIZED PARTICIPANT: Stops an active/waiting session idempotently.
 * Handles repeated STOP safely and never restarts an ended or expired session.
 */
export async function stopRemoteSession({
  db,
  callerUid,
  sessionId,
  body = {},
  nowMs = Date.now(),
  fcm = null,
}) {
  const cleanId = String(sessionId || '').trim();
  if (!isValidSessionId(cleanId)) {
    throw new ApiError('Invalid session ID format.', 'invalid-session-id', 400);
  }

  const sessionPath = `touchSessions/${cleanId}`;
  const requestedRole = String(body.stoppedByRole || '').trim();
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const doc = await db.getDocument(sessionPath);
    if (!doc?.exists || !doc.data) {
      throw new ApiError('Touch session not found.', 'session-not-found', 404);
    }

    const session = doc.data;
    const isSender = session.senderUid === callerUid;
    const isReceiver =
      Array.isArray(session.receiverUids) &&
      session.receiverUids.includes(callerUid);

    if (!isSender && !isReceiver) {
      throw new ApiError(
        'Not authorized to stop this touch session.',
        'not-session-participant',
        403
      );
    }

    const lockPath = `activeSessionLocks/${session.senderUid}`;
    const lockDoc = session.senderUid
      ? await db.getDocument(lockPath)
      : null;
    const lockMatchesThisSession =
      lockDoc?.exists && lockDoc.data?.sessionId === cleanId;

    if (session.status === 'ended') {
      if (lockMatchesThisSession) {
        try {
          await db.commit([
            db.makeDeleteWrite(lockPath, { updateTime: lockDoc.updateTime }),
          ]);
        } catch (err) {
          if (err?.code !== 'firestore-conflict') {
            throw err;
          }
        }
      }
      return {
        ok: true,
        alreadyEnded: true,
        session,
      };
    }

    const expired = isSessionExpired(session, nowMs, SESSION_SAFETY_TIMEOUT_MS);
    const safeRole = expired
      ? 'timeout'
      : isSender
        ? ['sender', 'timeout', 'system'].includes(requestedRole)
          ? requestedRole
          : 'sender'
        : ['receiver', 'timeout', 'system'].includes(requestedRole)
          ? requestedRole
          : 'receiver';

    try {
      const writes = [
        db.makeUpdateWrite(
          sessionPath,
          {
            status: 'ended',
            stoppedByUid: callerUid,
            stoppedByRole: safeRole,
          },
          ['status', 'stoppedByUid', 'stoppedByRole'],
          ['updatedAt'],
          { updateTime: doc.updateTime }
        ),
      ];
      if (lockMatchesThisSession) {
        writes.push(
          db.makeDeleteWrite(lockPath, { updateTime: lockDoc.updateTime })
        );
      }
      await db.commit(writes);

      const endedSession = {
        ...session,
        status: 'ended',
        stoppedByUid: callerUid,
        stoppedByRole: safeRole,
        updatedAt: new Date(nowMs).toISOString(),
      };

      let delivery = null;
      if (fcm) {
        delivery = await dispatchSessionFcmMessages({
          db,
          projectId: fcm.projectId,
          getFcmAccessToken: fcm.getFcmAccessToken,
          fetchImpl: fcm.fetchImpl,
          session: endedSession,
          type: 'SESSION_STOP',
          nowMs,
        });
      }

      return {
        ok: true,
        alreadyEnded: false,
        expired,
        session: endedSession,
        ...(delivery ? { delivery } : {}),
      };
    } catch (err) {
      if (err?.code === 'firestore-conflict' && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
}

/**
 * AUTHORIZED RECEIVER ONLY: Authoritatively verifies current session state,
 * receiver membership, privacy permissions, non-ended status, and 120s timeout
 * before a receiver device starts or continues background vibration.
 */
export async function verifySessionForReceiver({
  db,
  callerUid,
  sessionId,
  nowMs = Date.now(),
  timingContext = null,
}) {
  const fnStartMono =
    typeof timingContext?.requestStartMonoMs === 'number'
      ? timingContext.requestStartMonoMs
      : nowMonotonicMs();
  const requestReceivedUtcMs =
    typeof timingContext?.requestReceivedUtcMs === 'number'
      ? timingContext.requestReceivedUtcMs
      : Date.now();
  const authMs =
    typeof timingContext?.authMs === 'number' ? timingContext.authMs : null;

  const cleanId = String(sessionId || '').trim();
  if (!isValidSessionId(cleanId)) {
    throw new ApiError('Invalid session ID format.', 'invalid-session-id', 400);
  }

  const dbStartMono = nowMonotonicMs();
  const docs = await db.batchGetDocuments([
    `touchSessions/${cleanId}`,
    `userPreferences/${callerUid}`,
  ]);
  const verifyDbMs = Math.max(0, Math.round(nowMonotonicMs() - dbStartMono));

  const sessionDoc = docs.get(`touchSessions/${cleanId}`);
  if (!sessionDoc?.exists || !sessionDoc.data) {
    throw new ApiError('Touch session not found.', 'session-not-found', 404);
  }

  const session = sessionDoc.data;
  const receiverUids = Array.isArray(session.receiverUids)
    ? session.receiverUids
    : [];

  if (session.senderUid === callerUid || !receiverUids.includes(callerUid)) {
    throw new ApiError(
      'Only an intended receiver can verify incoming vibration.',
      'not-session-receiver',
      403
    );
  }

  if (session.status === 'ended') {
    throw new ApiError(
      'This touch session has already ended.',
      'session-ended',
      409
    );
  }

  if (isSessionExpired(session, nowMs, SESSION_SAFETY_TIMEOUT_MS)) {
    throw new ApiError(
      'This touch session has expired.',
      'session-expired',
      410
    );
  }

  const prefDoc = docs.get(`userPreferences/${callerUid}`);
  assertRecipientPermitsSender(prefDoc, session.senderUid);

  const createdAtMs = toEpochMs(session.createdAt) || nowMs;
  const expiresAtMs = createdAtMs + SESSION_SAFETY_TIMEOUT_MS;
  const remainingMs = Math.max(0, expiresAtMs - nowMs);
  const updatedMs = toEpochMs(session.updatedAt) || createdAtMs;
  const senderIdentityVisible = Boolean(session.senderIdentityVisible);
  const senderUidHash = await sha256Hex(session.senderUid);

  const workerTotalMs = Math.max(0, Math.round(nowMonotonicMs() - fnStartMono));
  const workerResponseUtcMs = Date.now();

  console.info(
    `[DIAG] session_verify sessionId=${cleanId} authMs=${authMs ?? 'Not measurable'} verifyDbMs=${verifyDbMs} workerTotalMs=${workerTotalMs}`
  );

  return {
    ok: true,
    verified: true,
    session: {
      sessionId: session.sessionId,
      sessionVersion: String(updatedMs),
      status: session.status,
      rhythmId: session.rhythmId,
      intensityId: session.intensityId,
      senderIdentityVisible,
      senderDisplayName: senderIdentityVisible
        ? session.senderDisplayName || 'JoDe Friend'
        : 'Private Touch',
      senderUidHash,
      customMessage: session.customMessage || 'You received a touch!',
      createdAtMs,
      expiresAtMs,
      remainingMs,
    },
    diagnostics: {
      sessionId: cleanId,
      requestReceivedUtcMs,
      workerResponseUtcMs,
      durationsMs: {
        authMs,
        verifyDbMs,
        workerTotalMs,
      },
    },
  };
}
