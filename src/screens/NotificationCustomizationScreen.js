import { useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { INTENSITY_OPTIONS } from '../constants/hapticsConfig';
import { RADII, SPACING, THEMES } from '../constants/themes';
import {
  triggerSelectionTick,
  triggerTapFeedback,
} from '../services/vibrationService';
import {
  areNotificationPrefsEqual,
  DEFAULT_NOTIFICATION_PREFS,
  normalizeNotificationPrefs,
} from '../utils/notificationChannelRules';
import { BackChevronIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import {
  JoDeSymbol,
  JoDeWordmark,
  JODE_BRAND_CYAN,
} from '../components/JoDeWordmark';

const MAX_LEN = 80;

const LOCK_SCREEN_MODES = [
  { id: 'public', label: 'Show Content' },
  { id: 'private', label: 'Hide Sensitive' },
  { id: 'secret', label: 'Hide on Lock' },
];

export function NotificationCustomizationScreen({
  themeId,
  notificationPrefs,
  onSavePrefs,
  onBack,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const isCompactWidth = width < 360;
  const horizontalPad = isCompactWidth ? SPACING.md : SPACING.lg;
  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 6 : 48;

  const [draftPrefs, setDraftPrefs] = useState(() =>
    normalizeNotificationPrefs(notificationPrefs)
  );
  const [previewSenderVisible, setPreviewSenderVisible] = useState(true);
  const [messageFocused, setMessageFocused] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [localTestNotice, setLocalTestNotice] = useState('');
  const [saving, setSaving] = useState(false);

  // Sync draft when persisted prefs load initially while clean
  useEffect(() => {
    setDraftPrefs((prev) =>
      areNotificationPrefsEqual(prev, notificationPrefs)
        ? normalizeNotificationPrefs(notificationPrefs)
        : prev
    );
  }, [notificationPrefs]);

  const hasUnsavedChanges = !areNotificationPrefsEqual(
    draftPrefs,
    notificationPrefs
  );

  const updateDraft = (patch) => {
    setSavedNotice('');
    setDraftPrefs((prev) => ({ ...prev, ...patch }));
  };

  const handleSave = async () => {
    if (saving) return;
    triggerSelectionTick();
    setSaving(true);
    try {
      const clean = normalizeNotificationPrefs(draftPrefs);
      setDraftPrefs(clean);
      if (typeof onSavePrefs === 'function') {
        await onSavePrefs(clean);
      }
      setSavedNotice('Preferences saved on this device.');
    } finally {
      setSaving(false);
    }
  };

  const handleDone = async () => {
    if (hasUnsavedChanges) {
      await handleSave();
    }
    onBack();
  };

  const handleReset = () => {
    triggerSelectionTick();
    Alert.alert(
      'Reset notification settings?',
      'Restore default custom message, preview visibility, and remote vibration settings?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset to Defaults',
          style: 'destructive',
          onPress: () => {
            setDraftPrefs({ ...DEFAULT_NOTIFICATION_PREFS });
            setSavedNotice('Defaults staged — tap Save Changes to apply.');
          },
        },
      ]
    );
  };

  const handleBackPress = () => {
    if (!hasUnsavedChanges) {
      onBack();
      return;
    }
    Alert.alert(
      'Unsaved changes',
      'Save your notification customization changes before leaving?',
      [
        { text: 'Discard', style: 'destructive', onPress: onBack },
        { text: 'Save & Exit', onPress: handleDone },
        { text: 'Keep Editing', style: 'cancel' },
      ]
    );
  };

  const handleLocalVibrationTest = async () => {
    const res = await triggerTapFeedback({
      patternOption: { kind: 'duration', durationMs: 260 },
      intensityOption: INTENSITY_OPTIONS[1],
    });
    setLocalTestNotice(
      res.ok
        ? 'Local test vibration triggered on this phone only.'
        : res.message || 'Unable to trigger vibration.'
    );
  };

  const effectiveBody = draftPrefs.previewEnabled
    ? draftPrefs.customMessage.trim() || DEFAULT_NOTIFICATION_PREFS.customMessage
    : 'Notification preview hidden';

  return (
    <AtmosphericBackground theme={theme}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          style={[
            styles.header,
            {
              paddingTop: topInset,
              paddingHorizontal: horizontalPad,
              borderBottomColor: theme.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={handleBackPress}
            style={({ pressed }) => [
              styles.backBtn,
              {
                backgroundColor: pressed ? theme.accentSoft : theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <BackChevronIcon color={theme.textPrimary} size={17} />
          </Pressable>

          <View style={styles.headerTitles}>
            <Text
              style={[styles.headerTitle, { color: theme.textPrimary }]}
              numberOfLines={1}
            >
              Message Customization
            </Text>
            <Text
              style={[styles.headerSubtitle, { color: theme.textSecondary }]}
              numberOfLines={1}
            >
              Message, privacy &amp; remote vibration
            </Text>
          </View>

          {hasUnsavedChanges ? (
            <View
              style={[
                styles.headerUnsavedPill,
                { backgroundColor: theme.accentSoft },
              ]}
            >
              <View
                style={[styles.headerUnsavedDot, { backgroundColor: theme.accent }]}
              />
              <Text
                style={[styles.headerUnsavedText, { color: theme.textPrimary }]}
              >
                Unsaved
              </Text>
            </View>
          ) : null}
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.content,
            { paddingHorizontal: horizontalPad },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {hasUnsavedChanges ? (
            <View
              style={[
                styles.unsavedStrip,
                {
                  backgroundColor: theme.accentSoft,
                  borderColor: theme.border,
                },
              ]}
            >
              <View
                style={[styles.unsavedDot, { backgroundColor: theme.accent }]}
              />
              <Text style={[styles.unsavedText, { color: theme.textPrimary }]}>
                Unsaved changes — tap Save Changes or Done to keep them.
              </Text>
            </View>
          ) : savedNotice ? (
            <Text style={[styles.statusNoticeText, { color: theme.primary }]}>
              {savedNotice}
            </Text>
          ) : null}

          {/* CUSTOM MESSAGE */}
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              CUSTOM MESSAGE
            </Text>
            <Text style={[styles.charCount, { color: theme.textMuted }]}>
              {draftPrefs.customMessage.length}/{MAX_LEN}
            </Text>
          </View>

          <TextInput
            value={draftPrefs.customMessage}
            onChangeText={(text) =>
              updateDraft({ customMessage: text.slice(0, MAX_LEN) })
            }
            onFocus={() => setMessageFocused(true)}
            onBlur={() => setMessageFocused(false)}
            placeholder={DEFAULT_NOTIFICATION_PREFS.customMessage}
            placeholderTextColor={theme.textMuted}
            maxLength={MAX_LEN}
            returnKeyType="done"
            style={[
              styles.textInput,
              {
                color: theme.textPrimary,
                backgroundColor: theme.surface,
                borderColor: messageFocused ? theme.primary : theme.border,
              },
            ]}
          />

          {/* ANDROID-STYLE NOTIFICATION PREVIEW */}
          <View style={[styles.sectionHeaderRow, styles.sectionGap]}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              NOTIFICATION PREVIEW
            </Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => {
                triggerSelectionTick();
                setPreviewSenderVisible((v) => !v);
              }}
            >
              <Text style={[styles.linkAction, { color: theme.primary }]}>
                {previewSenderVisible ? 'Hide sender' : 'Show sender'}
              </Text>
            </Pressable>
          </View>

          <View
            style={[
              styles.androidPreviewCard,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <View style={styles.androidPreviewMetaRow}>
              <JoDeSymbol size={16} />
              <JoDeWordmark
                color={JODE_BRAND_CYAN}
                size={12}
              />
              <Text style={[styles.androidMetaDot, { color: theme.textMuted }]}>
                ·
              </Text>
              <Text style={[styles.androidMetaTime, { color: theme.textMuted }]}>
                now
              </Text>
              <View style={styles.flex} />
              <View
                style={[
                  styles.androidStatusBadge,
                  {
                    backgroundColor: draftPrefs.vibrationEnabled
                      ? theme.primarySoft
                      : theme.surfaceMuted,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.androidStatusPillText,
                    {
                      color: draftPrefs.vibrationEnabled
                        ? theme.primary
                        : theme.textMuted,
                    },
                  ]}
                >
                  {draftPrefs.vibrationEnabled ? 'Vibration on' : 'Silent'}
                </Text>
              </View>
            </View>

            <Text
              style={[styles.androidPreviewTitle, { color: theme.textPrimary }]}
              numberOfLines={1}
            >
              {previewSenderVisible ? 'Friend Name' : 'Private Touch'}
            </Text>
            <Text
              style={[styles.androidPreviewBody, { color: theme.textSecondary }]}
              numberOfLines={2}
            >
              {effectiveBody}
            </Text>
          </View>

          {/* REMOTE VIBRATION SETTINGS */}
          <View style={[styles.sectionHeaderRow, styles.sectionGap]}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              REMOTE VIBRATION
            </Text>
          </View>

          <View
            style={[
              styles.surfaceCard,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <View style={styles.settingRow}>
              <View style={styles.settingTextWrap}>
                <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
                  Remote Touch Vibration
                </Text>
                <Text style={[styles.rowSub, { color: theme.textMuted }]}>
                  {draftPrefs.vibrationEnabled
                    ? 'Active up to 120s per incoming wave (independent of OS alerts).'
                    : 'Off — incoming touches appear without vibrating.'}
                </Text>
              </View>
              <Switch
                value={draftPrefs.vibrationEnabled}
                onValueChange={(val) => {
                  triggerSelectionTick();
                  updateDraft({ vibrationEnabled: val });
                }}
                trackColor={{
                  false: theme.borderStrong,
                  true: theme.secondary,
                }}
                thumbColor={theme.surfaceSolid}
              />
            </View>

            <View
              style={[styles.insetDivider, { backgroundColor: theme.border }]}
            />

            <View style={styles.settingRow}>
              <View style={styles.settingTextWrap}>
                <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
                  Show Message Preview
                </Text>
                <Text style={[styles.rowSub, { color: theme.textMuted }]}>
                  Show your custom note inside incoming touch notifications.
                </Text>
              </View>
              <Switch
                value={draftPrefs.previewEnabled}
                onValueChange={(val) => {
                  triggerSelectionTick();
                  updateDraft({ previewEnabled: val });
                }}
                trackColor={{
                  false: theme.borderStrong,
                  true: theme.secondary,
                }}
                thumbColor={theme.surfaceSolid}
              />
            </View>
          </View>

          <View style={styles.testRow}>
            <Pressable
              accessibilityRole="button"
              onPress={handleLocalVibrationTest}
              style={({ pressed }) => [
                styles.localTestBtn,
                {
                  borderColor: theme.borderStrong,
                  backgroundColor: pressed ? theme.primarySoft : theme.surface,
                },
              ]}
            >
              <Text style={[styles.localTestText, { color: theme.primary }]}>
                Test device vibration
              </Text>
            </Pressable>
            {localTestNotice ? (
              <Text
                style={[styles.localTestFeedback, { color: theme.textSecondary }]}
              >
                {localTestNotice}
              </Text>
            ) : null}
          </View>

          {/* LOCK-SCREEN CONTENT */}
          <View style={[styles.sectionHeaderRow, styles.sectionGap]}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              LOCK-SCREEN CONTENT
            </Text>
          </View>

          <View
            style={[
              styles.segmentedTrack,
              {
                backgroundColor: theme.surfaceMuted,
                borderColor: theme.border,
              },
            ]}
          >
            {LOCK_SCREEN_MODES.map((item) => {
              const active = draftPrefs.lockScreenVisibility === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    triggerSelectionTick();
                    updateDraft({ lockScreenVisibility: item.id });
                  }}
                  style={[
                    styles.segmentedTab,
                    active
                      ? [
                          styles.segmentedTabActive,
                          { backgroundColor: theme.primary },
                        ]
                      : null,
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={[
                      styles.segmentedTabText,
                      {
                        fontSize: isCompactWidth ? 11 : 12,
                        color: active
                          ? theme.textOnPrimary
                          : theme.textSecondary,
                        fontWeight: active ? '600' : '500',
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* SAVE ACTIONS */}
          <View style={styles.actionsContainer}>
            <View style={styles.primaryActionsRow}>
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={handleSave}
                style={({ pressed }) => [
                  styles.savePrimaryBtn,
                  {
                    backgroundColor: pressed
                      ? theme.primaryPressed
                      : theme.primary,
                    opacity: saving ? 0.72 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.savePrimaryText,
                    { color: theme.textOnPrimary },
                  ]}
                >
                  {saving ? 'Saving...' : 'Save Changes'}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                onPress={handleDone}
                style={({ pressed }) => [
                  styles.doneSecondaryBtn,
                  {
                    borderColor: theme.borderStrong,
                    backgroundColor: pressed
                      ? theme.surfaceTinted
                      : theme.surface,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.doneSecondaryText,
                    { color: theme.textPrimary },
                  ]}
                >
                  Done
                </Text>
              </Pressable>
            </View>

            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={handleReset}
              style={({ pressed }) => [
                styles.resetLinkBtn,
                { opacity: pressed ? 0.65 : 1 },
              ]}
            >
              <Text style={[styles.resetLinkText, { color: theme.textMuted }]}>
                Reset to defaults
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </AtmosphericBackground>
  );
}

const CARD_RADIUS = 14;
const CONTROL_RADIUS = 12;

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  header: {
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitles: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 19,
    fontWeight: '600',
    letterSpacing: -0.3,
  },
  headerSubtitle: {
    fontSize: 12,
    fontWeight: '400',
    marginTop: 1,
  },
  headerUnsavedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: RADII.pill,
  },
  headerUnsavedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  headerUnsavedText: {
    fontSize: 11,
    fontWeight: '600',
  },
  content: {
    paddingTop: SPACING.md,
    paddingBottom: 34,
  },
  unsavedStrip: {
    marginBottom: 14,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  unsavedDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  unsavedText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '500',
  },
  statusNoticeText: {
    marginBottom: 12,
    fontSize: 12,
    fontWeight: '500',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 7,
  },
  sectionGap: {
    marginTop: 18,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.7,
  },
  charCount: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  linkAction: {
    fontSize: 12,
    fontWeight: '600',
  },
  textInput: {
    minHeight: 44,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: CONTROL_RADIUS,
    borderWidth: 1,
    fontSize: 14,
  },
  androidPreviewCard: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: CARD_RADIUS,
    borderWidth: 1,
  },
  androidPreviewMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  androidAppBadge: {
    width: 19,
    height: 19,
    borderRadius: 9.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  androidAppLabel: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  androidMetaDot: {
    fontSize: 11,
  },
  androidMetaTime: {
    fontSize: 11,
  },
  androidStatusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: RADII.pill,
  },
  androidStatusPillText: {
    fontSize: 10.5,
    fontWeight: '500',
  },
  androidPreviewTitle: {
    marginTop: 5,
    fontSize: 14,
    fontWeight: '600',
  },
  androidPreviewBody: {
    marginTop: 2,
    fontSize: 13,
    lineHeight: 18,
  },
  surfaceCard: {
    borderRadius: CARD_RADIUS,
    borderWidth: 1,
    overflow: 'hidden',
  },
  settingRow: {
    minHeight: 54,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  insetDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 14,
  },
  settingTextWrap: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '500',
  },
  rowSub: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 16,
  },
  testRow: {
    marginTop: 8,
    gap: 5,
  },
  localTestBtn: {
    alignSelf: 'flex-start',
    minHeight: 34,
    paddingHorizontal: 12,
    borderRadius: RADII.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  localTestText: {
    fontSize: 12,
    fontWeight: '500',
  },
  localTestFeedback: {
    fontSize: 11.5,
  },
  segmentedTrack: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: CONTROL_RADIUS,
    borderWidth: 1,
    gap: 3,
  },
  segmentedTab: {
    flex: 1,
    minHeight: 36,
    paddingHorizontal: 6,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedTabActive: {
    elevation: 1,
  },
  segmentedTabText: {
    textAlign: 'center',
  },
  actionsContainer: {
    marginTop: 18,
    gap: 6,
  },
  primaryActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  savePrimaryBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: CONTROL_RADIUS,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savePrimaryText: {
    fontSize: 14,
    fontWeight: '600',
  },
  doneSecondaryBtn: {
    minHeight: 44,
    minWidth: 92,
    borderRadius: CONTROL_RADIUS,
    borderWidth: 1,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneSecondaryText: {
    fontSize: 14,
    fontWeight: '600',
  },
  resetLinkBtn: {
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  resetLinkText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
});
