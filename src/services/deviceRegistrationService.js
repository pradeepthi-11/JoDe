import { Linking, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getWorkerBaseUrl } from '../constants/appConfig';
import { normalizeAndroidNotificationState } from '../utils/notificationChannelRules';
import { normalizeOverlayCapabilityState } from '../utils/overlayRules';

const DEVICE_ID_STORAGE_KEY = 'jode_device_id_v1';
const ACTIVE_DEVICE_AUTH_KEY = 'jode_active_device_auth_v1';
const PENDING_UNREGISTER_KEY = 'jode_pending_device_unreg_v1';

async function readJsonStorage(key, fallback = null) {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonStorage(key, value) {
  try {
    if (value === null || value === undefined) {
      await AsyncStorage.removeItem(key);
    } else {
      await AsyncStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage write failures
  }
}

async function enqueuePendingUnregister(record) {
  if (!record?.uid || !record?.deviceId || !record?.deviceAuthSecret) return;
  const existing = await readJsonStorage(PENDING_UNREGISTER_KEY, []);
  const list = Array.isArray(existing) ? existing : [];
  const filtered = list.filter(
    (item) =>
      item &&
      !(item.uid === record.uid && item.deviceId === record.deviceId)
  );
  filtered.push({
    uid: String(record.uid),
    deviceId: String(record.deviceId),
    deviceAuthSecret: String(record.deviceAuthSecret),
    workerBaseUrl: String(record.workerBaseUrl || ''),
  });
  await writeJsonStorage(PENDING_UNREGISTER_KEY, filtered.slice(-3));
}

async function removePendingUnregister(uid, deviceId) {
  const existing = await readJsonStorage(PENDING_UNREGISTER_KEY, []);
  if (!Array.isArray(existing) || existing.length === 0) return;
  const remaining = existing.filter(
    (item) => item && !(item.uid === uid && item.deviceId === deviceId)
  );
  await writeJsonStorage(
    PENDING_UNREGISTER_KEY,
    remaining.length > 0 ? remaining : null
  );
}

export async function flushPendingDeviceUnregistrations({
  workerBaseUrl = getWorkerBaseUrl(),
} = {}) {
  const pending = await readJsonStorage(PENDING_UNREGISTER_KEY, []);
  if (!Array.isArray(pending) || pending.length === 0) {
    return { ok: true, flushed: 0, remaining: 0 };
  }

  const stillPending = [];
  let flushed = 0;

  for (const item of pending) {
    if (!item?.uid || !item?.deviceId || !item?.deviceAuthSecret) {
      continue;
    }
    const base = String(item.workerBaseUrl || workerBaseUrl || '').trim();
    if (!base) {
      stillPending.push(item);
      continue;
    }
    try {
      const res = await fetch(
        `${base}/v1/devices/${encodeURIComponent(item.deviceId)}`,
        {
          method: 'DELETE',
          headers: {
            'X-JoDe-Uid': item.uid,
            'X-JoDe-Device-Id': item.deviceId,
            'X-JoDe-Device-Secret': item.deviceAuthSecret,
          },
        }
      );
      if (res.status >= 500) {
        stillPending.push(item);
      } else {
        // 200 removed, or 401/403/400/404 (secret stale/already removed) -> drop from retry queue
        flushed += 1;
      }
    } catch {
      stillPending.push(item);
    }
  }

  await writeJsonStorage(
    PENDING_UNREGISTER_KEY,
    stillPending.length > 0 ? stillPending : null
  );

  return {
    ok: stillPending.length === 0,
    flushed,
    remaining: stillPending.length,
  };
}

function getNativePushModule() {
  if (Platform.OS !== 'android') return null;
  return NativeModules?.JoDePushVibration || null;
}

export function hasNativePushModule() {
  return Boolean(getNativePushModule());
}

function generateRandomId() {
  const randA = Math.random().toString(36).slice(2, 10);
  const randB = Math.random().toString(36).slice(2, 10);
  return `and_${Date.now().toString(36)}_${randA}${randB}`.slice(0, 48);
}

export async function getOrCreateDeviceId() {
  try {
    const existing = await AsyncStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{4,64}$/.test(existing)) {
      return existing;
    }
    const created = generateRandomId();
    await AsyncStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return generateRandomId();
  }
}

export async function getNotificationPermissionStatus() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.getNotificationPermissionStatus) {
    return Platform.OS === 'android' ? 'unavailable' : 'granted';
  }
  try {
    return await nativeMod.getNotificationPermissionStatus();
  } catch {
    return 'denied';
  }
}

