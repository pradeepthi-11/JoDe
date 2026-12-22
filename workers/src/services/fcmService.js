import {
  isSessionExpired,
  MAX_CUSTOM_MESSAGE_LENGTH,
  SESSION_SAFETY_TIMEOUT_MS,
} from '../constants/touchConfig.js';
import { sha256Hex } from './deviceTokenService.js';

export const FCM_SEND_BASE = 'https://fcm.googleapis.com/v1/projects';

function nowMonotonicMs() {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function computeVersionString(session, nowMs) {
  const updatedMs = Date.parse(String(session?.updatedAt || ''));
  if (Number.isFinite(updatedMs) && updatedMs > 0) {
    return String(updatedMs);
  }
  return String(nowMs);
}

function sanitizeFcmDiagnostic(rawText) {
  if (typeof rawText !== 'string') return '';
  return rawText
    .replace(
      /-----BEGIN[\s\S]*?PRIVATE KEY-----[\s\S]*?(?:-----END[^\r\n]*|$)/gi,
      '[REDACTED_KEY]'
    )
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/ya29\.[A-Za-z0-9\-._]+/g, '[REDACTED_OAUTH_TOKEN]')
    .replace(
      /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
      '[REDACTED_EMAIL]'
    )
    .replace(/[A-Za-z0-9_\-:]{40,}/g, '[REDACTED_TOKEN]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function parseFcmErrorCode(errBody) {
  const details = Array.isArray(errBody?.error?.details)
    ? errBody.error.details
    : [];
  for (const d of details) {
    if (typeof d?.errorCode === 'string') {
      return d.errorCode;
    }
  }
  if (typeof errBody?.error?.status === 'string') {
    return errBody.error.status;
  }
  return '';
}

function isInvalidOrUnregisteredTokenError(status, errBody) {
  const fcmCode = parseFcmErrorCode(errBody);
  if (fcmCode === 'UNREGISTERED' || status === 404) {
    return true;
  }
  const msg = String(errBody?.error?.message || '').toLowerCase();
  if (
    fcmCode === 'INVALID_ARGUMENT' &&
    (msg.includes('registration token') || msg.includes('not a valid fcm'))
  ) {
    return true;
  }
  return false;
}

/**
 * Builds the privacy-safe FCM v1 Android data-only payload.
 * Never embeds raw FCM tokens, credentials, or hidden sender identities.
 */
export async function buildSessionPushDataPayload({
  type,
  session,
  nowMs = Date.now(),
}) {
  const createdMs = Date.parse(String(session.createdAt || '')) || nowMs;
  const expiresAtMs = createdMs + SESSION_SAFETY_TIMEOUT_MS;
  const senderIdentityVisible = Boolean(session.senderIdentityVisible);
  const senderUidHash = await sha256Hex(session.senderUid);
  const version = computeVersionString(session, nowMs);

  const safeSenderName = senderIdentityVisible
    ? String(session.senderDisplayName || '').trim().slice(0, 80) || 'JoDe Friend'
    : 'Private Touch';

  const safeCustomMessage =
    String(session.customMessage || '')
      .trim()
      .slice(0, MAX_CUSTOM_MESSAGE_LENGTH) || 'You received a touch!';

  const workerDispatchedAtMs = Date.now();

  return {
    type,
    sessionId: String(session.sessionId),
    sessionVersion: version,
    senderUidHash,
    senderIdentityVisible: senderIdentityVisible ? 'true' : 'false',
    senderDisplayName: safeSenderName,
    customMessage: safeCustomMessage,
    rhythmId: String(session.rhythmId || 'steady'),
    intensityId: String(session.intensityId || 'medium'),
    status: String(session.status || 'waiting'),
    stoppedByRole: session.stoppedByRole ? String(session.stoppedByRole) : '',
    createdAtMs: String(createdMs),
    expiresAtMs: String(expiresAtMs),
    workerDispatchedAtMs: String(workerDispatchedAtMs),
    dispatchId: `${session.sessionId}:${type}:${version}`,
  };
}

async function removeInvalidDeviceRecord({ db, receiverUid, deviceDoc }) {
  const deviceId = String(deviceDoc.data?.deviceId || deviceDoc.id || '').trim();
  const tokenHash = String(deviceDoc.data?.tokenHash || '').trim();
  if (!deviceId) return false;

  const writes = [
    db.makeDeleteWrite(`users/${receiverUid}/devices/${deviceId}`, {
      updateTime: deviceDoc.updateTime,
    }),
  ];

  if (tokenHash) {
    const claimPath = `fcmTokenClaims/${tokenHash}`;
    const claimDoc = await db.getDocument(claimPath);
    if (claimDoc?.exists && claimDoc.data?.uid === receiverUid) {
      writes.push(
        db.makeDeleteWrite(claimPath, {
          updateTime: claimDoc.updateTime,
        })
      );
    }
  }

  try {
    await db.commit(writes);
    return true;
  } catch (err) {
    const code = String(err?.code || 'cleanup-failed')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48);
    console.error(`[FCM] token_cleanup_failed code=${code || 'cleanup-failed'}`);
    return false;
  }
}

