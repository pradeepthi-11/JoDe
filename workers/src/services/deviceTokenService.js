import { VALID_DEVICE_PLATFORMS } from '../constants/touchConfig.js';
import { ApiError } from '../utils/errors.js';

const DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;
const TOKEN_REGEX = /^\S{16,4096}$/;
const textEncoder = new TextEncoder();

function randomSecretHex(byteCount = 32) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(String(value))
  );
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Registers or rotates a device's FCM token strictly under the authenticated caller's UID.
 * Enforces cross-account token ownership checks so no user can claim or overwrite another user's token.
 */
export async function registerDeviceToken({ db, callerUid, body = {} }) {
  const claimedUid = body.uid ?? body.userId ?? body.ownerUid;
  if (claimedUid !== undefined && String(claimedUid) !== callerUid) {
    throw new ApiError(
      'Cannot register a device token for another user.',
      'uid-mismatch',
      403
    );
  }

  const deviceId = String(body.deviceId || '').trim();
  if (!DEVICE_ID_REGEX.test(deviceId)) {
    throw new ApiError(
      'Invalid deviceId format. Expected 4-64 alphanumeric, underscore, or hyphen characters.',
      'invalid-device-id',
      400
    );
  }

  const fcmToken = String(body.fcmToken || '').trim();
  if (!TOKEN_REGEX.test(fcmToken)) {
    throw new ApiError(
      'Invalid FCM device registration token.',
      'invalid-fcm-token',
      400
    );
  }

  const platform =
    body.platform === undefined
      ? 'android'
      : String(body.platform || '').trim().toLowerCase();
  if (!VALID_DEVICE_PLATFORMS.includes(platform)) {
    throw new ApiError(
      'Unsupported device platform.',
      'invalid-platform',
      400
    );
  }

  const tokenHash = await sha256Hex(fcmToken);
  const devicePath = `users/${callerUid}/devices/${deviceId}`;
  const claimPath = `fcmTokenClaims/${tokenHash}`;

  const docs = await db.batchGetDocuments([devicePath, claimPath]);
  const existingDevice = docs.get(devicePath);
  const existingClaim = docs.get(claimPath);

  if (existingClaim?.exists && existingClaim.data?.uid !== callerUid) {
    throw new ApiError(
      'This device token is currently registered to another user.',
      'token-ownership-conflict',
      403
    );
  }

  const writes = [];

  // Release stale claim if this caller's device rotated to a new FCM token
  const prevTokenHash = existingDevice?.exists
    ? existingDevice.data?.tokenHash
    : null;
  if (prevTokenHash && prevTokenHash !== tokenHash) {
    const oldClaimPath = `fcmTokenClaims/${prevTokenHash}`;
    const oldClaim = await db.getDocument(oldClaimPath);
    if (oldClaim?.exists && oldClaim.data?.uid === callerUid) {
      writes.push(
        db.makeDeleteWrite(oldClaimPath, {
          updateTime: oldClaim.updateTime,
        })
      );
    }
  }

  const deviceAuthSecret = randomSecretHex(32);
  const deviceSecretHash = await sha256Hex(deviceAuthSecret);

  writes.push(
    db.makeSetWrite(
      devicePath,
      {
        deviceId,
        uid: callerUid,
        fcmToken,
        tokenHash,
        deviceSecretHash,
        platform,
      },
      ['updatedAt'],
      existingDevice?.exists
        ? { updateTime: existingDevice.updateTime }
        : { exists: false }
    )
  );

  writes.push(
    db.makeSetWrite(
      claimPath,
      {
        tokenHash,
        uid: callerUid,
        deviceId,
      },
      ['updatedAt'],
      existingClaim?.exists
        ? { updateTime: existingClaim.updateTime }
        : { exists: false }
    )
  );

  await db.commit(writes);

  return {
    ok: true,
    device: {
      deviceId,
      platform,
      registered: true,
      deviceAuthSecret,
    },
  };
}

