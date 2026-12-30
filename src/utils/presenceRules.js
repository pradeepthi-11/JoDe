export const PRESENCE_STATUS = {
  ONLINE: 'online',
  AWAY: 'away',
  OFFLINE: 'offline',
  CONNECTING: 'connecting',
  UNKNOWN: 'unknown',
};

export const PRESENCE_COLORS = {
  online: '#1E9E63',
  away: '#5E8E89',
  offline: '#9FA9A6',
  connecting: '#B8C2BF',
  unknown: '#B8C2BF',
};

export const STALE_OFFLINE_DEVICE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

/**
 * Computes the single-device presence payload derived strictly from
 * RTDB `.info/connected` and React Native AppState (foreground vs background).
 */
export function buildDevicePresenceState({
  isConnected = false,
  appState = 'active',
} = {}) {
  if (!isConnected) {
    return {
      state: PRESENCE_STATUS.OFFLINE,
      connected: false,
    };
  }
  return {
    state: appState === 'active' ? PRESENCE_STATUS.ONLINE : PRESENCE_STATUS.AWAY,
    connected: true,
  };
}

/**
 * Aggregates multi-device presence records under `presence/{uid}/devices`
 * so one device disconnecting or entering background never marks the whole
 * account offline while another device remains active/connected.
 */
export function aggregateAccountPresence(
  devicesMap = null,
  {
    subscriptionReady = true,
    hasError = false,
    accessDenied = false,
  } = {}
) {
  if (accessDenied) {
    return {
      status: PRESENCE_STATUS.UNKNOWN,
      lastChangedMs: null,
      activeDeviceCount: 0,
      knownDeviceCount: 0,
    };
  }

  if (!subscriptionReady && (!devicesMap || typeof devicesMap !== 'object')) {
    return {
      status: PRESENCE_STATUS.CONNECTING,
      lastChangedMs: null,
      activeDeviceCount: 0,
      knownDeviceCount: 0,
    };
  }

  if (hasError && (!devicesMap || typeof devicesMap !== 'object')) {
    return {
      status: PRESENCE_STATUS.UNKNOWN,
      lastChangedMs: null,
      activeDeviceCount: 0,
      knownDeviceCount: 0,
    };
  }

  if (!devicesMap || typeof devicesMap !== 'object') {
    return {
      status: PRESENCE_STATUS.UNKNOWN,
      lastChangedMs: null,
      activeDeviceCount: 0,
      knownDeviceCount: 0,
    };
  }

  const entries = Object.values(devicesMap).filter(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      typeof entry.state === 'string' &&
      (entry.state === 'online' || entry.state === 'away' || entry.state === 'offline')
  );

  if (entries.length === 0) {
    return {
      status: PRESENCE_STATUS.UNKNOWN,
      lastChangedMs: null,
      activeDeviceCount: 0,
      knownDeviceCount: 0,
    };
  }

  let hasOnline = false;
  let hasAway = false;
  let onlineLatestMs = null;
  let awayLatestMs = null;
  let overallLatestMs = null;
  let activeDeviceCount = 0;

  for (const device of entries) {
    const ts =
      typeof device.lastChanged === 'number' &&
      Number.isFinite(device.lastChanged) &&
      device.lastChanged > 0
        ? device.lastChanged
        : null;

    if (ts !== null && (overallLatestMs === null || ts > overallLatestMs)) {
      overallLatestMs = ts;
    }

    if (device.connected === true && device.state === PRESENCE_STATUS.ONLINE) {
      hasOnline = true;
      activeDeviceCount += 1;
      if (ts !== null && (onlineLatestMs === null || ts > onlineLatestMs)) {
        onlineLatestMs = ts;
      }
    } else if (device.connected === true && device.state === PRESENCE_STATUS.AWAY) {
      hasAway = true;
      activeDeviceCount += 1;
      if (ts !== null && (awayLatestMs === null || ts > awayLatestMs)) {
        awayLatestMs = ts;
      }
    }
  }

  if (hasOnline) {
    return {
      status: PRESENCE_STATUS.ONLINE,
      lastChangedMs: onlineLatestMs ?? overallLatestMs,
      activeDeviceCount,
      knownDeviceCount: entries.length,
    };
  }

  if (hasAway) {
    return {
      status: PRESENCE_STATUS.AWAY,
      lastChangedMs: awayLatestMs ?? overallLatestMs,
      activeDeviceCount,
      knownDeviceCount: entries.length,
    };
  }

  return {
    status: PRESENCE_STATUS.OFFLINE,
    lastChangedMs: overallLatestMs,
    activeDeviceCount: 0,
    knownDeviceCount: entries.length,
  };
}

