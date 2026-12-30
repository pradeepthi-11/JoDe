import {
  get,
  onDisconnect,
  onValue,
  ref,
  serverTimestamp,
  set,
  update,
} from 'firebase/database';
import { auth, rtdb } from '../../firebase';
import { getOrCreateDeviceId } from './deviceRegistrationService';
import {
  aggregateAccountPresence,
  buildDevicePresenceState,
  diffPresenceFriendLinks,
  findStaleOfflineDeviceIds,
  PRESENCE_STATUS,
} from '../utils/presenceRules';

export function isPresenceConfigured() {
  return Boolean(rtdb);
}

function withTimeout(promise, ms = 2000) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(resolve, ms)),
  ]);
}

/**
 * Starts real-time RTDB presence tracking for the authenticated account + physical device.
 * Guarantees `onDisconnect()` is registered BEFORE publishing `online`/`away` status,
 * uses server timestamps (`serverTimestamp()`), and isolates multi-device records under
 * `presence/{uid}/devices/{deviceId}`.
 */
export function createDevicePresenceSession({
  uid,
  initialAppState = 'active',
  onConnectionChange,
} = {}) {
  if (!rtdb || !uid) {
    return {
      updateAppState: () => {},
      markOfflineAndStop: async () => {},
    };
  }

  let stopped = false;
  let connectedNow = false;
  let currentAppState = initialAppState || 'active';
  let lastPublishedState = null;
  let deviceIdPromise = null;
  let unsubConnected = null;
  let stalePrunedOnce = false;

  const ensureDeviceId = () => {
    if (!deviceIdPromise) {
      deviceIdPromise = getOrCreateDeviceId();
    }
    return deviceIdPromise;
  };

  const publishCurrentState = async () => {
    if (stopped || !connectedNow || auth.currentUser?.uid !== uid) return;
    try {
      const deviceId = await ensureDeviceId();
      if (stopped || !connectedNow || auth.currentUser?.uid !== uid) return;

      const deviceRef = ref(rtdb, `presence/${uid}/devices/${deviceId}`);
      const payload = buildDevicePresenceState({
        isConnected: true,
        appState: currentAppState,
      });

      if (lastPublishedState === payload.state) return;

      await set(deviceRef, {
        ...payload,
        lastChanged: serverTimestamp(),
      });
      if (!stopped && auth.currentUser?.uid === uid) {
        lastPublishedState = payload.state;
      }
    } catch {
      // Presence failure must never disrupt messaging, vibration, or auth
    }
  };

  const pruneStaleOfflineOnce = async (deviceId) => {
    if (stalePrunedOnce || stopped || auth.currentUser?.uid !== uid) return;
    stalePrunedOnce = true;
    try {
      const devicesRef = ref(rtdb, `presence/${uid}/devices`);
      const snap = await get(devicesRef);
      if (stopped || auth.currentUser?.uid !== uid || !snap.exists()) return;
      const staleIds = findStaleOfflineDeviceIds(snap.val(), deviceId, Date.now());
      if (staleIds.length === 0) return;
      const patch = {};
      for (const staleId of staleIds) {
        patch[staleId] = null;
      }
      await update(devicesRef, patch);
    } catch {
      // Non-critical cleanup failure is safely ignored
    }
  };

  const connectedRef = ref(rtdb, '.info/connected');
  unsubConnected = onValue(
    connectedRef,
    async (snap) => {
      if (stopped) return;
      const isConnected = snap.val() === true;
      connectedNow = isConnected;
      if (typeof onConnectionChange === 'function') {
        onConnectionChange(isConnected);
      }

      if (!isConnected) {
        lastPublishedState = null;
        return;
      }

      if (auth.currentUser?.uid !== uid) return;

      try {
        const deviceId = await ensureDeviceId();
        if (stopped || !connectedNow || auth.currentUser?.uid !== uid) return;

        const deviceRef = ref(rtdb, `presence/${uid}/devices/${deviceId}`);
        // Register disconnect fallback BEFORE publishing connected/online state
        await onDisconnect(deviceRef).set({
          state: PRESENCE_STATUS.OFFLINE,
          connected: false,
          lastChanged: serverTimestamp(),
        });

        if (stopped || !connectedNow || auth.currentUser?.uid !== uid) return;
        lastPublishedState = null;
        await publishCurrentState();
        pruneStaleOfflineOnce(deviceId).catch(() => {});
      } catch {
        // Ignore transient RTDB errors gracefully
      }
    },
    () => {
      connectedNow = false;
      lastPublishedState = null;
      if (typeof onConnectionChange === 'function') {
        onConnectionChange(false);
      }
    }
  );

  return {
    updateAppState(nextAppState) {
      if (stopped) return;
      currentAppState = nextAppState || 'active';
      if (connectedNow) {
        publishCurrentState().catch(() => {});
      }
    },
    async markOfflineAndStop() {
      if (stopped) return;
      stopped = true;
      connectedNow = false;
      if (typeof unsubConnected === 'function') {
        unsubConnected();
        unsubConnected = null;
      }

      if (!rtdb || auth.currentUser?.uid !== uid) return;
      try {
        const deviceId = await ensureDeviceId();
        if (!deviceId || auth.currentUser?.uid !== uid) return;
        const deviceRef = ref(rtdb, `presence/${uid}/devices/${deviceId}`);
        await withTimeout(
          Promise.all([
            set(deviceRef, {
              state: PRESENCE_STATUS.OFFLINE,
              connected: false,
              lastChanged: serverTimestamp(),
            }),
            onDisconnect(deviceRef).cancel().catch(() => {}),
          ]),
          2000
        );
      } catch {
        // Safe fallback: RTDB onDisconnect still cleans up when connection closes
      }
    },
  };
}

