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

const EMAIL_LIKE_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Resolves a friend's real saved profile display name without ever falling back
 * to Firebase UIDs, JoDe IDs, email addresses, or fabricated names.
 */
export function resolveFriendDisplayName(friend = null) {
  if (!friend || typeof friend !== 'object') return 'JoDe Friend';
  const uid = String(friend.uid || '').trim();
  const joDeId = String(friend.joDeId || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();

  const candidates = [friend.displayName, friend.fullName, friend.name];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim().replace(/\s+/g, ' ');
    if (!cleaned) continue;
    if (uid && cleaned === uid) continue;
    if (joDeId && cleaned.replace(/^@+/, '').toLowerCase() === joDeId) continue;
    if (EMAIL_LIKE_REGEX.test(cleaned)) continue;
    return cleaned;
  }
  return 'JoDe Friend';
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
    displayName: resolveFriendDisplayName({
      uid: friendUid,
      joDeId: friendJoDeId,
      displayName: friendDisplayName,
    }),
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

/**
 * Resolves a notification-targeted friend request ID into an actionable state or a
 * calm non-error status notice if the request was already accepted, declined, or cancelled.
 */
export function resolveFocusedFriendRequest({
  requestId = '',
  incomingRequests = [],
  sentRequests = [],
  friendRequests = [],
  friendships = [],
  currentUid = null,
}) {
  const cleanId = String(requestId || '').trim();
  if (!cleanId) {
    return { hasTarget: false, preferredSection: 'incoming', state: 'none', request: null, notice: '' };
  }

  const matchesId = (item) =>
    item && (item.pairId === cleanId || item.id === cleanId || item.friendshipId === cleanId);

  const incomingMatch = incomingRequests.find(matchesId) || null;
  if (incomingMatch) {
    return {
      hasTarget: true,
      preferredSection: 'incoming',
      state: 'pending_incoming',
      request: incomingMatch,
      notice: '',
    };
  }

  const sentMatch = sentRequests.find(matchesId) || null;
  if (sentMatch) {
    return {
      hasTarget: true,
      preferredSection: 'sent',
      state: 'pending_sent',
      request: sentMatch,
      notice: '',
    };
  }

  const friendshipMatch = friendships.find(matchesId) || null;
  if (friendshipMatch) {
    const profile = currentUid
      ? extractFriendProfile(friendshipMatch, currentUid)
      : null;
    const notice = profile?.joDeId
      ? `You and @${profile.joDeId} are already friends.`
      : 'You are already friends.';
    return {
      hasTarget: true,
      preferredSection: 'incoming',
      state: 'accepted',
      request: null,
      notice,
    };
  }

  const rawMatch = friendRequests.find(matchesId) || null;
  if (rawMatch) {
    switch (rawMatch.status) {
      case FRIEND_REQUEST_STATUS.ACCEPTED: {
        const handle =
          rawMatch.senderUid === currentUid
            ? rawMatch.receiverJoDeId
            : rawMatch.senderJoDeId;
        return {
          hasTarget: true,
          preferredSection: 'incoming',
          state: 'accepted',
          request: rawMatch,
          notice: handle
            ? `You and @${handle} are already friends.`
            : 'This friend request was already accepted.',
        };
      }
      case FRIEND_REQUEST_STATUS.DECLINED:
        return {
          hasTarget: true,
          preferredSection: 'incoming',
          state: 'declined',
          request: rawMatch,
          notice: 'This friend request has already been declined.',
        };
      case FRIEND_REQUEST_STATUS.CANCELLED:
        return {
          hasTarget: true,
          preferredSection: 'incoming',
          state: 'cancelled',
          request: rawMatch,
          notice: 'This friend request was cancelled by the sender.',
        };
      default:
        break;
    }
  }

  return {
    hasTarget: true,
    preferredSection: 'incoming',
    state: 'missing',
    request: null,
    notice: 'This friend request is no longer pending.',
  };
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
