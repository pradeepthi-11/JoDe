import * as Haptics from 'expo-haptics';

export const INTENSITY_OPTIONS = [
  {
    id: 'light',
    label: 'Light',
    detail: 'Subtle tap',
    impactStyle: Haptics.ImpactFeedbackStyle.Light,
    durationMs: 28,
  },
  {
    id: 'medium',
    label: 'Medium',
    detail: 'Balanced',
    impactStyle: Haptics.ImpactFeedbackStyle.Medium,
    durationMs: 45,
  },
  {
    id: 'heavy',
    label: 'Heavy',
    detail: 'Strong',
    impactStyle: Haptics.ImpactFeedbackStyle.Heavy,
    durationMs: 70,
  },
  {
    id: 'soft',
    label: 'Soft',
    detail: 'Cushioned',
    impactStyle: Haptics.ImpactFeedbackStyle.Soft,
    durationMs: 35,
  },
  {
    id: 'rigid',
    label: 'Rigid',
    detail: 'Crisp snap',
    impactStyle: Haptics.ImpactFeedbackStyle.Rigid,
    durationMs: 42,
  },
];

export const TAP_PATTERNS = [
  {
    id: 'single',
    label: 'Single Tap',
    description: 'Uses selected intensity',
    kind: 'impact',
  },
  {
    id: 'double',
    label: 'Double Tap',
    description: 'Two quick pulses',
    kind: 'pattern',
    pattern: [0, 50, 80, 50],
  },
  {
    id: 'long',
    label: 'Long Pulse',
    description: '240 ms hold vibration',
    kind: 'duration',
    durationMs: 240,
  },
  {
    id: 'heartbeat',
    label: 'Cadence',
    description: 'Short-long rhythm',
    kind: 'pattern',
    pattern: [0, 65, 95, 125],
  },
];

export const CONTINUOUS_PATTERNS = [
  {
    id: 'steady',
    label: 'Steady',
    description: 'Continuous steady vibration',
    // 580 ms one-shot pulse + 25 ms handoff prevents Android LRA/HAL stalls
    steps: [{ vibrateMs: 580, pauseMs: 25 }],
  },
  {
    id: 'pulse',
    label: 'Pulse',
    description: 'Regular rhythmic beat',
    steps: [{ vibrateMs: 160, pauseMs: 180 }],
  },
  {
    id: 'double-beat',
    label: 'Double Beat',
    description: 'Two pulses with pause',
    steps: [
      { vibrateMs: 90, pauseMs: 95 },
      { vibrateMs: 135, pauseMs: 360 },
    ],
  },
  {
    id: 'rapid',
    label: 'Rapid',
    description: 'Fast repeating buzz',
    steps: [{ vibrateMs: 80, pauseMs: 75 }],
  },
];

export const NOTIFICATION_TESTS = [
  {
    id: 'success',
    label: 'Success',
    type: Haptics.NotificationFeedbackType.Success,
  },
  {
    id: 'warning',
    label: 'Warning',
    type: Haptics.NotificationFeedbackType.Warning,
  },
  {
    id: 'error',
    label: 'Error',
    type: Haptics.NotificationFeedbackType.Error,
  },
];

export const ANDROID_NATIVE_TESTS = [
  {
    id: 'confirm',
    label: 'Confirm',
    minApi: 30,
    type: Haptics.AndroidHaptics.Confirm,
  },
  {
    id: 'reject',
    label: 'Reject',
    minApi: 30,
    type: Haptics.AndroidHaptics.Reject,
  },
  {
    id: 'keyboard',
    label: 'Keyboard Tap',
    minApi: 1,
    type: Haptics.AndroidHaptics.Keyboard_Tap,
  },
  {
    id: 'long-press',
    label: 'Long Press',
    minApi: 1,
    type: Haptics.AndroidHaptics.Long_Press,
  },
  {
    id: 'clock-tick',
    label: 'Clock Tick',
    minApi: 1,
    type: Haptics.AndroidHaptics.Clock_Tick,
  },
];