/**
 * Mirrors accepted mutual friends into `friendLinks/{currentUid}` so authorized
 * friends can read `presence/{currentUid}` and removed friends lose read access immediately.
 */
export async function syncPresenceFriendLinks(currentUid, acceptedFriends = []) {
  if (!rtdb || !currentUid || auth.currentUser?.uid !== currentUid) {
    return { ok: false, skipped: true };
  }
  try {
    const linksRef = ref(rtdb, `friendLinks/${currentUid}`);
    const snap = await get(linksRef);
    if (auth.currentUser?.uid !== currentUid) return { ok: false, skipped: true };

    const { toGrant, toRevoke } = diffPresenceFriendLinks(
      snap.exists() ? snap.val() : null,
      acceptedFriends
    );
    if (toGrant.length === 0 && toRevoke.length === 0) {
      return { ok: true, updated: 0 };
    }

    const patch = {};
    for (const uid of toGrant) {
      patch[uid] = true;
    }
    for (const uid of toRevoke) {
      patch[uid] = null;
    }
    await update(linksRef, patch);
    return { ok: true, granted: toGrant.length, revoked: toRevoke.length };
  } catch {
    return { ok: false };
  }
}

/**
 * Removes RTDB presence read-grant and cleans up device node during account deletion.
 */
export async function cleanupPresenceOnAccountRemoval(uid) {
  if (!rtdb || !uid || auth.currentUser?.uid !== uid) return false;
  try {
    const deviceId = await getOrCreateDeviceId();
    const linksRef = ref(rtdb, `friendLinks/${uid}`);
    const clearLinksTask = (async () => {
      try {
        const snap = await get(linksRef);
        if (!snap.exists() || !snap.val() || typeof snap.val() !== 'object') {
          return;
        }
        const patch = {};
        for (const viewerUid of Object.keys(snap.val())) {
          patch[viewerUid] = null;
        }
        if (Object.keys(patch).length > 0) {
          await update(linksRef, patch);
        }
      } catch {
        // Best-effort cleanup
      }
    })();

    await withTimeout(
      Promise.all([
        set(ref(rtdb, `presence/${uid}/devices/${deviceId}`), null).catch(() => {}),
        clearLinksTask,
      ]),
      2500
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Maintains per-friend RTDB presence listeners for currently accepted friends,
 * unsubscribing immediately on friend removal or account switch.
 */
export function createFriendsPresenceManager({
  currentUid,
  onPresenceMapChange,
} = {}) {
  const unsubs = new Map();
  let presenceMap = {};
  let disposed = false;

  const emit = () => {
    if (!disposed && typeof onPresenceMapChange === 'function') {
      onPresenceMapChange({ ...presenceMap });
    }
  };

  return {
    syncFriends(acceptedFriends = []) {
      if (disposed || !rtdb || !currentUid) {
        for (const unsub of unsubs.values()) {
          unsub();
        }
        unsubs.clear();
        presenceMap = {};
        emit();
        return;
      }

      const nextSet = new Set(
        (Array.isArray(acceptedFriends) ? acceptedFriends : [])
          .map((f) => String(f?.uid || '').trim())
          .filter((uid) => uid && uid !== currentUid)
      );

      let changed = false;

      // Unsubscribe and clean up any removed friends immediately
      for (const [friendUid, unsub] of unsubs.entries()) {
        if (!nextSet.has(friendUid)) {
          unsub();
          unsubs.delete(friendUid);
          if (Object.prototype.hasOwnProperty.call(presenceMap, friendUid)) {
            delete presenceMap[friendUid];
            changed = true;
          }
        }
      }

      // Subscribe cleanly to newly accepted friends
      for (const friendUid of nextSet) {
        if (unsubs.has(friendUid)) continue;
        changed = true;
        presenceMap[friendUid] = aggregateAccountPresence(null, {
          subscriptionReady: false,
        });

        const friendDevicesRef = ref(rtdb, `presence/${friendUid}/devices`);
        const unsub = onValue(
          friendDevicesRef,
          (snap) => {
            if (disposed) return;
            presenceMap[friendUid] = aggregateAccountPresence(
              snap.exists() ? snap.val() : null,
              { subscriptionReady: true }
            );
            emit();
          },
          (error) => {
            if (disposed) return;
            const denied =
              String(error?.code || '').toLowerCase().includes('permission') ||
              String(error?.message || '').toLowerCase().includes('permission');
            presenceMap[friendUid] = aggregateAccountPresence(null, {
              subscriptionReady: true,
              hasError: true,
              accessDenied: denied,
            });
            emit();
          }
        );
        unsubs.set(friendUid, unsub);
      }

      if (changed) {
        emit();
      }
    },
    dispose() {
      disposed = true;
      for (const unsub of unsubs.values()) {
        unsub();
      }
      unsubs.clear();
      presenceMap = {};
    },
  };
}