/**
 * Builds the privacy-safe FCM v1 Android data-only payload for incoming friend requests.
 * Excludes raw sender UID and omits senderDisplayName whenever privacy disallows it.
 */
export async function buildFriendRequestPushDataPayload({
  friendRequest,
  showSenderName = true,
  nowMs = Date.now(),
}) {
  const version = computeVersionString(friendRequest, nowMs);
  const senderUidHash = await sha256Hex(friendRequest.senderUid);
  const safeSenderName = showSenderName
    ? String(friendRequest.senderDisplayName || '').trim().slice(0, 80)
    : '';
  const visible = Boolean(showSenderName && safeSenderName);

  return {
    type: 'FRIEND_REQUEST',
    requestId: String(friendRequest.pairId),
    pairId: String(friendRequest.pairId),
    requestVersion: version,
    senderUidHash,
    senderIdentityVisible: visible ? 'true' : 'false',
    senderDisplayName: visible ? safeSenderName : '',
    dispatchId: `${friendRequest.pairId}:FRIEND_REQUEST:${version}`,
  };
}

async function sendDataPayloadToReceivers({
  db,
  projectId,
  getFcmAccessToken,
  fetchImpl = globalThis.fetch,
  receiverUids,
  excludeUid,
  type,
  entityId,
  dataPayload,
  androidConfigBuilder,
}) {
  const cleanReceivers = Array.from(
    new Set(
      (Array.isArray(receiverUids) ? receiverUids : [])
        .map((u) => String(u || '').trim())
        .filter((u) => u && u !== excludeUid)
    )
  );

  if (cleanReceivers.length === 0 || typeof getFcmAccessToken !== 'function') {
    return {
      fcmDispatched: false,
      reason: cleanReceivers.length === 0 ? 'no-receivers' : 'fcm-not-configured',
      targetedReceiverCount: cleanReceivers.length,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
      timings: {
        fcmOauthMs: 0,
        fcmLookupMs: 0,
        fcmSendMs: 0,
        fcmDispatchedUtcMs: null,
      },
    };
  }

  let accessToken;
  const oauthStartMono = nowMonotonicMs();
  try {
    accessToken = await getFcmAccessToken();
  } catch (err) {
    const oauthElapsedMs = Math.max(0, Math.round(nowMonotonicMs() - oauthStartMono));
    const errCode = String(err?.code || err?.name || 'oauth-failed')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48);
    console.error(
      `[FCM] oauth_token_failed type=${type} sessionId=${entityId} code=${errCode || 'oauth-failed'}`
    );
    return {
      fcmDispatched: false,
      reason: 'fcm-not-configured',
      targetedReceiverCount: cleanReceivers.length,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
      timings: {
        fcmOauthMs: oauthElapsedMs,
        fcmLookupMs: 0,
        fcmSendMs: 0,
        fcmDispatchedUtcMs: null,
      },
    };
  }
  const fcmOauthMs = Math.max(0, Math.round(nowMonotonicMs() - oauthStartMono));

  const lookupStartMono = nowMonotonicMs();
  const deviceLists = await Promise.all(
    cleanReceivers.map(async (receiverUid) => {
      const docs = await db.listDocuments(`users/${receiverUid}/devices`, 50);
      return docs.map((doc) => ({ receiverUid, doc }));
    })
  );
  const fcmLookupMs = Math.max(0, Math.round(nowMonotonicMs() - lookupStartMono));

  const seenTokens = new Set();
  const targetEntries = [];
  for (const list of deviceLists) {
    for (const entry of list) {
      const tokenOwnerUid = String(
        entry.doc.data?.uid || entry.receiverUid || ''
      ).trim();
      const fcmToken = String(entry.doc.data?.fcmToken || '').trim();
      if (
        !fcmToken ||
        tokenOwnerUid !== entry.receiverUid ||
        tokenOwnerUid === excludeUid ||
        seenTokens.has(fcmToken)
      ) {
        continue;
      }
      seenTokens.add(fcmToken);
      targetEntries.push(entry);
    }
  }

  if (targetEntries.length === 0) {
    return {
      fcmDispatched: false,
      reason: 'no-registered-devices',
      targetedReceiverCount: cleanReceivers.length,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
      timings: {
        fcmOauthMs,
        fcmLookupMs,
        fcmSendMs: 0,
        fcmDispatchedUtcMs: null,
      },
    };
  }

  const fcmUrl = `${FCM_SEND_BASE}/${encodeURIComponent(projectId)}/messages:send`;
  let deliveredDeviceCount = 0;
  let invalidTokensRemoved = 0;
  const fcmDispatchedUtcMs = Date.now();
  const fcmSendStartMono = nowMonotonicMs();

  await Promise.all(
    targetEntries.map(async ({ receiverUid, doc }) => {
      const fcmToken = String(doc.data.fcmToken).trim();
      const fcmBody = {
        message: {
          token: fcmToken,
          data: dataPayload,
          android: androidConfigBuilder(),
        },
      };

      let res;
      try {
        res = await fetchImpl(fcmUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(fcmBody),
        });
      } catch (err) {
        const errName = String(err?.name || 'FetchError')
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 48);
        console.error(
          `[FCM] delivery_network_error type=${type} sessionId=${entityId} error=${errName || 'FetchError'}`
        );
        return;
      }

      if (res.ok) {
        deliveredDeviceCount += 1;
        return;
      }

      let errBody = null;
      try {
        errBody = await res.json();
      } catch {
        errBody = null;
      }

      const fcmCode =
        parseFcmErrorCode(errBody).replace(/[^A-Z0-9_]/gi, '').slice(0, 64) ||
        'UNKNOWN';
      const googleStatus =
        typeof errBody?.error?.status === 'string'
          ? errBody.error.status.replace(/[^A-Z0-9_]/gi, '').slice(0, 64)
          : 'UNKNOWN';
      const safeMessage = sanitizeFcmDiagnostic(errBody?.error?.message || '');

      let removed = false;
      if (isInvalidOrUnregisteredTokenError(res.status, errBody)) {
        removed = await removeInvalidDeviceRecord({
          db,
          receiverUid,
          deviceDoc: doc,
        });
        if (removed) {
          invalidTokensRemoved += 1;
        }
      }

      console.error(
        `[FCM] delivery_failed type=${type} sessionId=${entityId} http=${res.status} fcmCode=${fcmCode} googleStatus=${googleStatus || 'UNKNOWN'} tokenRemoved=${removed} message="${safeMessage || 'none'}"`
      );
    })
  );

  const fcmSendMs = Math.max(0, Math.round(nowMonotonicMs() - fcmSendStartMono));

  return {
    fcmDispatched: true,
    targetedReceiverCount: cleanReceivers.length,
    deliveredDeviceCount,
    invalidTokensRemoved,
    timings: {
      fcmOauthMs,
      fcmLookupMs,
      fcmSendMs,
      fcmDispatchedUtcMs,
    },
  };
}

