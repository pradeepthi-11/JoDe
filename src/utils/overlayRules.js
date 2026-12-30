export const OVERLAY_PERMISSION_STATES = {
  ENABLED: 'enabled',
  NOT_ENABLED: 'not_enabled',
  UNAVAILABLE: 'unavailable',
};

export const FLOATING_OVERLAY_COPY = {
  title: 'Floating Incoming Touch',
  description:
    'Show an incoming touch card over other apps when a friend sends you a touch.',
  permissionTitle: 'Allow "Display over other apps"?',
  permissionBody:
    'JoDe can show a compact floating card over other apps when a verified incoming touch arrives. This permission is completely optional — JoDe continues to vibrate and notify normally without it. Android opens system settings so you can choose whether to allow it.',
};

/**
 * Normalizes raw native Android overlay capability & permission state into
 * deterministic UI state (`enabled`, `not_enabled`, or `unavailable`) without
 * conflating SYSTEM_ALERT_WINDOW with POST_NOTIFICATIONS or assuming grants.
 */
export function normalizeOverlayCapabilityState(
  rawState = null,
  { platformOs = 'android', nativeModuleAvailable = true } = {}
) {
  if (platformOs !== 'android' || !nativeModuleAvailable || !rawState) {
    const unavailableReason =
      platformOs !== 'android'
        ? 'android-only'
        : 'Requires Android native build';
    return {
      supported: false,
      canDrawOverlays: false,
      featureEnabled: false,
      state: OVERLAY_PERMISSION_STATES.UNAVAILABLE,
      stateLabel: 'Not supported',
      detailText:
        platformOs !== 'android'
          ? 'Floating overlay cards are supported on Android devices.'
          : 'Requires an Android native build (unavailable in Expo Go or Web).',
      reason: unavailableReason,
      androidApiLevel: null,
      isLowRamDevice: false,
      canOpenSettings: false,
    };
  }

  const supported = Boolean(rawState.supported);
  const canDrawOverlays = Boolean(rawState.canDrawOverlays);
  const featureEnabled = rawState.featureEnabled !== false;
  const isLowRamDevice = Boolean(rawState.isLowRamDevice);
  const androidApiLevel =
    typeof rawState.androidApiLevel === 'number'
      ? rawState.androidApiLevel
      : null;
  const reason = String(rawState.reason || '').trim();

  if (!supported) {
    return {
      supported: false,
      canDrawOverlays: false,
      featureEnabled,
      state: OVERLAY_PERMISSION_STATES.UNAVAILABLE,
      stateLabel: 'Not supported',
      detailText: isLowRamDevice
        ? 'Temporarily unavailable on low-RAM Android Go devices.'
        : 'Display over other apps is not supported on this device.',
      reason: reason || 'unsupported',
      androidApiLevel,
      isLowRamDevice,
      canOpenSettings: false,
    };
  }

  if (canDrawOverlays && featureEnabled) {
    return {
      supported: true,
      canDrawOverlays: true,
      featureEnabled: true,
      state: OVERLAY_PERMISSION_STATES.ENABLED,
      stateLabel: 'Enabled',
      detailText:
        'A compact floating card appears over other apps for verified incoming touches.',
      reason: reason || 'ready',
      androidApiLevel,
      isLowRamDevice,
      canOpenSettings: Boolean(rawState.settingsIntentAvailable !== false),
    };
  }

  const detailText = canDrawOverlays && !featureEnabled
    ? 'Turned off in JoDe. Tap Enable to show floating cards again, or manage Android permission in Settings.'
    : 'Optional permission not granted. JoDe will still use your incoming touch notifications and vibration.';

  return {
    supported: true,
    canDrawOverlays,
    featureEnabled,
    state: OVERLAY_PERMISSION_STATES.NOT_ENABLED,
    stateLabel: 'Not enabled',
    detailText,
    reason: reason || (canDrawOverlays ? 'disabled-in-app' : 'os-permission-denied'),
    androidApiLevel,
    isLowRamDevice,
    canOpenSettings: Boolean(rawState.settingsIntentAvailable !== false),
  };
}

/**
 * Determines what clicking Enable or Disable should do without ever auto-prompting
 * or falsely treating opening Android Settings as an automatic grant.
 */
export function resolveOverlayActionBehavior(capability) {
  if (!capability || capability.state === OVERLAY_PERMISSION_STATES.UNAVAILABLE) {
    return { action: 'none', requiresOsSettings: false };
  }
  if (capability.state === OVERLAY_PERMISSION_STATES.ENABLED) {
    return { action: 'disable_in_app', requiresOsSettings: false };
  }
  if (capability.canDrawOverlays && !capability.featureEnabled) {
    return { action: 'enable_in_app', requiresOsSettings: false };
  }
  return { action: 'explain_then_open_settings', requiresOsSettings: true };
}
