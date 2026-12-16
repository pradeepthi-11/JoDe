import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES } from '../constants/themes';
import { triggerSelectionTick } from '../services/vibrationService';
import { IrritateWaveIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { ScreenHeader } from '../components/ScreenHeader';

const MAX_LEN = 80;
const DEFAULT_MESSAGE = 'You received a touch!';

const LOCK_SCREEN_MODES = [
  { id: 'public', label: 'Show Content' },
  { id: 'private', label: 'Hide Sensitive' },
  { id: 'secret', label: 'Hide on Lock' },
];

export function NotificationCustomizationScreen({
  themeId,
  notificationPrefs,
  onUpdatePrefs,
  onBack,
}) {
  const theme = THEMES[themeId] || THEMES.ocean;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const [previewSenderVisible, setPreviewSenderVisible] = useState(true);
  const [savedNotice, setSavedNotice] = useState('');

  const messageText = notificationPrefs.customMessage;
  const effectiveBody = notificationPrefs.previewEnabled
    ? messageText.trim() || DEFAULT_MESSAGE
    : 'Notification preview hidden';

  const handleSavePreview = () => {
    triggerSelectionTick();
    if (!messageText.trim()) {
      onUpdatePrefs({ customMessage: DEFAULT_MESSAGE });
    }
    setSavedNotice('Updated locally (sync awaits Firebase)');
  };

  return (
    <AtmosphericBackground theme={theme}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScreenHeader
          title="Notifications"
          subtitle="Message & receiver display"
          onBack={onBack}
          theme={theme}
        />

        <ScrollView
          contentContainerStyle={[
            styles.content,
            { paddingHorizontal: horizontalPad },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.labelRow}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              CUSTOM MESSAGE
            </Text>
            <Text style={[styles.charCount, { color: theme.textMuted }]}>
              {messageText.length}/{MAX_LEN}
            </Text>
          </View>

          <TextInput
            value={messageText}
            onChangeText={(text) => {
              setSavedNotice('');
              onUpdatePrefs({ customMessage: text.slice(0, MAX_LEN) });
            }}
            placeholder={DEFAULT_MESSAGE}
            placeholderTextColor={theme.textMuted}
            maxLength={MAX_LEN}
            style={[
              styles.textInput,
              {
                color: theme.textPrimary,
                backgroundColor: theme.surface,
                borderColor: theme.borderStrong,
              },
            ]}
          />

          <View style={styles.buttonRow}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                triggerSelectionTick();
                onUpdatePrefs({ customMessage: DEFAULT_MESSAGE });
                setSavedNotice('Reset to default');
              }}
              style={[
                styles.resetBtn,
                { borderColor: theme.borderStrong, backgroundColor: theme.surface },
              ]}
            >
              <Text style={[styles.resetBtnText, { color: theme.textSecondary }]}>
                Reset
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={handleSavePreview}
              style={({ pressed }) => [
                styles.saveBtn,
                {
                  backgroundColor: pressed ? theme.primaryPressed : theme.primary,
                },
              ]}
            >
              <Text style={[styles.saveBtnText, { color: theme.textOnPrimary }]}>
                Apply Message
              </Text>
            </Pressable>
          </View>

          {savedNotice ? (
            <Text style={[styles.savedNote, { color: theme.primary }]}>
              {savedNotice}
            </Text>
          ) : null}

          <View style={styles.previewHeader}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              NOTIFICATION PREVIEW
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                triggerSelectionTick();
                setPreviewSenderVisible((v) => !v);
              }}
            >
              <Text style={[styles.toggleLink, { color: theme.primary }]}>
                {previewSenderVisible ? 'Hide sender' : 'Show sender'}
              </Text>
            </Pressable>
          </View>

          <View
            style={[
              styles.previewBox,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <View style={styles.previewTop}>
              <IrritateWaveIcon
                color={theme.primary}
                accentColor={theme.accent}
                size={16}
              />
              <Text style={[styles.previewTitle, { color: theme.textPrimary }]}>
                {previewSenderVisible
                  ? 'JoDe • Friend Name'
                  : 'JoDe • Private Touch'}
              </Text>
              <Text style={[styles.soundLabel, { color: theme.textMuted }]}>
                {notificationPrefs.soundEnabled ? 'Sound' : 'Silent'}
              </Text>
            </View>
            <Text style={[styles.previewBody, { color: theme.textSecondary }]}>
              {effectiveBody}
            </Text>
          </View>

          <Text
            style={[
              styles.sectionLabel,
              { color: theme.textMuted, marginTop: SPACING.xl, marginBottom: 6 },
            ]}
          >
            RECEIVER PREFERENCES
          </Text>

          <View style={[styles.group, { borderTopColor: theme.border }]}>
            {[
              {
                key: 'soundEnabled',
                title: 'Notification Sound',
                sub: 'Play a subtle chime alongside vibration',
              },
              {
                key: 'previewEnabled',
                title: 'Show Notification Preview',
                sub: 'Reveal touch message in the shade',
              },
              {
                key: 'vibrationEnabled',
                title: 'Vibration on Receive',
                sub: 'Follows Android system vibration controls',
              },
            ].map((item) => (
              <View
                key={item.key}
                style={[styles.switchRow, { borderBottomColor: theme.border }]}
              >
                <View style={styles.switchText}>
                  <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
                    {item.title}
                  </Text>
                  <Text style={[styles.rowSub, { color: theme.textSecondary }]}>
                    {item.sub}
                  </Text>
                </View>
                <Switch
                  value={notificationPrefs[item.key]}
                  onValueChange={(val) => {
                    triggerSelectionTick();
                    onUpdatePrefs({ [item.key]: val });
                  }}
                  trackColor={{
                    false: theme.borderStrong,
                    true: theme.secondary,
                  }}
                  thumbColor={theme.surfaceSolid}
                />
              </View>
            ))}
          </View>

          <Text
            style={[
              styles.sectionLabel,
              { color: theme.textMuted, marginTop: SPACING.lg, marginBottom: 8 },
            ]}
          >
            LOCK-SCREEN VISIBILITY
          </Text>
          <View style={styles.lockBar}>
            {LOCK_SCREEN_MODES.map((item) => {
              const active = notificationPrefs.lockScreenVisibility === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    triggerSelectionTick();
                    onUpdatePrefs({ lockScreenVisibility: item.id });
                  }}
                  style={[
                    styles.lockTab,
                    {
                      backgroundColor: active
                        ? theme.primary
                        : theme.surface,
                      borderColor: active ? theme.primary : theme.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.lockTabText,
                      {
                        color: active
                          ? theme.textOnPrimary
                          : theme.textSecondary,
                        fontWeight: active ? '700' : '500',
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  content: {
    paddingTop: SPACING.lg,
    paddingBottom: 36,
  },
  labelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  charCount: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  textInput: {
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: RADII.md,
    borderWidth: 1,
    fontSize: 15,
  },
  buttonRow: {
    marginTop: 10,
    flexDirection: 'row',
    gap: 10,
  },
  resetBtn: {
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  saveBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  savedNote: {
    marginTop: 8,
    fontSize: 12,
    fontWeight: '600',
  },
  previewHeader: {
    marginTop: SPACING.xl,
    marginBottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  toggleLink: {
    fontSize: 12,
    fontWeight: '700',
  },
  previewBox: {
    padding: 14,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  previewTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  previewTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  soundLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  previewBody: {
    marginTop: 8,
    fontSize: 14,
  },
  group: {
    borderTopWidth: 1,
  },
  switchRow: {
    minHeight: 60,
    paddingVertical: 11,
    paddingHorizontal: 2,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchText: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  rowSub: {
    marginTop: 2,
    fontSize: 12,
  },
  lockBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  lockTab: {
    minHeight: 42,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockTabText: {
    fontSize: 13,
  },
});