export async function requestNotificationPermission() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.requestNotificationPermission) {
    return Platform.OS === 'android' ? 'unavailable' : 'granted';
  }
  try {
    return await nativeMod.requestNotificationPermission();
  } catch {
    return 'denied';
  }
}

export async function syncNativeNotificationPreferences(
  notificationPrefs = {},
  clockOffsetMs = 0
) {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.syncNotificationPrefs) return false;
  try {
    await nativeMod.syncNotificationPrefs(
      notificationPrefs.vibrationEnabled !== false,
      notificationPrefs.soundEnabled !== false,
      notificationPrefs.previewEnabled !== false,
      String(notificationPrefs.lockScreenVisibility || 'public'),
      Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0
    );
    return true;
  } catch {
    return false;
  }
}

export async function registerCurrentDeviceForPush({
  firebaseUser,
  overrideToken = null,
  workerBaseUrl = getWorkerBaseUrl(),
} = {}) {
  const nativeMod = getNativePushModule();
  if (!nativeMod || !firebaseUser?.uid) {
    return { ok: false, skipped: true, reason: 'native-or-user-unavailable' };
  }

  const fcmToken =
    String(overrideToken || '').trim() ||
    (await nativeMod.getFcmToken().catch(() => ''));

  if (!fcmToken || !workerBaseUrl) {
    return {
      ok: false,
      skipped: true,
      reason: !fcmToken ? 'missing-fcm-token' : 'worker-url-not-configured',
    };
  }

  const deviceId = await getOrCreateDeviceId();

  // If a previous user's offline sign-out or unexpected account switch left a registered
  // claim from this same physical device, release it cleanly using the prior device secret
  // before registering the new account.
  const prevActive = await readJsonStorage(ACTIVE_DEVICE_AUTH_KEY, null);
  if (
    prevActive?.uid &&
    prevActive.uid !== firebaseUser.uid &&
    prevActive.deviceId &&
    prevActive.deviceAuthSecret
  ) {
    await enqueuePendingUnregister(prevActive);
    await writeJsonStorage(ACTIVE_DEVICE_AUTH_KEY, null);
  }
  await flushPendingDeviceUnregistrations({ workerBaseUrl });

  try {
    const idToken = await firebaseUser.getIdToken();
    const response = await fetch(`${workerBaseUrl}/v1/devices/register`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        deviceId,
        fcmToken,
        platform: 'android',
      }),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result?.ok) {
      const code = result?.error?.code || `http-${response.status}`;
      return {
        ok: false,
        reason: code,
        retryable: response.status >= 500 || response.status === 429,
        message: result?.error?.message || 'Unable to register device for push.',
      };
    }

    const deviceAuthSecret = String(
      result?.device?.deviceAuthSecret || ''
    ).trim();
    if (deviceAuthSecret) {
      await writeJsonStorage(ACTIVE_DEVICE_AUTH_KEY, {
        uid: firebaseUser.uid,
        deviceId,
        deviceAuthSecret,
        workerBaseUrl,
      });
      await removePendingUnregister(firebaseUser.uid, deviceId);
      if (nativeMod.syncAuthSessionConfig) {
        await nativeMod.syncAuthSessionConfig(
          firebaseUser.uid,
          deviceId,
          deviceAuthSecret,
          workerBaseUrl
        );
      }
    }

    return {
      ok: true,
      deviceId,
      fcmToken,
    };
  } catch (error) {
    return {
      ok: false,
      retryable: true,
      reason: 'network-error',
      message: error?.message || 'Network error while registering push token.',
    };
  }
}

