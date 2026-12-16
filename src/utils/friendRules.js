import { toMillis } from './joDeIdRules.js';

export const FRIEND_REQUEST_STATUS = {
  PENDING: 'pending',
  ACCEPTED: 'accepted',
  DECLINED: 'declined',
  CANCELLED: 'cancelled',
};

/**
 * Builds a canonical pair ID for two distinct users regardless of order:
 * min(uidA, uidB) + "_" + max(uidA, uidB).
 */
export function buildPairId(uidA, uidB) {
  const a = String(uidA || '').trim();
  const b = String(uidB || '').trim();
  if (!a || !b || a === b) {
    throw new Error('Two distinct user IDs are required.');
  }
  if (a.includes('_') || b.includes('_')) {
    throw new Error('User IDs cannot contain underscores.');
  }
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

export function getSortedUserPair(uidA, uidB) {
  const a = String(uidA || '').trim();
  const b = String(uidB || '').trim();
  if (!a || !b || a === b) {
    throw new Error('Two distinct user IDs are required.');
  }
  return a < b ? [a, b] : [b, a];
}

/**
 * Determines the relationship state between the signed-in user and a target user
 * from live friendRequests and friendships lists.
 */
export function getRelationshipWithUser({
  currentUid,
  targetUid,
  friendships = [],
  friendRequests = [],
}) {
  if (!currentUid || !targetUid) {
    return { status: 'none', request: null, friendship: null };
  }
  if (currentUid === targetUid) {
    return { status: 'self', request: null, friendship: null };
  }

  let pairId;
  try {
    pairId = buildPairId(currentUid, targetUid);
  } catch {
    return { status: 'none', request: null, friendship: null };
  }

  const friendship = friendships.find(
    (item) =>
      item.friendshipId === pairId ||
      item.id === pairId ||
      (Array.isArray(item.userIds) &&
        item.userIds.includes(currentUid) &&
        item.userIds.includes(targetUid))
  );
  if (friendship) {
    return { status: 'friends', request: null, friendship };
  }

  const request = friendRequests.find(
    (item) => item.pairId === pairId || item.id === pairId
  );
  if (request && request.status === FRIEND_REQUEST_STATUS.PENDING) {
    if (request.senderUid === currentUid) {
      return { status: 'outgoing_pending', request, friendship: null };
    }
    if (request.receiverUid === currentUid) {
      return { status: 'incoming_pending', request, friendship: null };
    }
  }

  return { status: 'none', request: request || null, friendship: null };
}

/**
 * Extracts incoming pending requests, sent pending requests, and accepted friend
 * summaries sorted newest-first without requiring composite Firestore indexes.
 */
export function partitionFriendRequests(friendRequests = [], currentUid) {
  const incoming = [];
  const sent = [];

  for (const req of friendRequests) {
    if (!req || req.status !== FRIEND_REQUEST_STATUS.PENDING) continue;
    if (req.receiverUid === currentUid) {
      incoming.push(req);
    } else if (req.senderUid === currentUid) {
      sent.push(req);
    }
  }

  const byRecentDesc = (a, b) => {
    const aMs = toMillis(a.updatedAt) || toMillis(a.createdAt) || 0;
    const bMs = toMillis(b.updatedAt) || toMillis(b.createdAt) || 0;
    return bMs - aMs;
  };

  incoming.sort(byRecentDesc);
  sent.sort(byRecentDesc);

  return { incoming, sent };
}

/**
 * Maps a mutual friendship document to the friend's public display details
 * relative to currentUid.
 */
export function extractFriendProfile(friendship, currentUid) {
  if (!friendship || !currentUid) return null;

  let friendUid = null;
  let friendJoDeId = null;
  let friendDisplayName = null;

  if (friendship.user1Uid === currentUid) {
    friendUid = friendship.user2Uid;
    friendJoDeId = friendship.user2JoDeId;
    friendDisplayName = friendship.user2DisplayName;
  } else if (friendship.user2Uid === currentUid) {
    friendUid = friendship.user1Uid;
    friendJoDeId = friendship.user1JoDeId;
    friendDisplayName = friendship.user1DisplayName;
  } else if (
    Array.isArray(friendship.userIds) &&
    friendship.userIds.includes(currentUid)
  ) {
    friendUid = friendship.userIds.find((uid) => uid && uid !== currentUid) || null;
  }

  if (!friendUid || friendUid === currentUid || !friendJoDeId) return null;

  return {
    friendshipId: friendship.friendshipId || friendship.id,
    uid: friendUid,
    joDeId: friendJoDeId,
    displayName: friendDisplayName || 'JoDe Member',
    createdAt: friendship.createdAt || null,
    updatedAt: friendship.updatedAt || null,
  };
}

/**
 * Extracts and deduplicates accepted friends for currentUid sorted alphabetically.
 */
export function buildAcceptedFriendsList(friendships = [], currentUid) {
  if (!currentUid || !Array.isArray(friendships)) return [];

  const byUid = new Map();
  for (const item of friendships) {
    const profile = extractFriendProfile(item, currentUid);
    if (!profile) continue;
    const prev = byUid.get(profile.uid);
    if (!prev) {
      byUid.set(profile.uid, profile);
      continue;
    }
    const prevMs = toMillis(prev.updatedAt) || toMillis(prev.createdAt) || 0;
    const nextMs = toMillis(profile.updatedAt) || toMillis(profile.createdAt) || 0;
    if (nextMs >= prevMs) {
      byUid.set(profile.uid, profile);
    }
  }

  return Array.from(byUid.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName)
  );
}

export function formatSyncTimestamp(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  const hours24 = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 || 12;
  return `Updated ${hours12}:${minutes} ${period}`;
}
