import {
  isSessionExpired,
  MAX_CUSTOM_MESSAGE_LENGTH,
  SESSION_SAFETY_TIMEOUT_MS,
} from '../constants/touchConfig.js';
import { sha256Hex } from './deviceTokenService.js';

export const FCM_SEND_BASE = 'https://fcm.googleapis.com/v1/projects';

function computeVersionString(session, nowMs) {
  const updatedMs = Date.parse(String(session?.updatedAt || ''));
  if (Number.isFinite(updatedMs) && updatedMs > 0) {
    return String(updatedMs);
  }
  return String(nowMs);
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
  } catch {
    return false;
  }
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

  // Strictly exclude senderUid so the sender's devices NEVER receive push instructions.
  const receiverUids = Array.from(
    new Set(
      (Array.isArray(session.receiverUids) ? session.receiverUids : [])
        .map((u) => String(u || '').trim())
        .filter((u) => u && u !== session.senderUid)
    )
  );

  if (receiverUids.length === 0 || typeof getFcmAccessToken !== 'function') {
    return {
      fcmDispatched: false,
      reason: receiverUids.length === 0 ? 'no-receivers' : 'fcm-not-configured',
      targetedReceiverCount: receiverUids.length,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
    };
  }

  let accessToken;
  try {
    accessToken = await getFcmAccessToken();
  } catch {
    return {
      fcmDispatched: false,
      reason: 'fcm-not-configured',
      targetedReceiverCount: receiverUids.length,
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

  const deviceLists = await Promise.all(
    receiverUids.map(async (receiverUid) => {
      const docs = await db.listDocuments(`users/${receiverUid}/devices`, 50);
      return docs.map((doc) => ({ receiverUid, doc }));
    })
  );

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
        tokenOwnerUid === session.senderUid ||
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
      targetedReceiverCount: receiverUids.length,
      deliveredDeviceCount: 0,
      invalidTokensRemoved: 0,
    };
  }

  const fcmUrl = `${FCM_SEND_BASE}/${encodeURIComponent(projectId)}/messages:send`;
  let deliveredDeviceCount = 0;
  let invalidTokensRemoved = 0;

  await Promise.all(
    targetEntries.map(async ({ receiverUid, doc }) => {
      const fcmToken = String(doc.data.fcmToken).trim();
      const fcmBody = {
        message: {
          token: fcmToken,
          data: dataPayload,
          android: {
            priority: 'HIGH',
            ttl: `${type === 'SESSION_STOP' ? 60 : remainingSec}s`,
            collapse_key: `${session.sessionId}_${type}`,
          },
        },
      };

      const res = await fetchImpl(fcmUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(fcmBody),
      });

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
      if (isInvalidOrUnregisteredTokenError(res.status, errBody)) {
        const removed = await removeInvalidDeviceRecord({
          db,
          receiverUid,
          deviceDoc: doc,
        });
        if (removed) {
          invalidTokensRemoved += 1;
        }
      }
    })
  );

  return {
    fcmDispatched: true,
    targetedReceiverCount: receiverUids.length,
    deliveredDeviceCount,
    invalidTokensRemoved,
  };
}