export async function unregisterDeviceOnSignOut({
  firebaseUser,
  workerBaseUrl = getWorkerBaseUrl(),
} = {}) {
  const nativeMod = getNativePushModule();
  let deviceId = null;
  try {
    deviceId = await AsyncStorage.getItem(DEVICE_ID_STORAGE_KEY);
  } catch {
    deviceId = null;
  }

  const activeAuth = await readJsonStorage(ACTIVE_DEVICE_AUTH_KEY, null);
  await writeJsonStorage(ACTIVE_DEVICE_AUTH_KEY, null);

  if (nativeMod?.clearAuthSessionConfig) {
    try {
      await nativeMod.clearAuthSessionConfig();
    } catch {
      // Ignore native teardown error during sign-out
    }
  }

  const targetDeviceId = deviceId || activeAuth?.deviceId || null;
  const targetBaseUrl = String(
    workerBaseUrl || activeAuth?.workerBaseUrl || ''
  ).trim();

  if (!targetDeviceId || !targetBaseUrl) {
    return { ok: true, skipped: true };
  }

  // Nothing pending if neither an active Firebase session nor a stored device credential exists
  if (!firebaseUser?.uid && !activeAuth?.deviceAuthSecret) {
    return { ok: true, skipped: true };
  }

  try {
    let headers = null;
    if (firebaseUser?.uid && typeof firebaseUser.getIdToken === 'function') {
      const idToken = await firebaseUser.getIdToken();
      headers = { Authorization: `Bearer ${idToken}` };
    } else if (
      activeAuth?.uid &&
      activeAuth?.deviceId === targetDeviceId &&
      activeAuth?.deviceAuthSecret
    ) {
      headers = {
        'X-JoDe-Uid': activeAuth.uid,
        'X-JoDe-Device-Id': activeAuth.deviceId,
        'X-JoDe-Device-Secret': activeAuth.deviceAuthSecret,
      };
    }

    if (headers) {
      const res = await fetch(
        `${targetBaseUrl}/v1/devices/${encodeURIComponent(targetDeviceId)}`,
        {
          method: 'DELETE',
          headers,
        }
      );
      if (res.ok || res.status === 404 || res.status === 401 || res.status === 403) {
        if (activeAuth?.uid) {
          await removePendingUnregister(activeAuth.uid, targetDeviceId);
        }
        return { ok: true, removed: res.ok };
      }
    }
  } catch {
    // Offline or transient failure handled by durable pending release queue below
  }

  if (activeAuth?.uid && activeAuth?.deviceId && activeAuth?.deviceAuthSecret) {
    await enqueuePendingUnregister({
      ...activeAuth,
      workerBaseUrl: targetBaseUrl,
    });
  }
  return { ok: false, queuedForRetry: Boolean(activeAuth?.deviceAuthSecret) };
}

export async function stopRemoteNativeVibration(sessionId = '') {
  const cleanId = String(sessionId || '').trim();
  if (!cleanId) {
    // Explicit blank IDs are refused here so re-renders never blindly kill an active native session;
    // explicit sign-out uses clearAuthSessionConfig() inside unregisterDeviceOnSignOut().
    return false;
  }
  const nativeMod = getNativePushModule();
  if (!nativeMod?.stopRemoteNativeVibration) return false;
  try {
    await nativeMod.stopRemoteNativeVibration(cleanId);
    return true;
  } catch {
    return false;
  }
}

export async function startRemoteNativeVibration(sessionId = '') {
  const cleanId = String(sessionId || '').trim();
  if (!cleanId) {
    return { started: false, reason: 'empty_session_id' };
  }
  const nativeMod = getNativePushModule();
  if (!nativeMod?.startRemoteNativeVibration) {
    return { started: false, reason: 'native_module_unavailable' };
  }
  try {
    const res = await nativeMod.startRemoteNativeVibration(cleanId);
    return {
      started: Boolean(res?.started),
      reason: String(res?.reason || ''),
    };
  } catch (error) {
    return {
      started: false,
      reason: error?.message || 'native_start_error',
    };
  }
}