/**
 * Dispatches authenticated FCM HTTP v1 high-priority data messages strictly to
 * intended receiver devices (NEVER to the sender's own devices).
 */
export async function dispatchSessionFcmMessages({
  db,
  projectId,
  getFcmAccessToken,
  fetchImpl = globalThis.fetch,
  session,
  type,
  nowMs = Date.now(),
}) {
  if (!projectId || !session?.sessionId || !session?.senderUid) {
    return {
      fcmDispatched: false,
      reason: 'invalid-session',
      targetedReceiverCount: 0,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
    };
  }

  if (
    type !== 'SESSION_STOP' &&
    (session.status === 'ended' ||
      isSessionExpired(session, nowMs, SESSION_SAFETY_TIMEOUT_MS))
  ) {
    return {
      fcmDispatched: false,
      reason: session.status === 'ended' ? 'session-ended' : 'session-expired',
      targetedReceiverCount: 0,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
    };
  }

  const dataPayload = await buildSessionPushDataPayload({
    type,
    session,
    nowMs,
  });

  const createdMs = Number(dataPayload.createdAtMs) || nowMs;
  const remainingSec = Math.max(
    1,
    Math.min(
      Math.ceil(SESSION_SAFETY_TIMEOUT_MS / 1000),
      Math.ceil((createdMs + SESSION_SAFETY_TIMEOUT_MS - nowMs) / 1000)
    )
  );

  return sendDataPayloadToReceivers({
    db,
    projectId,
    getFcmAccessToken,
    fetchImpl,
    receiverUids: session.receiverUids,
    excludeUid: session.senderUid,
    type,
    entityId: session.sessionId,
    dataPayload,
    androidConfigBuilder: () => ({
      priority: 'HIGH',
      ttl: `${type === 'SESSION_STOP' ? 60 : remainingSec}s`,
      collapse_key: `${session.sessionId}_${type}`,
    }),
  });
}

/**
 * Dispatches authenticated FCM HTTP v1 friend-request notification data messages
 * to all registered devices of the receiver (NEVER to the sender).
 */
export async function dispatchFriendRequestFcmMessage({
  db,
  projectId,
  getFcmAccessToken,
  fetchImpl = globalThis.fetch,
  friendRequest,
  showSenderName = true,
  nowMs = Date.now(),
}) {
  if (
    !projectId ||
    !friendRequest?.pairId ||
    !friendRequest?.senderUid ||
    !friendRequest?.receiverUid ||
    friendRequest.senderUid === friendRequest.receiverUid ||
    friendRequest.status !== 'pending'
  ) {
    return {
      fcmDispatched: false,
      reason: 'invalid-friend-request',
      targetedReceiverCount: 0,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
    };
  }

  const dataPayload = await buildFriendRequestPushDataPayload({
    friendRequest,
    showSenderName,
    nowMs,
  });

  return sendDataPayloadToReceivers({
    db,
    projectId,
    getFcmAccessToken,
    fetchImpl,
    receiverUids: [friendRequest.receiverUid],
    excludeUid: friendRequest.senderUid,
    type: 'FRIEND_REQUEST',
    entityId: friendRequest.pairId,
    dataPayload,
    androidConfigBuilder: () => ({
      priority: 'HIGH',
      ttl: '86400s',
      collapse_key: `fr_${friendRequest.pairId}`,
    }),
  });
}