/**
 * Formats a concise human-readable relative activity duration from a
 * server-confirmed timestamp without fabricating times when unavailable.
 */
export function formatRelativePresenceTime(lastChangedMs, nowMs = Date.now()) {
  if (
    typeof lastChangedMs !== 'number' ||
    !Number.isFinite(lastChangedMs) ||
    lastChangedMs <= 0 ||
    typeof nowMs !== 'number' ||
    !Number.isFinite(nowMs)
  ) {
    return '';
  }

  const diffMs = Math.max(0, nowMs - lastChangedMs);
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) {
    return 'just now';
  }
  if (diffMin < 60) {
    return `${diffMin} min ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} ${diffDays === 1 ? 'day' : 'days'} ago`;
}

/**
 * Produces compact dot color & status text for FriendsScreen and RecipientSelectionScreen.
 */
export function formatFriendPresenceDisplay(
  presenceRecord = null,
  nowMs = Date.now()
) {
  const status = presenceRecord?.status || PRESENCE_STATUS.UNKNOWN;
  const lastChangedMs = presenceRecord?.lastChangedMs ?? null;
  const relative = formatRelativePresenceTime(lastChangedMs, nowMs);

  switch (status) {
    case PRESENCE_STATUS.ONLINE:
      return {
        status: PRESENCE_STATUS.ONLINE,
        dotColor: PRESENCE_COLORS.online,
        statusText: 'Online now',
      };
    case PRESENCE_STATUS.AWAY:
      return {
        status: PRESENCE_STATUS.AWAY,
        dotColor: PRESENCE_COLORS.away,
        statusText: relative ? `Away · Last active ${relative}` : 'Away',
      };
    case PRESENCE_STATUS.OFFLINE:
      return {
        status: PRESENCE_STATUS.OFFLINE,
        dotColor: PRESENCE_COLORS.offline,
        statusText: relative ? `Offline · Last seen ${relative}` : 'Offline',
      };
    case PRESENCE_STATUS.CONNECTING:
      return {
        status: PRESENCE_STATUS.CONNECTING,
        dotColor: PRESENCE_COLORS.connecting,
        statusText: 'Connecting...',
      };
    case PRESENCE_STATUS.UNKNOWN:
    default:
      return {
        status: PRESENCE_STATUS.UNKNOWN,
        dotColor: PRESENCE_COLORS.unknown,
        statusText: 'Unknown',
      };
  }
}

/**
 * Computes minimal RTDB `friendLinks/{currentUid}` grant/revoke updates
 * aligned with accepted Firestore friendships.
 */
export function diffPresenceFriendLinks(
  currentLinksMap = null,
  acceptedFriends = []
) {
  const safeCurrent =
    currentLinksMap && typeof currentLinksMap === 'object' ? currentLinksMap : {};
  const acceptedSet = new Set(
    (Array.isArray(acceptedFriends) ? acceptedFriends : [])
      .map((f) => String(f?.uid || '').trim())
      .filter(Boolean)
  );

  const toGrant = [];
  for (const uid of acceptedSet) {
    if (safeCurrent[uid] !== true) {
      toGrant.push(uid);
    }
  }

  const toRevoke = [];
  for (const existingUid of Object.keys(safeCurrent)) {
    if (!acceptedSet.has(existingUid)) {
      toRevoke.push(existingUid);
    }
  }

  return { toGrant, toRevoke };
}

/**
 * Identifies stale already-offline device entries older than TTL while retaining
 * the newest offline record so account-level Last Seen isn't erased unnecessarily.
 */
