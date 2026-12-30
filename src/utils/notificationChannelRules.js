export const LEGACY_NOTIFICATION_CHANNEL_ID = 'jode_touch_wave';

export const NOTIFICATION_CATEGORY_IDS = {
  INCOMING_TOUCHES: 'incoming_touches',
  FRIEND_REQUESTS: 'friend_requests',
};

export const NOTIFICATION_CATEGORIES = [
  {
    id: NOTIFICATION_CATEGORY_IDS.INCOMING_TOUCHES,
    name: 'Incoming Touches',
    description: 'Alerts when a friend sends an incoming touch wave',
    defaultImportanceLabel: 'High (Pop on screen)',
    defaultSoundEnabled: true,
    defaultVibrationEnabled: true,
    defaultLockscreenVisibilityLabel: 'Hide sensitive',
  },
  {
    id: NOTIFICATION_CATEGORY_IDS.FRIEND_REQUESTS,
    name: 'Friend Requests',
    description: 'Notifications for new friend requests and responses',
    defaultImportanceLabel: 'Default',
    defaultSoundEnabled: true,
    defaultVibrationEnabled: true,
    defaultLockscreenVisibilityLabel: 'Hide sensitive',
  },
];

export const DEFAULT_NOTIFICATION_PREFS = {
  customMessage: 'You received a touch!',
  previewEnabled: true,
  vibrationEnabled: true,
  lockScreenVisibility: 'private',
};

export function normalizeNotificationPrefs(raw = null) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const msg = String(safe.customMessage ?? DEFAULT_NOTIFICATION_PREFS.customMessage)
    .slice(0, 80);
  const vis = ['public', 'private', 'secret'].includes(safe.lockScreenVisibility)
    ? safe.lockScreenVisibility
    : DEFAULT_NOTIFICATION_PREFS.lockScreenVisibility;

  return {
    customMessage: msg.trim() ? msg : DEFAULT_NOTIFICATION_PREFS.customMessage,
    previewEnabled: safe.previewEnabled !== false,
    vibrationEnabled: safe.vibrationEnabled !== false,
    lockScreenVisibility: vis,
  };
}

export function areNotificationPrefsEqual(a, b) {
  const normA = normalizeNotificationPrefs(a);
  const normB = normalizeNotificationPrefs(b);
  return (
    normA.customMessage === normB.customMessage &&
    normA.previewEnabled === normB.previewEnabled &&
    normA.vibrationEnabled === normB.vibrationEnabled &&
    normA.lockScreenVisibility === normB.lockScreenVisibility
  );
}

/**
 * Normalizes raw native Android notification permission + channel states into
 * deterministic UI records without ever fabricating OS switches.
 */
export function normalizeAndroidNotificationState(
  rawState = null,
  { platformOs = 'android', nativeModuleAvailable = true } = {}
) {
  const isAndroid = platformOs === 'android';
  if (!isAndroid || !nativeModuleAvailable || !rawState) {
    return {
      supported: isAndroid && nativeModuleAvailable,
      supportsChannels: false,
      permissionStatus: isAndroid ? 'unavailable' : 'granted',
      notificationsEnabled: true,
      androidApiLevel: null,
      deviceManufacturer: '',
      isSamsungDevice: false,
      categories: NOTIFICATION_CATEGORIES.map((cat) => ({
        ...cat,
        enabled: true,
        importance: null,
        importanceLabel: nativeModuleAvailable
          ? cat.defaultImportanceLabel
          : 'Requires Android native build',
        vibrationEnabled: cat.defaultVibrationEnabled,
        soundEnabled: cat.defaultSoundEnabled,
        lockscreenVisibility: null,
        lockscreenVisibilityLabel: cat.defaultLockscreenVisibilityLabel,
      })),
    };
  }

  const rawChannels = Array.isArray(rawState.channels) ? rawState.channels : [];
  const byId = new Map(rawChannels.map((ch) => [ch?.id, ch]));
  const appEnabled = rawState.notificationsEnabled !== false;
  const permissionStatus = rawState.permissionStatus === 'denied' ? 'denied' : 'granted';

  const categories = NOTIFICATION_CATEGORIES.map((cat) => {
    const ch = byId.get(cat.id);
    if (!ch) {
      return {
        ...cat,
        enabled: appEnabled && permissionStatus !== 'denied',
        importance: null,
        importanceLabel: cat.defaultImportanceLabel,
        vibrationEnabled: cat.defaultVibrationEnabled,
        soundEnabled: cat.defaultSoundEnabled,
        lockscreenVisibility: null,
        lockscreenVisibilityLabel: cat.defaultLockscreenVisibilityLabel,
      };
    }

    const channelEnabled = Boolean(ch.enabled) && appEnabled && permissionStatus !== 'denied';
    return {
      ...cat,
      name: ch.name || cat.name,
      description: ch.description || cat.description,
      enabled: channelEnabled,
      importance: typeof ch.importance === 'number' ? ch.importance : null,
      importanceLabel: ch.importanceLabel || cat.defaultImportanceLabel,
      vibrationEnabled: Boolean(ch.vibrationEnabled) && channelEnabled,
      soundEnabled: Boolean(ch.soundEnabled) && channelEnabled,
      lockscreenVisibility:
        typeof ch.lockscreenVisibility === 'number' ? ch.lockscreenVisibility : null,
      lockscreenVisibilityLabel:
        ch.lockscreenVisibilityLabel || cat.defaultLockscreenVisibilityLabel,
    };
  });

  const manufacturer = String(rawState.deviceManufacturer || '').trim();
  const isSamsungDevice = /samsung/i.test(manufacturer);

  return {
    supported: true,
    supportsChannels: rawState.supportsChannels !== false,
    permissionStatus,
    notificationsEnabled: appEnabled && permissionStatus !== 'denied',
    androidApiLevel:
      typeof rawState.androidApiLevel === 'number' ? rawState.androidApiLevel : null,
    deviceManufacturer: manufacturer,
    isSamsungDevice,
    categories,
  };
}

/**
 * Guarantees JoDe's remote wave vibration setting stays completely independent from
 * Android notification channel sound/vibration settings.
 */
export function resolveRemoteTouchVibrationPlan({
  remoteVibrationEnabled = true,
  incomingTouchesChannel = null,
}) {
  const remoteActive = remoteVibrationEnabled !== false;
  const channelVibrationOn = incomingTouchesChannel?.vibrationEnabled !== false;
  return {
    shouldRunRemoteVibrationEngine: remoteActive,
    shouldStillHandleAndShowSession: true,
    blockedByChannelVibrationOff: false,
    channelVibrationOn,
  };
}