export async function getActiveNativeSession() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.getActiveNativeSession) return null;
  try {
    return await nativeMod.getActiveNativeSession();
  } catch {
    return null;
  }
}

export async function getNativeVibrationDiagnostics() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.getVibrationDiagnostics) return [];
  try {
    const lines = await nativeMod.getVibrationDiagnostics();
    return Array.isArray(lines) ? lines : [];
  } catch {
    return [];
  }
}

export function subscribeToNativePushEvents({
  onTokenRefresh,
  onNativeSessionChanged,
  onNotificationOpened,
} = {}) {
  const nativeMod = getNativePushModule();
  if (!nativeMod) {
    return () => {};
  }

  const emitter = new NativeEventEmitter(nativeMod);
  const subs = [];
  if (typeof onTokenRefresh === 'function') {
    subs.push(emitter.addListener('joDeFcmTokenRefreshed', onTokenRefresh));
  }
  if (typeof onNativeSessionChanged === 'function') {
    subs.push(
      emitter.addListener('joDeNativeSessionChanged', onNativeSessionChanged)
    );
  }
  if (typeof onNotificationOpened === 'function') {
    subs.push(emitter.addListener('joDeNotificationOpened', onNotificationOpened));
  }

  return () => {
    for (const sub of subs) {
      sub.remove();
    }
  };
}

export async function getAndroidNotificationSettings() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.getNotificationChannelSettings) {
    return normalizeAndroidNotificationState(null, {
      platformOs: Platform.OS,
      nativeModuleAvailable: false,
    });
  }
  try {
    const raw = await nativeMod.getNotificationChannelSettings();
    return normalizeAndroidNotificationState(raw, {
      platformOs: Platform.OS,
      nativeModuleAvailable: true,
    });
  } catch {
    return normalizeAndroidNotificationState(null, {
      platformOs: Platform.OS,
      nativeModuleAvailable: false,
    });
  }
}

export async function openAndroidNotificationSettings(channelId = '') {
  const nativeMod = getNativePushModule();
  if (nativeMod?.openNotificationSettings) {
    try {
      await nativeMod.openNotificationSettings(channelId ? String(channelId) : null);
      return true;
    } catch {
      // Fallback to OS app settings below
    }
  }
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}

export async function getInitialNotificationLaunch() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.getInitialNotificationLaunch) return null;
  try {
    return await nativeMod.getInitialNotificationLaunch();
  } catch {
    return null;
  }
}

export async function checkOverlayPermission() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.checkOverlayPermission) return false;
  try {
    return Boolean(await nativeMod.checkOverlayPermission());
  } catch {
    return false;
  }
}

export async function getOverlayCapability() {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.getOverlayCapability) {
    return normalizeOverlayCapabilityState(null, {
      platformOs: Platform.OS,
      nativeModuleAvailable: false,
    });
  }
  try {
    const raw = await nativeMod.getOverlayCapability();
    return normalizeOverlayCapabilityState(raw, {
      platformOs: Platform.OS,
      nativeModuleAvailable: true,
    });
  } catch {
    return normalizeOverlayCapabilityState(null, {
      platformOs: Platform.OS,
      nativeModuleAvailable: false,
    });
  }
}

export async function setFloatingOverlayEnabled(enabled) {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.setFloatingOverlayEnabled) {
    return false;
  }
  try {
    await nativeMod.setFloatingOverlayEnabled(Boolean(enabled));
    return true;
  } catch {
    return false;
  }
}

export async function openOverlayPermissionSettings() {
  const nativeMod = getNativePushModule();
  if (nativeMod?.openOverlayPermissionSettings) {
    try {
      await nativeMod.openOverlayPermissionSettings();
      return true;
    } catch {
      // Fallback to OS app settings below
    }
  }
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}