export function findStaleOfflineDeviceIds(
  devicesMap = null,
  currentDeviceId = '',
  nowMs = Date.now(),
  ttlMs = STALE_OFFLINE_DEVICE_TTL_MS
) {
  if (!devicesMap || typeof devicesMap !== 'object') return [];

  const offlineOthers = Object.entries(devicesMap)
    .filter(([deviceId, entry]) => {
      if (!deviceId || deviceId === currentDeviceId || !DEVICE_ID_REGEX.test(deviceId)) {
        return false;
      }
      if (!entry || typeof entry !== 'object') return true;
      return entry.connected === false && entry.state === PRESENCE_STATUS.OFFLINE;
    })
    .map(([deviceId, entry]) => ({
      deviceId,
      lastChanged:
        typeof entry?.lastChanged === 'number' && Number.isFinite(entry.lastChanged)
          ? entry.lastChanged
          : 0,
    }))
    .sort((a, b) => b.lastChanged - a.lastChanged);

  if (offlineOthers.length <= 1) return [];

  // Keep the most recent offline entry so Last Seen remains accurate when all devices are offline
  const staleIds = [];
  for (let i = 1; i < offlineOthers.length; i += 1) {
    const item = offlineOthers[i];
    if (item.lastChanged <= 0 || nowMs - item.lastChanged > ttlMs) {
      staleIds.push(item.deviceId);
    }
  }
  return staleIds;
}

/**
 * Validates RTDB presence authorization rules purely in JS for security-rule
 * unit tests matching `database.rules.json`.
 */
export function simulateRtdbPresenceAccess({
  authUid = null,
  operation = 'read',
  path = '',
  newData = null,
  serverNowMs = 1_766_000_000_000,
  friendLinks = {},
} = {}) {
  if (!authUid) {
    return { allowed: false, reason: 'unauthenticated' };
  }

  const parts = String(path || '').split('/').filter(Boolean);

  if (parts[0] === 'friendLinks' && parts.length === 2) {
    const [, ownerUid] = parts;
    if (operation === 'read') {
      const ok = authUid === ownerUid;
      return { allowed: ok, reason: ok ? 'ok' : 'forbidden' };
    }
    return { allowed: false, reason: 'parent-link-write-denied' };
  }

  if (parts[0] === 'friendLinks' && parts.length === 3) {
    const [, ownerUid, viewerUid] = parts;
    if (operation === 'read') {
      const ok = authUid === ownerUid || authUid === viewerUid;
      return { allowed: ok, reason: ok ? 'ok' : 'forbidden' };
    }
    if (operation === 'write') {
      if (newData === null) {
        const ok = authUid === ownerUid || authUid === viewerUid;
        return { allowed: ok, reason: ok ? 'ok' : 'forbidden' };
      }
      const ok =
        authUid === ownerUid && viewerUid !== ownerUid && newData === true;
      return { allowed: ok, reason: ok ? 'ok' : 'invalid-or-forbidden-link' };
    }
  }

  if (parts[0] === 'presence' && parts.length === 2) {
    const [, targetUid] = parts;
    if (operation === 'read') {
      const isSelf = authUid === targetUid;
      const isLinkedFriend = Boolean(friendLinks?.[targetUid]?.[authUid] === true);
      const ok = isSelf || isLinkedFriend;
      return { allowed: ok, reason: ok ? 'ok' : 'not-authorized-friend' };
    }
    return { allowed: false, reason: 'direct-root-write-denied' };
  }

  if (parts[0] === 'presence' && parts[2] === 'devices' && parts.length === 4) {
    const [, targetUid, , deviceId] = parts;
    if (operation === 'read') {
      const ok =
        authUid === targetUid || friendLinks?.[targetUid]?.[authUid] === true;
      return { allowed: ok, reason: ok ? 'ok' : 'not-authorized-friend' };
    }
    if (operation === 'write') {
      if (authUid !== targetUid) {
        return { allowed: false, reason: 'owner-mismatch' };
      }
      if (!DEVICE_ID_REGEX.test(deviceId)) {
        return { allowed: false, reason: 'invalid-device-id' };
      }
      if (newData === null) {
        return { allowed: true, reason: 'ok' };
      }
      const allowedKeys = ['state', 'connected', 'lastChanged'];
      const keys = Object.keys(newData || {});
      const onlyAllowedKeys =
        keys.length === 3 && keys.every((k) => allowedKeys.includes(k));
      if (!onlyAllowedKeys) {
        return { allowed: false, reason: 'invalid-fields' };
      }
      const validStateCombo =
        (newData.connected === true &&
          (newData.state === 'online' || newData.state === 'away')) ||
        (newData.connected === false && newData.state === 'offline');
      if (!validStateCombo) {
        return { allowed: false, reason: 'invalid-state-combo' };
      }
      if (newData.lastChanged !== serverNowMs) {
        return { allowed: false, reason: 'client-timestamp-rejected' };
      }
      return { allowed: true, reason: 'ok' };
    }
  }

  return { allowed: false, reason: 'default-deny' };
}
