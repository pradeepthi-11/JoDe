import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import {
  checkJoDeIdAvailability,
  mapJoDeIdError,
  reserveInitialJoDeId,
  updateJoDeId,
} from '../services/joDeIdService';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  CHANGE_WINDOW_DAYS,
  formatAvailableDate,
  getJoDeIdChangeLimitStatus,
  JODE_ID_MAX_LENGTH,
  MAX_CHANGES_PER_WINDOW,
  normalizeJoDeId,
  validateJoDeIdFormat,
} from '../utils/joDeIdRules';
import { IrritateWaveIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { ScreenHeader } from '../components/ScreenHeader';

export function JoDeIdScreen({
  themeId,
  mode = 'edit', // 'setup' | 'edit'
  user,
  userProfile,
  initialId = '',
  fallbackDisplayName = '',
  onComplete,
  onBack,
  onSignOut,
}) {
  const theme = THEMES[themeId] || THEMES.ocean;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const isSetup = mode === 'setup';
  const currentJoDeId = userProfile?.joDeId || null;
  const limitStatus = getJoDeIdChangeLimitStatus(userProfile);

  const [idInput, setIdInput] = useState(() =>
    isSetup ? initialId || '' : currentJoDeId || ''
  );
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [availability, setAvailability] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');

  const handleCheckAvailability = useCallback(
    async (overrideInput) => {
      const target =
        typeof overrideInput === 'string' ? overrideInput : idInput;
      setErrorMessage('');
      setAvailability(null);

      setChecking(true);
      try {
        const res = await checkJoDeIdAvailability(target, currentJoDeId);
        setAvailability(res);
      } catch (error) {
        setErrorMessage(mapJoDeIdError(error));
      } finally {
        setChecking(false);
      }
    },
    [idInput, currentJoDeId]
  );

  // Sync initialId if provided after mount and run an initial availability check.
  useEffect(() => {
    if (!isSetup || !initialId || !user?.uid) return;
    setIdInput((prev) => (prev ? prev : initialId));
    handleCheckAvailability(initialId);
    // Run when setup user or initialId becomes ready
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSetup, user?.uid, initialId]);

  const handleSave = async () => {
    if (saving || checking) return;
    setErrorMessage('');

    if (!isSetup && !limitStatus.canChange) {
      const nextStr = formatAvailableDate(limitStatus.nextAvailableAt);
      setErrorMessage(
        `You have reached the limit of ${MAX_CHANGES_PER_WINDOW} JoDe ID changes in ${CHANGE_WINDOW_DAYS} days. Next change available ${nextStr}.`
      );
      return;
    }

    const trimmed = idInput.trim();
    const format = validateJoDeIdFormat(trimmed);

    // Allow checkJoDeIdAvailability to surface case-insensitive conflicts too
    if (!format.valid && !/^[a-zA-Z0-9_]{4,20}$/.test(trimmed)) {
      setErrorMessage(format.error);
      return;
    }

    setSaving(true);
    try {
      const updatedProfile = isSetup
        ? await reserveInitialJoDeId(user, trimmed, fallbackDisplayName)
        : await updateJoDeId(user, trimmed);

      triggerSelectionTick();
      if (onComplete) {
        onComplete(updatedProfile);
      }
    } catch (error) {
      setErrorMessage(mapJoDeIdError(error));
    } finally {
      setSaving(false);
    }
  };

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 12 : 54;

  const normalizedPreview = normalizeJoDeId(idInput);
  const isSaveDisabled =
    saving || checking || (!isSetup && !limitStatus.canChange);

  return (
    <AtmosphericBackground theme={theme}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {!isSetup ? (
          <ScreenHeader
            title="Edit JoDe ID"
            subtitle="Customize your unique public ID"
            onBack={onBack}
            theme={theme}
          />
        ) : (
          <View style={[styles.setupTopBar, { paddingTop: topInset, paddingHorizontal: horizontalPad }]}>
            <View style={styles.setupBrandRow}>
              <View
                style={[styles.logoBadge, { backgroundColor: theme.primary }]}
              >
                <IrritateWaveIcon
                  color={theme.textOnPrimary}
                  accentColor={theme.textOnPrimary}
                  size={18}
                />
              </View>
              <Text style={[styles.setupBrand, { color: theme.textPrimary }]}>
                JoDe
              </Text>
            </View>
            {onSignOut ? (
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={onSignOut}
                style={({ pressed }) => [
                  styles.signOutLink,
                  { opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <Text style={[styles.signOutText, { color: theme.danger }]}>
                  Sign Out
                </Text>
              </Pressable>
            ) : null}
          </View>
        )}

        <ScrollView
          contentContainerStyle={[
            styles.content,
            { paddingHorizontal: horizontalPad },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {isSetup ? (
            <View style={styles.setupIntro}>
              <Text style={[styles.setupTitle, { color: theme.textPrimary }]}>
                Choose Your JoDe ID
              </Text>
              <Text
                style={[styles.setupSubtitle, { color: theme.textSecondary }]}
              >
                Friends use your unique JoDe ID to find you. Your email stays private.
              </Text>
            </View>
          ) : (
            <View
              style={[
                styles.currentIdRow,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            >
              <Text style={[styles.overline, { color: theme.textMuted }]}>
                CURRENT JoDe ID
              </Text>
              <Text style={[styles.currentIdValue, { color: theme.primary }]}>
                @{currentJoDeId}
              </Text>
            </View>
          )}

          {/* Change Limit Status (Edit mode) */}
          {!isSetup ? (
            <View
              style={[
                styles.limitBanner,
                {
                  backgroundColor: limitStatus.canChange
                    ? theme.surface
                    : theme.dangerSoft,
                  borderColor: limitStatus.canChange
                    ? theme.border
                    : theme.danger,
                },
              ]}
            >
              <Text
                style={[
                  styles.limitTitle,
                  {
                    color: limitStatus.canChange
                      ? theme.textPrimary
                      : theme.danger,
                  },
                ]}
              >
                {limitStatus.canChange
                  ? `${limitStatus.remainingChanges} of ${MAX_CHANGES_PER_WINDOW} ID changes left (${CHANGE_WINDOW_DAYS}-day window)`
                  : `Rolling ${CHANGE_WINDOW_DAYS}-day limit reached (${MAX_CHANGES_PER_WINDOW} max)`}
              </Text>
              <Text
                style={[
                  styles.limitSub,
                  {
                    color: limitStatus.canChange
                      ? theme.textSecondary
                      : theme.danger,
                  },
                ]}
              >
                {limitStatus.canChange
                  ? `Up to ${MAX_CHANGES_PER_WINDOW} changes allowed in any rolling ${CHANGE_WINDOW_DAYS}-day period. Failed attempts do not count.`
                  : `Next change available: ${formatAvailableDate(limitStatus.nextAvailableAt)}.`}
              </Text>
            </View>
          ) : (
            <Text style={[styles.initialNote, { color: theme.textMuted }]}>
              Setting your initial JoDe ID does not count toward the limit ({MAX_CHANGES_PER_WINDOW} changes per rolling {CHANGE_WINDOW_DAYS} days).
            </Text>
          )}

          {/* ID Input */}
          <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
            {isSetup ? 'YOUR JoDe ID' : 'NEW JoDe ID'}
          </Text>

          <View
            style={[
              styles.inputRow,
              {
                backgroundColor: theme.surfaceSolid,
                borderColor: theme.borderStrong,
              },
            ]}
          >
            <Text style={[styles.atPrefix, { color: theme.textMuted }]}>@</Text>
            <TextInput
              value={idInput}
              onChangeText={(text) => {
                setIdInput(text);
                if (availability) setAvailability(null);
                if (errorMessage) setErrorMessage('');
              }}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={JODE_ID_MAX_LENGTH}
              returnKeyType="done"
              onSubmitEditing={() => handleCheckAvailability()}
              placeholder="e.g. sam_river"
              placeholderTextColor={theme.textMuted}
              editable={!saving && (isSetup || limitStatus.canChange)}
              style={[styles.input, { color: theme.textPrimary }]}
            />
            {idInput !== normalizedPreview && normalizedPreview.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setIdInput(normalizedPreview);
                  setAvailability(null);
                  setErrorMessage('');
                }}
                style={[
                  styles.lowercaseChip,
                  { backgroundColor: theme.surfaceTinted },
                ]}
              >
                <Text
                  style={[styles.lowercaseChipText, { color: theme.primary }]}
                >
                  lowercase
                </Text>
              </Pressable>
            ) : null}
          </View>

          <Text style={[styles.rulesHint, { color: theme.textSecondary }]}>
            4–20 characters • lowercase letters, numbers, and underscores (_) • case-insensitive uniqueness
          </Text>

          {/* Check Availability Button */}
          <Pressable
            accessibilityRole="button"
            disabled={checking || saving || (!isSetup && !limitStatus.canChange)}
            onPress={() => handleCheckAvailability()}
            style={({ pressed }) => [
              styles.checkBtn,
              {
                backgroundColor: pressed
                  ? theme.surfaceTinted
                  : theme.surfaceSolid,
                borderColor: theme.borderStrong,
                opacity:
                  checking || saving || (!isSetup && !limitStatus.canChange)
                    ? 0.55
                    : 1,
              },
            ]}
          >
            {checking ? (
              <ActivityIndicator size="small" color={theme.primary} />
            ) : (
              <Text style={[styles.checkBtnText, { color: theme.primary }]}>
                Check Availability
              </Text>
            )}
          </Pressable>

          {/* Availability Result */}
          {availability ? (
            <View
              style={[
                styles.feedbackBanner,
                {
                  backgroundColor: availability.available
                    ? theme.surfaceTinted
                    : theme.dangerSoft,
                  borderColor: availability.available
                    ? theme.primary
                    : theme.danger,
                },
              ]}
            >
              <Text
                style={[
                  styles.feedbackText,
                  {
                    color: availability.available
                      ? theme.primary
                      : theme.danger,
                  },
                ]}
              >
                {availability.message}
              </Text>
            </View>
          ) : null}

          {/* Error Banner */}
          {errorMessage ? (
            <View
              style={[
                styles.feedbackBanner,
                {
                  backgroundColor: theme.dangerSoft,
                  borderColor: theme.danger,
                },
              ]}
            >
              <Text style={[styles.feedbackText, { color: theme.danger }]}>
                {errorMessage}
              </Text>
            </View>
          ) : null}

          {/* Save / Reserve CTA */}
          <Pressable
            accessibilityRole="button"
            disabled={isSaveDisabled}
            onPress={handleSave}
            style={({ pressed }) => [
              styles.saveBtn,
              {
                backgroundColor: pressed ? theme.primaryPressed : theme.primary,
                opacity: isSaveDisabled ? 0.5 : 1,
              },
            ]}
          >
            {saving ? (
              <ActivityIndicator size="small" color={theme.textOnPrimary} />
            ) : (
              <Text
                style={[styles.saveBtnText, { color: theme.textOnPrimary }]}
              >
                {isSetup ? 'Reserve JoDe ID & Continue' : 'Save JoDe ID'}
              </Text>
            )}
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  setupTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: SPACING.sm,
  },
  setupBrandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  logoBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  setupBrand: {
    ...TYPOGRAPHY.brand,
  },
  signOutLink: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  signOutText: {
    fontSize: 13,
    fontWeight: '700',
  },
  content: {
    paddingTop: SPACING.md,
    paddingBottom: 36,
  },
  setupIntro: {
    marginBottom: SPACING.md,
  },
  setupTitle: {
    ...TYPOGRAPHY.screenTitle,
  },
  setupSubtitle: {
    marginTop: 6,
    fontSize: 14,
    lineHeight: 20,
  },
  currentIdRow: {
    padding: 15,
    borderRadius: RADII.md,
    borderWidth: 1,
    marginBottom: SPACING.md,
  },
  overline: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  currentIdValue: {
    marginTop: 4,
    fontSize: 20,
    fontWeight: '700',
  },
  limitBanner: {
    padding: 13,
    borderRadius: RADII.md,
    borderWidth: 1,
    marginBottom: SPACING.lg,
  },
  limitTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  limitSub: {
    marginTop: 3,
    fontSize: 12,
    lineHeight: 17,
  },
  initialNote: {
    fontSize: 12,
    lineHeight: 18,
    marginBottom: SPACING.lg,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 8,
  },
  inputRow: {
    minHeight: 52,
    paddingHorizontal: 14,
    borderRadius: RADII.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  atPrefix: {
    fontSize: 17,
    fontWeight: '700',
  },
  input: {
    flex: 1,
    fontSize: 16,
    paddingVertical: 11,
  },
  lowercaseChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
  },
  lowercaseChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  rulesHint: {
    marginTop: 7,
    fontSize: 12,
    lineHeight: 17,
  },
  checkBtn: {
    marginTop: SPACING.md,
    minHeight: 46,
    borderRadius: RADII.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  feedbackBanner: {
    marginTop: SPACING.md,
    paddingHorizontal: 13,
    paddingVertical: 11,
    borderRadius: RADII.sm,
    borderWidth: 1,
  },
  feedbackText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  saveBtn: {
    marginTop: SPACING.lg,
    minHeight: 50,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
});
