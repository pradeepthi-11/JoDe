import { Platform, Vibration } from 'react-native';
import * as Haptics from 'expo-haptics';

/**
 * Inspects platform capabilities honestly without guessing hardware support.
 */
export function getDeviceCapabilities() {
  const os = Platform.OS;
  const androidApi = os === 'android' ? Number(Platform.Version) : null;
  const webHasVibrate =
    os === 'web' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.vibrate === 'function';

  return {
    os,
    androidApi,
    supportsHaptics: os === 'android' || os === 'ios' || webHasVibrate,
    supportsContinuous: os === 'android' || os === 'ios' || webHasVibrate,
    supportsExactDuration: os === 'android' || webHasVibrate,
    supportsAndroidNativeHaptics: os === 'android',
    platformLabel:
      os === 'android'
        ? `Android API ${Platform.Version}`
        : os === 'ios'
          ? `iOS ${Platform.Version}`
          : webHasVibrate
            ? 'Web Vibration API'
            : 'Web (Vibration Unsupported)',
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function triggerTapFeedback({ patternOption, intensityOption }) {
  const caps = getDeviceCapabilities();
  if (!caps.supportsHaptics) {
    return {
      ok: false,
      message: 'Vibration hardware is unavailable in this browser.',
    };
  }

  try {
    if (patternOption.kind === 'impact') {
      await Haptics.impactAsync(intensityOption.impactStyle);
      return {
        ok: true,
        message: `${intensityOption.label} impact triggered`,
      };
    }

    if (patternOption.kind === 'duration') {
      if (caps.supportsExactDuration) {
        Vibration.vibrate(patternOption.durationMs);
      } else {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      }
      return {
        ok: true,
        message: `${patternOption.label} (${patternOption.durationMs} ms) triggered`,
      };
    }

    if (patternOption.kind === 'pattern') {
      if (Platform.OS === 'android') {
        Vibration.vibrate(patternOption.pattern, false);
      } else if (Platform.OS === 'ios') {
        // iOS ignores pattern durations in Vibration.vibrate; chain crisp impacts instead.
        await Haptics.impactAsync(intensityOption.impactStyle);
        await sleep(110);
        await Haptics.impactAsync(intensityOption.impactStyle);
      } else if (caps.supportsHaptics) {
        Vibration.vibrate(patternOption.pattern, false);
      }
      return {
        ok: true,
        message: `${patternOption.label} pattern triggered`,
      };
    }

    await Haptics.impactAsync(intensityOption.impactStyle);
    return { ok: true, message: 'Tap feedback triggered' };
  } catch (error) {
    return {
      ok: false,
      message: error?.message || 'Unable to trigger haptic feedback.',
    };
  }
}

let activeLoopId = 0;
let isContinuousActive = false;
const activeTimers = new Set();

function clearLoopTimers() {
  for (const timerId of activeTimers) {
    clearTimeout(timerId);
  }
  activeTimers.clear();
}

function scheduleLoopTimeout(callback, delayMs, loopId) {
  const timerId = setTimeout(() => {
    activeTimers.delete(timerId);
    if (!isContinuousActive || loopId !== activeLoopId) {
      return;
    }
    callback();
  }, delayMs);
  activeTimers.add(timerId);
}

function triggerContinuousPulse(vibrateMs) {
  if (Platform.OS === 'android') {
    // Uses VibrationEffect.createOneShot on Android API 26+, which is reliable
    // across OEM HALs where createWaveform(..., 0) often stops after one cycle.
    Vibration.vibrate(vibrateMs);
    return;
  }

  if (Platform.OS === 'ios') {
    if (vibrateMs >= 300) {
      Vibration.vibrate();
    } else {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    }
    return;
  }

  if (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.vibrate === 'function'
  ) {
    navigator.vibrate(vibrateMs);
  }
}

function getIntensityScale(intensityId) {
  switch (intensityId) {
    case 'light':
      return 0.72;
    case 'soft':
      return 0.85;
    case 'rigid':
      return 1.05;
    case 'heavy':
      return 1.25;
    case 'medium':
    default:
      return 1;
  }
}

export function startContinuousVibration(continuousOption, intensityId = 'medium') {
  const caps = getDeviceCapabilities();
  if (!caps.supportsContinuous) {
    return {
      ok: false,
      message: 'Continuous vibration is not supported on this platform.',
    };
  }

  const rawSteps = continuousOption?.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return {
      ok: false,
      message: 'Invalid continuous vibration pattern.',
    };
  }

  const scale = getIntensityScale(intensityId);
  const steps = rawSteps.map((step) => ({
    vibrateMs: Math.max(45, Math.min(720, Math.round(step.vibrateMs * scale))),
    pauseMs: step.pauseMs,
  }));

  try {
    const wasRunning = isContinuousActive;
    // Invalidate any prior loop immediately so only one loop can ever run.
    activeLoopId += 1;
    const loopId = activeLoopId;
    clearLoopTimers();
    isContinuousActive = true;

    const runStep = (stepIndex) => {
      if (!isContinuousActive || loopId !== activeLoopId) {
        return;
      }

      const step = steps[stepIndex];
      triggerContinuousPulse(step.vibrateMs);

      const nextIndex = (stepIndex + 1) % steps.length;
      const nextDelayMs = Math.max(40, step.vibrateMs + step.pauseMs);
      scheduleLoopTimeout(() => runStep(nextIndex), nextDelayMs, loopId);
    };

    if (wasRunning) {
      // Cancel in-flight vibration when switching patterns, then give Android
      // VibratorService a brief settle gap so cancel() doesn't race the new pulse.
      Vibration.cancel();
      scheduleLoopTimeout(() => runStep(0), 25, loopId);
    } else {
      runStep(0);
    }

    return {
      ok: true,
      message: `Continuous "${continuousOption.label}" running`,
    };
  } catch (error) {
    activeLoopId += 1;
    isContinuousActive = false;
    clearLoopTimers();
    return {
      ok: false,
      message: error?.message || 'Failed to start continuous vibration.',
    };
  }
}

export function stopContinuousVibration() {
  activeLoopId += 1;
  isContinuousActive = false;
  clearLoopTimers();

  try {
    if (
      Platform.OS === 'web' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function'
    ) {
      navigator.vibrate(0);
    } else {
      Vibration.cancel();
    }
    return {
      ok: true,
      message: 'Continuous vibration stopped',
    };
  } catch (error) {
    return {
      ok: false,
      message: error?.message || 'Failed to stop vibration.',
    };
  }
}

export async function triggerSelectionTick() {
  try {
    await Haptics.selectionAsync();
    return { ok: true, message: 'Selection tick triggered' };
  } catch (error) {
    return {
      ok: false,
      message: error?.message || 'Selection haptic unavailable.',
    };
  }
}

export async function triggerNotificationTest(testOption) {
  try {
    await Haptics.notificationAsync(testOption.type);
    return {
      ok: true,
      message: `${testOption.label} notification haptic triggered`,
    };
  } catch (error) {
    return {
      ok: false,
      message: error?.message || `${testOption.label} notification haptic failed.`,
    };
  }
}

export async function triggerAndroidNativeTest(testOption) {
  if (Platform.OS !== 'android') {
    return {
      ok: false,
      message: 'Android native haptics are only available on Android devices.',
    };
  }

  const apiLevel = Number(Platform.Version);
  if (Number.isFinite(apiLevel) && apiLevel < testOption.minApi) {
    return {
      ok: false,
      message: `${testOption.label} requires Android API ${testOption.minApi}+ (device is API ${apiLevel}).`,
    };
  }

  try {
    await Haptics.performAndroidHapticsAsync(testOption.type);
    return {
      ok: true,
      message: `Android ${testOption.label} haptic triggered`,
    };
  } catch (error) {
    return {
      ok: false,
      message: error?.message || `${testOption.label} is not supported on this device.`,
    };
  }
}
