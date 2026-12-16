import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getWorkerBaseUrl } from '../constants/appConfig';

const DEVICE_ID_STORAGE_KEY = 'jode_device_id_v1';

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
    return {
      ok: false,
      reason: result?.error?.code || `http-${response.status}`,
      message: result?.error?.message || 'Unable to register device for push.',
    };
  }

  const deviceAuthSecret = String(result?.device?.deviceAuthSecret || '').trim();
  if (deviceAuthSecret && nativeMod.syncAuthSessionConfig) {
    await nativeMod.syncAuthSessionConfig(
      firebaseUser.uid,
      deviceId,
      deviceAuthSecret,
      workerBaseUrl
    );
  }

  return {
    ok: true,
    deviceId,
  };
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

  if (nativeMod?.clearAuthSessionConfig) {
    try {
      await nativeMod.clearAuthSessionConfig();
    } catch {
      // Ignore native teardown error during sign-out
    }
  }

  if (!firebaseUser?.uid || !deviceId || !workerBaseUrl) {
    return { ok: true, skipped: true };
  }

  try {
    const idToken = await firebaseUser.getIdToken();
    await fetch(
      `${workerBaseUrl}/v1/devices/${encodeURIComponent(deviceId)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      }
    );
    return { ok: true, removed: true };
  } catch {
    return { ok: false, reason: 'network-or-auth-error' };
  }
}

export async function stopRemoteNativeVibration(sessionId = '') {
  const nativeMod = getNativePushModule();
  if (!nativeMod?.stopRemoteNativeVibration) return false;
  try {
    await nativeMod.stopRemoteNativeVibration(sessionId || '');
    return true;
  } catch {
    return false;
  }
}

export function subscribeToNativePushEvents({
  onTokenRefresh,
  onNativeSessionChanged,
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

  return () => {
    for (const sub of subs) {
      sub.remove();
    }
  };
}
