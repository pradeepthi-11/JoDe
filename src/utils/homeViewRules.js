export const MAX_HOME_FRIENDS = 4;

/**
 * Extracts crisp 1-2 character monogram initials for avatar placeholders
 * when a friend or user does not have a profile image URL.
 */
export function getProfileInitials(displayName = '', fallbackHandle = '') {
  const cleanName = String(displayName || '').trim();
  if (cleanName) {
    const parts = cleanName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return cleanName.slice(0, 1).toUpperCase();
  }
  const cleanHandle = String(fallbackHandle || '').trim().replace(/^@+/, '');
  if (cleanHandle) {
    return cleanHandle.slice(0, 1).toUpperCase();
  }
  return 'J';
}

/**
 * Selects up to `maxCount` real accepted friends to display on the Home screen,
 * prioritizing currently selected recipients while preserving Firestore order.
 */
export function selectHomePreviewFriends(
  acceptedFriends = [],
  selectedFriends = [],
  maxCount = MAX_HOME_FRIENDS
) {
  const safeAccepted = Array.isArray(acceptedFriends)
    ? acceptedFriends.filter((item) => item && typeof item.uid === 'string' && item.uid)
    : [];
  const safeSelected = Array.isArray(selectedFriends)
    ? selectedFriends.filter((item) => item && typeof item.uid === 'string' && item.uid)
    : [];

  const limit = Number.isFinite(maxCount) && maxCount > 0 ? Math.floor(maxCount) : MAX_HOME_FRIENDS;
  const selectedUids = new Set(safeSelected.map((f) => f.uid));

  const seen = new Set();
  const prioritized = [];
  for (const friend of safeAccepted) {
    if (selectedUids.has(friend.uid) && !seen.has(friend.uid)) {
      seen.add(friend.uid);
      prioritized.push(friend);
    }
  }
  for (const friend of safeAccepted) {
    if (!seen.has(friend.uid)) {
      seen.add(friend.uid);
      prioritized.push(friend);
    }
  }

  const visibleFriends = prioritized.slice(0, limit);
  const totalCount = safeAccepted.length;
  const selectedCount = safeAccepted.filter((f) => selectedUids.has(f.uid)).length;

  return {
    visibleFriends,
    totalCount,
    selectedCount,
    hiddenCount: Math.max(0, totalCount - visibleFriends.length),
  };
}

/**
 * Orders all accepted friends for horizontal scrolling on the Home Friends card,
 * surfacing selected recipients first without truncating the full list.
 */
export function orderFriendsForHomePreview(
  acceptedFriends = [],
  selectedFriends = []
) {
  const safeAccepted = Array.isArray(acceptedFriends)
    ? acceptedFriends.filter((item) => item && typeof item.uid === 'string' && item.uid)
    : [];
  const safeSelected = Array.isArray(selectedFriends)
    ? selectedFriends.filter((item) => item && typeof item.uid === 'string' && item.uid)
    : [];
  const selectedUids = new Set(safeSelected.map((f) => f.uid));
  const seen = new Set();
  const ordered = [];

  for (const friend of safeAccepted) {
    if (selectedUids.has(friend.uid) && !seen.has(friend.uid)) {
      seen.add(friend.uid);
      ordered.push(friend);
    }
  }
  for (const friend of safeAccepted) {
    if (!seen.has(friend.uid)) {
      seen.add(friend.uid);
      ordered.push(friend);
    }
  }
  return ordered;
}

/**
 * Formats an accurate, non-fabricated summary for the Home Friends card header
 * using real Firestore friendship counts and selection state.
 */
export function formatHomeFriendsSummary({ totalCount = 0, selectedCount = 0 } = {}) {
  const safeTotal = Number.isFinite(totalCount) && totalCount > 0 ? Math.floor(totalCount) : 0;
  const safeSelected =
    Number.isFinite(selectedCount) && selectedCount > 0 ? Math.floor(selectedCount) : 0;

  if (safeTotal === 0) {
    return 'No friends yet';
  }
  if (safeSelected > 0) {
    return `${safeSelected} selected`;
  }
  return `${safeTotal} ${safeTotal === 1 ? 'friend' : 'friends'}`;
}

/**
 * Resolves the background mode to Coastal Neutral without animated photo overlays.
 */
export function resolveBackdropMode() {
  return {
    mode: 'coastal',
    shouldAnimate: false,
  };
}
