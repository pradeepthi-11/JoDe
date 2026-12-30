import {
  collection,
  deleteDoc,
  doc,
  getDocsFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { ref, set } from 'firebase/database';
import { auth, db, rtdb } from '../../firebase';
import { getWorkerBaseUrl } from '../constants/appConfig';
import {
  executeWorkerFetch,
  WORKER_REQUEST_TIMEOUT_MS,
} from '../utils/sessionRules';
import {
  buildPairId,
  FRIEND_REQUEST_STATUS,
  getSortedUserPair,
} from '../utils/friendRules';

function createFriendError(message, reason) {
  const err = new Error(message);
  err.isFriendError = true;
  err.reason = reason;
  return err;
}

export function mapFriendError(error) {
  if (error?.isFriendError || error?.isSessionError) {
    return error.message;
  }
  const code = error?.code || '';
  switch (code) {
    case 'permission-denied':
      return 'Permission denied by Firestore security rules. Make sure your updated firestore.rules are published in Firebase Console.';
    case 'unavailable':
    case 'network-request-failed':
    case 'deadline-exceeded':
      return 'Unable to reach Firestore right now. Check your internet connection and try again.';
    case 'aborted':
      return 'That friend action conflicted with another update. Please try again.';
    case 'unauthenticated':
      return 'Please sign in to manage friend requests.';
    default:
      return error?.message || 'Unable to complete that friend action right now.';
  }
}

/**
 * Subscribes in real time to all friendRequests involving currentUid.
 */
export function subscribeToFriendRequests(currentUid, onData, onError) {
  if (!currentUid) {
    onData([]);
    return () => {};
  }

  const q = query(
    collection(db, 'friendRequests'),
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
 * Subscribes in real time to all mutual friendships for currentUid.
 */
export function subscribeToFriendships(currentUid, onData, onError) {
  if (!currentUid) {
    onData([]);
    return () => {};
  }

  const q = query(
    collection(db, 'friendships'),
    where('userIds', 'array-contains', currentUid)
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
 * Forces a fresh server read of all friendRequests involving currentUid.
 */
export async function fetchFriendRequestsSnapshot(currentUid) {
  if (!currentUid) return [];
  const q = query(
    collection(db, 'friendRequests'),
    where('participantIds', 'array-contains', currentUid)
  );
  const snapshot = await getDocsFromServer(q);
  return snapshot.docs.map((docSnap) => ({
    id: docSnap.id,
    ...docSnap.data(),
  }));
}

/**
 * Forces a fresh server read of all mutual friendships for currentUid.
 */
export async function fetchFriendshipsSnapshot(currentUid) {
  if (!currentUid) return [];
  const q = query(
    collection(db, 'friendships'),
    where('userIds', 'array-contains', currentUid)
  );
  const snapshot = await getDocsFromServer(q);
  return snapshot.docs.map((docSnap) => ({
    id: docSnap.id,
    ...docSnap.data(),
  }));
}

/**
 * Sends a friend request atomically from currentUserProfile -> targetProfile.
 * Rejects self-requests, duplicate pending requests, incoming pending requests,
 * and existing mutual friendships.
 */
export async function sendFriendRequest({
  currentUserProfile,
  targetProfile,
}) {
  const callerUid = currentUserProfile?.uid || auth.currentUser?.uid || null;
  if (!callerUid || !currentUserProfile?.joDeId) {
    throw createFriendError(
      'Your JoDe profile must finish loading before sending requests.',
      'unauthenticated'
    );
  }
  if (!targetProfile?.uid || !targetProfile?.joDeId) {
    throw createFriendError(
      'Invalid recipient profile.',
      'invalid-recipient'
    );
  }
  if (callerUid === targetProfile.uid) {
    throw createFriendError(
      'You cannot send a friend request to yourself.',
      'self-request'
    );
  }

  const pairId = buildPairId(callerUid, targetProfile.uid);
  const participantIds = getSortedUserPair(callerUid, targetProfile.uid);

  const workerUrl = getWorkerBaseUrl();
  if (workerUrl && auth.currentUser?.uid === callerUid) {
    const idToken = await auth.currentUser.getIdToken();
    const res = await executeWorkerFetch({
      url: `${workerUrl}/v1/friend-requests`,
      method: 'POST',
      idToken,
      body: {
        targetUid: targetProfile.uid,
        targetJoDeId: targetProfile.joDeId,
      },
      timeoutMs: WORKER_REQUEST_TIMEOUT_MS,
      verifyBeforeDispatch: () => auth.currentUser?.uid === callerUid,
    });
    return {
      pairId: res?.pairId || pairId,
      status: res?.status || FRIEND_REQUEST_STATUS.PENDING,
      delivery: res?.delivery || null,
    };
  }

  return runTransaction(db, async (transaction) => {
    const reqRef = doc(db, 'friendRequests', pairId);
    const friendshipRef = doc(db, 'friendships', pairId);
    const senderDirRef = doc(db, 'joDeIds', currentUserProfile.joDeId);
    const receiverDirRef = doc(db, 'joDeIds', targetProfile.joDeId);

    const reqSnap = await transaction.get(reqRef);
    const friendshipSnap = await transaction.get(friendshipRef);
    const senderDirSnap = await transaction.get(senderDirRef);
    const receiverDirSnap = await transaction.get(receiverDirRef);

    if (friendshipSnap.exists()) {
      throw createFriendError(
        `You and @${targetProfile.joDeId} are already friends.`,
        'already-friends'
      );
    }

    if (reqSnap.exists()) {
      const existing = reqSnap.data();
      if (existing?.status === FRIEND_REQUEST_STATUS.PENDING) {
        if (existing.senderUid === callerUid) {
          throw createFriendError(
            `Friend request already sent to @${targetProfile.joDeId}.`,
            'duplicate-pending'
          );
        }
        throw createFriendError(
          `@${targetProfile.joDeId} has already sent you a friend request. Accept or decline it.`,
          'incoming-pending'
        );
      }
    }

    if (!senderDirSnap.exists() || senderDirSnap.data()?.uid !== callerUid) {
      throw createFriendError(
        'Your JoDe ID directory entry could not be verified.',
        'sender-invalid'
      );
    }
    if (
      !receiverDirSnap.exists() ||
      receiverDirSnap.data()?.uid !== targetProfile.uid
    ) {
      throw createFriendError(
        'This user no longer holds that JoDe ID. Search again to refresh.',
        'receiver-stale'
      );
    }

    const rawSenderDirName = senderDirSnap.data()?.displayName;
    const senderDisplayName =
      typeof rawSenderDirName === 'string' && rawSenderDirName.length > 0
        ? rawSenderDirName
        : String(currentUserProfile.displayName || '').trim() || 'JoDe Member';

    const rawReceiverDirName = receiverDirSnap.data()?.displayName;
    const receiverDisplayName =
      typeof rawReceiverDirName === 'string' && rawReceiverDirName.length > 0
        ? rawReceiverDirName
        : String(targetProfile.displayName || '').trim() || 'JoDe Member';

    const payload = {
      pairId,
      participantIds,
      senderUid: callerUid,
      receiverUid: targetProfile.uid,
      senderJoDeId: currentUserProfile.joDeId,
      senderDisplayName,
      receiverJoDeId: targetProfile.joDeId,
      receiverDisplayName,
      status: FRIEND_REQUEST_STATUS.PENDING,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (reqSnap.exists()) {
      transaction.update(reqRef, payload);
    } else {
      transaction.set(reqRef, payload);
    }

    return {
      pairId,
      status: FRIEND_REQUEST_STATUS.PENDING,
    };
  });
}

/**
 * Receiver accepts a pending request and atomically establishes mutual friendship.
 */
export async function acceptFriendRequest({ pairId, currentUid }) {
  const callerUid = currentUid || auth.currentUser?.uid || null;
  if (!callerUid || !pairId) {
    throw createFriendError(
      'Please sign in to accept friend requests.',
      'unauthenticated'
    );
  }

  return runTransaction(db, async (transaction) => {
    const reqRef = doc(db, 'friendRequests', pairId);
    const friendshipRef = doc(db, 'friendships', pairId);

    const reqSnap = await transaction.get(reqRef);
    const friendshipSnap = await transaction.get(friendshipRef);

    if (!reqSnap.exists()) {
      throw createFriendError(
        'This friend request no longer exists.',
        'not-found'
      );
    }

    const reqData = reqSnap.data();
    if (reqData.receiverUid !== callerUid) {
      throw createFriendError(
        'Only the recipient can accept this friend request.',
        'not-receiver'
      );
    }
    if (friendshipSnap.exists()) {
      throw createFriendError('You are already friends.', 'already-friends');
    }
    if (reqData.status !== FRIEND_REQUEST_STATUS.PENDING) {
      throw createFriendError(
        'This friend request is no longer pending.',
        'not-pending'
      );
    }

    const sortedIds = getSortedUserPair(reqData.senderUid, reqData.receiverUid);
    const isSenderUser1 = sortedIds[0] === reqData.senderUid;

    transaction.update(reqRef, {
      status: FRIEND_REQUEST_STATUS.ACCEPTED,
      updatedAt: serverTimestamp(),
    });

    transaction.set(friendshipRef, {
      friendshipId: pairId,
      userIds: sortedIds,
      user1Uid: sortedIds[0],
      user1JoDeId: isSenderUser1
        ? reqData.senderJoDeId
        : reqData.receiverJoDeId,
      user1DisplayName: isSenderUser1
        ? reqData.senderDisplayName
        : reqData.receiverDisplayName,
      user2Uid: sortedIds[1],
      user2JoDeId: isSenderUser1
        ? reqData.receiverJoDeId
        : reqData.senderJoDeId,
      user2DisplayName: isSenderUser1
        ? reqData.receiverDisplayName
        : reqData.senderDisplayName,
      initiatedBy: reqData.senderUid,
      status: FRIEND_REQUEST_STATUS.ACCEPTED,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return { pairId, status: FRIEND_REQUEST_STATUS.ACCEPTED };
  });
}

/**
 * Receiver declines a pending incoming friend request.
 */
export async function declineFriendRequest({ pairId, currentUid }) {
  const callerUid = currentUid || auth.currentUser?.uid || null;
  if (!callerUid || !pairId) {
    throw createFriendError(
      'Please sign in to decline friend requests.',
      'unauthenticated'
    );
  }

  return runTransaction(db, async (transaction) => {
    const reqRef = doc(db, 'friendRequests', pairId);
    const reqSnap = await transaction.get(reqRef);

    if (!reqSnap.exists()) {
      throw createFriendError(
        'This friend request no longer exists.',
        'not-found'
      );
    }

    const reqData = reqSnap.data();
    if (reqData.receiverUid !== callerUid) {
      throw createFriendError(
        'Only the recipient can decline this friend request.',
        'not-receiver'
      );
    }
    if (reqData.status !== FRIEND_REQUEST_STATUS.PENDING) {
      throw createFriendError(
        'This friend request is no longer pending.',
        'not-pending'
      );
    }

    transaction.update(reqRef, {
      status: FRIEND_REQUEST_STATUS.DECLINED,
      updatedAt: serverTimestamp(),
    });

    return { pairId, status: FRIEND_REQUEST_STATUS.DECLINED };
  });
}

/**
 * Sender cancels an outgoing pending friend request.
 */
export async function cancelFriendRequest({ pairId, currentUid }) {
  const callerUid = currentUid || auth.currentUser?.uid || null;
  if (!callerUid || !pairId) {
    throw createFriendError(
      'Please sign in to cancel friend requests.',
      'unauthenticated'
    );
  }

  return runTransaction(db, async (transaction) => {
    const reqRef = doc(db, 'friendRequests', pairId);
    const reqSnap = await transaction.get(reqRef);

    if (!reqSnap.exists()) {
      throw createFriendError(
        'This friend request no longer exists.',
        'not-found'
      );
    }

    const reqData = reqSnap.data();
    if (reqData.senderUid !== callerUid) {
      throw createFriendError(
        'Only the sender can cancel this outgoing request.',
        'not-sender'
      );
    }
    if (reqData.status !== FRIEND_REQUEST_STATUS.PENDING) {
      throw createFriendError(
        'This friend request is no longer pending.',
        'not-pending'
      );
    }

    transaction.update(reqRef, {
      status: FRIEND_REQUEST_STATUS.CANCELLED,
      updatedAt: serverTimestamp(),
    });

    return { pairId, status: FRIEND_REQUEST_STATUS.CANCELLED };
  });
}

/**
 * Removes a mutual friendship document (either participant).
 */
export async function removeFriendship({ friendshipId }) {
  if (!friendshipId) {
    throw createFriendError('Invalid friendship ID.', 'invalid-id');
  }
  await deleteDoc(doc(db, 'friendships', friendshipId));

  const callerUid = auth.currentUser?.uid;
  const parts = String(friendshipId).split('_');
  if (rtdb && callerUid && parts.length === 2) {
    const otherUid =
      parts[0] === callerUid ? parts[1] : parts[1] === callerUid ? parts[0] : '';
    if (otherUid) {
      Promise.all([
        set(ref(rtdb, `friendLinks/${callerUid}/${otherUid}`), null).catch(
          () => {}
        ),
        set(ref(rtdb, `friendLinks/${otherUid}/${callerUid}`), null).catch(
          () => {}
        ),
      ]).catch(() => {});
    }
  }
}
