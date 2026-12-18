import { buildPairId } from '../constants/touchConfig.js';
import { ApiError } from '../utils/errors.js';
import { dispatchFriendRequestFcmMessage } from './fcmService.js';

function getSortedPair(uidA, uidB) {
  return uidA < uidB ? [uidA, uidB] : [uidB, uidA];
}

function resolveShowSenderName(senderPrefDoc, receiverPrefDoc) {
  const senderMode = String(senderPrefDoc?.data?.incomingPermissionMode || 'all');
  const receiverMode = String(receiverPrefDoc?.data?.incomingPermissionMode || 'all');
  if (senderMode === 'nobody' || receiverMode === 'nobody') {
    return false;
  }
  if (
    senderPrefDoc?.data?.hideIdentityInRequests === true ||
    senderPrefDoc?.data?.previewEnabled === false ||
    receiverPrefDoc?.data?.previewEnabled === false
  ) {
    return false;
  }
  return true;
}

/**
 * Creates a pending friend request atomically via Firestore REST after validating
 * Firebase-authenticated caller identity, recipient existence, non-duplicate status,
 * and JoDe ID mappings, then dispatches FCM strictly to the receiver's devices.
 */
export async function createFriendRequestViaWorker({
  db,
  callerUid,
  body = {},
  nowMs = Date.now(),
  fcm = null,
}) {
  const claimedSender = body.senderUid ?? body.uid ?? body.userId;
  if (claimedSender !== undefined && String(claimedSender) !== callerUid) {
    throw new ApiError(
      'Cannot send a friend request on behalf of another user.',
      'sender-spoof-rejected',
      403
    );
  }

  const targetUid = String(body.targetUid || body.receiverUid || '').trim();
  if (!targetUid || targetUid.includes('_') || targetUid.includes('/')) {
    throw new ApiError('Invalid recipient profile.', 'invalid-recipient', 400);
  }
  if (targetUid === callerUid) {
    throw new ApiError(
      'You cannot send a friend request to yourself.',
      'self-request',
      400
    );
  }

  const pairId = buildPairId(callerUid, targetUid);
  const participantIds = getSortedPair(callerUid, targetUid);
  const reqPath = `friendRequests/${pairId}`;
  const friendshipPath = `friendships/${pairId}`;
  const senderUserPath = `users/${callerUid}`;
  const receiverUserPath = `users/${targetUid}`;
  const senderPrefPath = `userPreferences/${callerUid}`;
  const receiverPrefPath = `userPreferences/${targetUid}`;

  const baseDocs = await db.batchGetDocuments([
    senderUserPath,
    receiverUserPath,
    reqPath,
    friendshipPath,
    senderPrefPath,
    receiverPrefPath,
  ]);

  const senderUserDoc = baseDocs.get(senderUserPath);
  const receiverUserDoc = baseDocs.get(receiverUserPath);
  const senderJoDeId = String(senderUserDoc?.data?.joDeId || '').trim().toLowerCase();
  const receiverJoDeId = String(
    receiverUserDoc?.data?.joDeId || ''
  )
    .trim()
    .toLowerCase();

  if (!senderUserDoc?.exists || !senderJoDeId) {
    throw new ApiError(
      'Your JoDe profile must finish setup before sending friend requests.',
      'sender-invalid',
      400
    );
  }
  if (!receiverUserDoc?.exists || !receiverJoDeId) {
    throw new ApiError(
      'The selected user could not be found.',
      'recipient-not-found',
      404
    );
  }

  const claimedTargetJoDeId = String(body.targetJoDeId || '')
    .trim()
    .toLowerCase();
  if (claimedTargetJoDeId && claimedTargetJoDeId !== receiverJoDeId) {
    throw new ApiError(
      'This user no longer holds that JoDe ID. Search again to refresh.',
      'receiver-stale',
      409
    );
  }

  const friendshipDoc = baseDocs.get(friendshipPath);
  if (friendshipDoc?.exists) {
    throw new ApiError(
      `You and @${receiverJoDeId} are already friends.`,
      'already-friends',
      409
    );
  }

  const dirDocs = await db.batchGetDocuments([
    `joDeIds/${senderJoDeId}`,
    `joDeIds/${receiverJoDeId}`,
  ]);
  const senderDirDoc = dirDocs.get(`joDeIds/${senderJoDeId}`);
  const receiverDirDoc = dirDocs.get(`joDeIds/${receiverJoDeId}`);
  if (!senderDirDoc?.exists || senderDirDoc.data?.uid !== callerUid) {
    throw new ApiError(
      'Your JoDe ID directory entry could not be verified.',
      'sender-invalid',
      403
    );
  }
  if (!receiverDirDoc?.exists || receiverDirDoc.data?.uid !== targetUid) {
    throw new ApiError(
      'This user no longer holds that JoDe ID. Search again to refresh.',
      'receiver-stale',
      409
    );
  }

  const existingReqDoc = baseDocs.get(reqPath);
  if (existingReqDoc?.exists && existingReqDoc.data?.status === 'pending') {
    if (existingReqDoc.data.senderUid === callerUid) {
      throw new ApiError(
        `Friend request already sent to @${receiverJoDeId}.`,
        'duplicate-pending',
        409
      );
    }
    throw new ApiError(
      `@${receiverJoDeId} has already sent you a friend request. Accept or decline it.`,
      'incoming-pending',
      409
    );
  }

  const senderDisplayName =
    String(senderDirDoc.data?.displayName || senderUserDoc.data?.displayName || '')
      .trim()
      .slice(0, 80) || 'JoDe Member';
  const receiverDisplayName =
    String(
      receiverDirDoc.data?.displayName || receiverUserDoc.data?.displayName || ''
    )
      .trim()
      .slice(0, 80) || 'JoDe Member';

  const payload = {
    pairId,
    participantIds,
    senderUid: callerUid,
    receiverUid: targetUid,
    senderJoDeId,
    senderDisplayName,
    receiverJoDeId,
    receiverDisplayName,
    status: 'pending',
  };

  try {
    await db.commit([
      db.makeSetWrite(
        reqPath,
        payload,
        ['createdAt', 'updatedAt'],
        existingReqDoc?.exists
          ? { updateTime: existingReqDoc.updateTime }
          : { exists: false }
      ),
    ]);
  } catch (err) {
    if (err?.code === 'firestore-conflict') {
      // Re-read cleanly to surface accurate conflict error without sending duplicate FCM
      const latest = await db.getDocument(reqPath);
      if (latest?.exists && latest.data?.status === 'pending') {
        if (latest.data.senderUid === callerUid) {
          throw new ApiError(
            `Friend request already sent to @${receiverJoDeId}.`,
            'duplicate-pending',
            409
          );
        }
        throw new ApiError(
          `@${receiverJoDeId} has already sent you a friend request. Accept or decline it.`,
          'incoming-pending',
          409
        );
      }
      throw new ApiError(
        'That friend request conflicted with another update. Please try again.',
        'request-conflict',
        409
      );
    }
    throw err;
  }

  const createdRequest = {
    ...payload,
    createdAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
  };

  const showSenderName = resolveShowSenderName(
    baseDocs.get(senderPrefPath),
    baseDocs.get(receiverPrefPath)
  );

  let delivery = {
    mode: 'fcm-v1',
    fcmDispatched: false,
    targetedReceiverCount: 1,
    deliveredDeviceCount: 0,
    invalidTokensRemoved: 0,
  };

  if (fcm) {
    delivery = {
      mode: 'fcm-v1',
      ...(await dispatchFriendRequestFcmMessage({
        db,
        projectId: fcm.projectId,
        getFcmAccessToken: fcm.getFcmAccessToken,
        fetchImpl: fcm.fetchImpl,
        friendRequest: createdRequest,
        showSenderName,
        nowMs,
      })),
    };
  }

  return {
    ok: true,
    pairId,
    status: 'pending',
    request: createdRequest,
    delivery,
  };
}