/**
 * Verifies per-device background credentials (issued at device registration and removed on logout)
 * so killed/backgrounded Android services can authenticate session verification/stop requests.
 */
export async function verifyDeviceCredentials({
  db,
  uid,
  deviceId,
  deviceSecret,
}) {
  const cleanUid = String(uid || '').trim();
  const cleanDeviceId = String(deviceId || '').trim();
  const cleanSecret = String(deviceSecret || '').trim();

  if (
    !cleanUid ||
    !DEVICE_ID_REGEX.test(cleanDeviceId) ||
    cleanSecret.length < 32
  ) {
    throw new ApiError(
      'Missing or invalid device authentication credentials.',
      'invalid-device-auth',
      401
    );
  }

  const deviceDoc = await db.getDocument(`users/${cleanUid}/devices/${cleanDeviceId}`);
  if (!deviceDoc?.exists || !deviceDoc.data) {
    throw new ApiError(
      'Device registration is no longer active.',
      'device-not-registered',
      401
    );
  }

  const storedHash = String(deviceDoc.data.deviceSecretHash || '');
  const candidateHash = await sha256Hex(cleanSecret);
  if (
    deviceDoc.data.uid !== cleanUid ||
    !timingSafeEqualHex(storedHash, candidateHash)
  ) {
    throw new ApiError(
      'Device credentials failed verification.',
      'invalid-device-auth',
      401
    );
  }

  return {
    uid: cleanUid,
    deviceId: cleanDeviceId,
  };
}

/**
 * Lists sanitized device metadata owned strictly by callerUid.
 * Never returns raw FCM tokens or other users' devices.
 */
export async function listCallerDevices({ db, callerUid, requestedUid }) {
  if (requestedUid && String(requestedUid) !== callerUid) {
    throw new ApiError(
      'Not authorized to access another user device list.',
      'forbidden-device-access',
      403
    );
  }

  const deviceDocs = await db.listDocuments(`users/${callerUid}/devices`);
  return {
    ok: true,
    uid: callerUid,
    devices: deviceDocs.map((doc) => ({
      deviceId: String(doc.data?.deviceId || doc.id),
      platform: String(doc.data?.platform || 'android'),
      updatedAt: doc.data?.updatedAt || doc.updateTime || null,
    })),
  };
}

/**
 * Removes only the caller's own device entry and its associated token claim.
 */
export async function unregisterDeviceToken({
  db,
  callerUid,
  deviceId,
  requestedUid,
}) {
  if (requestedUid && String(requestedUid) !== callerUid) {
    throw new ApiError(
      'Not authorized to remove another user device.',
      'forbidden-device-access',
      403
    );
  }

  const cleanDeviceId = String(deviceId || '').trim();
  if (!DEVICE_ID_REGEX.test(cleanDeviceId)) {
    throw new ApiError('Invalid deviceId.', 'invalid-device-id', 400);
  }

  const devicePath = `users/${callerUid}/devices/${cleanDeviceId}`;
  const existingDevice = await db.getDocument(devicePath);
  if (!existingDevice?.exists) {
    return { ok: true, removed: false, deviceId: cleanDeviceId };
  }

  if (existingDevice.data?.uid && existingDevice.data.uid !== callerUid) {
    throw new ApiError(
      'Not authorized to remove another user device.',
      'forbidden-device-access',
      403
    );
  }

  const writes = [
    db.makeDeleteWrite(devicePath, {
      updateTime: existingDevice.updateTime,
    }),
  ];

  const tokenHash = existingDevice.data?.tokenHash;
  if (typeof tokenHash === 'string' && tokenHash) {
    const claimPath = `fcmTokenClaims/${tokenHash}`;
    const claimDoc = await db.getDocument(claimPath);
    if (claimDoc?.exists && claimDoc.data?.uid === callerUid) {
      writes.push(
        db.makeDeleteWrite(claimPath, {
          updateTime: claimDoc.updateTime,
        })
      );
    }
  }

  await db.commit(writes);
  return { ok: true, removed: true, deviceId: cleanDeviceId };
}
