import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  CONTINUOUS_PATTERNS,
  INTENSITY_OPTIONS,
} from '../constants/hapticsConfig';
import { RADII, SPACING, THEMES } from '../constants/themes';
import { triggerSelectionTick } from '../services/vibrationService';
import { formatSyncTimestamp } from '../utils/friendRules';
import {
  formatRecipientsLabel,
  getSenderConnectionState,
} from '../utils/sessionRules';
import { ChevronRightIcon, IrritateWaveIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { JoDeSymbol } from '../components/JoDeWordmark';
import { OptionChipGroup } from '../components/OptionChipGroup';
import { ScreenHeader } from '../components/ScreenHeader';

function formatElapsed(totalSeconds) {
  const mins = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const secs = String(totalSeconds % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export function SendTouchScreen({
  themeId,
  selectedFriends = [],
  customMessage,
  initialRhythmId,
  outgoingSession = null,
  lastEndedOutgoing = null,
  incomingSession = null,
  isConnecting = false,
  sessionSyncError = '',
  refreshing = false,
  lastUpdatedAt = 0,
  onRefresh,
  vibrationEnabled = true,
  onStartRemoteSession,
  onUpdateRemoteRhythm,
  onStopOutgoingSession,
  onStopIncomingSession,
  onBack,
  onOpenRecipients,
  onOpenNotifications,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const [viewRole, setViewRole] = useState(
    incomingSession ? 'receiver' : 'sender'
  );
  const [selectedRhythm, setSelectedRhythm] = useState(
    () =>
      CONTINUOUS_PATTERNS.find((p) => p.id === initialRhythmId) ||
      CONTINUOUS_PATTERNS[0]
  );
  const [selectedIntensity, setSelectedIntensity] = useState(
    INTENSITY_OPTIONS[1] // Medium default
  );
  const [senderIdentityVisible, setSenderIdentityVisible] = useState(true);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [localError, setLocalError] = useState('');

  // Strictly isolated incoming state (no TEST PREVIEW controls)
  const isOutgoingActive =
    outgoingSession?.status === 'waiting' ||
    outgoingSession?.status === 'active';
  const isIncomingActive =
    incomingSession?.status === 'waiting' ||
    incomingSession?.status === 'active';

  useEffect(() => {
    if (!isIncomingActive && viewRole === 'receiver') {
      setViewRole('sender');
    }
  }, [isIncomingActive, viewRole]);

  useEffect(() => {
    if (!outgoingSession?.rhythmId) return;
    const matchedRhythm = CONTINUOUS_PATTERNS.find(
      (p) => p.id === outgoingSession.rhythmId
    );
    if (matchedRhythm) setSelectedRhythm(matchedRhythm);
    const matchedIntensity = INTENSITY_OPTIONS.find(
      (i) => i.id === outgoingSession.intensityId
    );
    if (matchedIntensity) setSelectedIntensity(matchedIntensity);
  }, [outgoingSession?.rhythmId, outgoingSession?.intensityId]);

  useEffect(() => {
    const activeRemote = viewRole === 'sender' ? outgoingSession : incomingSession;
    const running =
      activeRemote?.status === 'waiting' || activeRemote?.status === 'active';
    if (!running) {
      setElapsedSeconds(0);
      return undefined;
    }

    setElapsedSeconds(0);
    const tick = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(tick);
  }, [
    viewRole,
    outgoingSession?.sessionId,
    outgoingSession?.status,
    incomingSession?.sessionId,
    incomingSession?.status,
  ]);

  const handleSelectRhythm = async (option) => {
    setSelectedRhythm(option);
    setLocalError('');

    if (viewRole === 'sender' && isOutgoingActive) {
      const res = await onUpdateRemoteRhythm({
        rhythmId: option.id,
        intensityId: selectedIntensity.id,
      });
      if (!res?.ok && res?.message) setLocalError(res.message);
      return;
    }

    triggerSelectionTick();
  };

  const handleSelectIntensity = async (option) => {
    setSelectedIntensity(option);
    setLocalError('');

    if (viewRole === 'sender' && isOutgoingActive) {
      const res = await onUpdateRemoteRhythm({
        rhythmId: selectedRhythm.id,
        intensityId: option.id,
      });
      if (!res?.ok && res?.message) setLocalError(res.message);
      return;
    }

    triggerSelectionTick();
  };

  const safeSelectedFriends = Array.isArray(selectedFriends)
    ? selectedFriends.filter(Boolean)
    : [];

  // SENDER ONLY: Starts remote Firestore session without ever triggering local vibration
  const handleStartRemote = async () => {
    if (isConnecting) return;
    setLocalError('');

    if (safeSelectedFriends.length === 0) {
      setLocalError('Select at least 1 accepted friend before pressing IRRITATE.');
      return;
    }

    const res = await onStartRemoteSession({
      rhythmId: selectedRhythm.id,
      intensityId: selectedIntensity.id,
      senderIdentityVisible,
    });
    if (!res?.ok && res?.message) {
      setLocalError(res.message);
    }
  };

  const connectionState = getSenderConnectionState(
    outgoingSession || lastEndedOutgoing,
    isConnecting
  );

  const recipientsLabel = formatRecipientsLabel(safeSelectedFriends);

  const displayNotificationTitle = senderIdentityVisible
    ? 'JoDe • Your Display Name'
    : 'JoDe • Private Touch';
  const displayNotificationBody =
    customMessage?.trim() || 'You received a touch!';

  const incomingRhythmLabel =
    CONTINUOUS_PATTERNS.find((p) => p.id === incomingSession?.rhythmId)?.label ||
    selectedRhythm.label;

  const incomingSenderName = incomingSession?.senderIdentityVisible
    ? incomingSession.senderDisplayName || 'Friend'
    : 'Private Touch';

  const handleManualRefresh = async () => {
    if (refreshing || !onRefresh) return;
    triggerSelectionTick();
    setLocalError('');
    const res = await onRefresh();
    if (res && !res.ok && !res.skipped && res.message) {
      setLocalError(res.message);
    }
  };

  return (
    <AtmosphericBackground theme={theme}>
      <ScreenHeader
        title="Touch Session"
        subtitle="Rhythm, strength & identity"
        rightText={formatSyncTimestamp(lastUpdatedAt) || undefined}
        onRefresh={handleManualRefresh}
        refreshing={refreshing}
        onBack={onBack}
        theme={theme}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: horizontalPad },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleManualRefresh}
            tintColor={theme.primary}
            colors={[theme.primary]}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        {isIncomingActive ? (
          <View style={[styles.roleTabs, { borderBottomColor: theme.border }]}>
            {[
              { id: 'sender', label: 'Sender Flow' },
              { id: 'receiver', label: 'Incoming (Live)' },
            ].map((item) => {
              const active = viewRole === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    triggerSelectionTick();
                    setViewRole(item.id);
                  }}
                  style={[
                    styles.roleTab,
                    {
                      borderBottomColor: active ? theme.primary : 'transparent',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.roleTabText,
                      {
                        color: active ? theme.primary : theme.textMuted,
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
        ) : null}

        {localError || sessionSyncError ? (
          <View
            style={[
              styles.errorBanner,
              {
                backgroundColor: theme.dangerSoft,
                borderColor: theme.danger,
              },
            ]}
          >
            <Text style={[styles.errorText, { color: theme.danger }]}>
              {localError || sessionSyncError}
            </Text>
          </View>
        ) : null}

        {viewRole === 'sender' || !isIncomingActive ? (
          <>
            <Pressable
              accessibilityRole="button"
              disabled={isOutgoingActive || isConnecting}
              onPress={onOpenRecipients}
              style={({ pressed }) => [
                styles.lineRow,
                {
                  borderBottomColor: theme.border,
                  opacity:
                    isOutgoingActive || isConnecting ? 0.6 : pressed ? 0.72 : 1,
                },
              ]}
            >
              <View style={styles.lineTextWrap}>
                <Text style={[styles.overline, { color: theme.textMuted }]}>
                  RECIPIENTS
                </Text>
                <Text
                  style={[
                    styles.lineTitle,
                    {
                      color:
                        safeSelectedFriends.length > 0
                          ? theme.primary
                          : theme.textPrimary,
                    },
                  ]}
                  numberOfLines={2}
                >
                  {recipientsLabel}
                </Text>
              </View>
              <ChevronRightIcon color={theme.primary} size={16} />
            </Pressable>

            <OptionChipGroup
              label="Continuous Rhythm"
              options={CONTINUOUS_PATTERNS}
              selectedId={selectedRhythm.id}
              onSelect={handleSelectRhythm}
              theme={theme}
              disabled={isConnecting}
            />

            <OptionChipGroup
              label="Receiver Vibration Strength"
              options={INTENSITY_OPTIONS}
              selectedId={selectedIntensity.id}
              onSelect={handleSelectIntensity}
              theme={theme}
              disabled={isConnecting}
            />

            <View
              style={[styles.switchBlock, { borderBottomColor: theme.border }]}
            >
              <View style={styles.switchTextWrap}>
                <Text style={[styles.switchTitle, { color: theme.textPrimary }]}>
                  Show my identity
                </Text>
                <Text style={[styles.switchSub, { color: theme.textSecondary }]}>
                  {senderIdentityVisible
                    ? 'Receiver sees your display name.'
                    : 'Your name, username, and photo stay hidden.'}
                </Text>
              </View>
              <Switch
                disabled={isOutgoingActive || isConnecting}
                value={senderIdentityVisible}
                onValueChange={(val) => {
                  triggerSelectionTick();
                  setSenderIdentityVisible(val);
                }}
                trackColor={{
                  false: theme.borderStrong,
                  true: theme.secondary,
                }}
                thumbColor={theme.surfaceSolid}
              />
            </View>

            <View style={styles.previewHeader}>
              <Text style={[styles.overline, { color: theme.textMuted }]}>
                NOTIFICATION PREVIEW
              </Text>
              <Pressable accessibilityRole="button" onPress={onOpenNotifications}>
                <Text style={[styles.editLink, { color: theme.primary }]}>
                  Edit message
                </Text>
              </Pressable>
            </View>

            <View
              style={[
                styles.notifPreview,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={styles.notifTopRow}>
                <JoDeSymbol size={18} />
                <Text
                  style={[styles.notifTitle, { color: theme.textPrimary }]}
                  numberOfLines={1}
                >
                  {displayNotificationTitle}
                </Text>
              </View>
              <Text style={[styles.notifBody, { color: theme.textSecondary }]}>
                {displayNotificationBody}
              </Text>
            </View>

            {/* Remote Sender Action */}
            <View style={styles.circleActionWrap}>
              <View
                style={[
                  styles.connectionPill,
                  {
                    backgroundColor: theme.surface,
                    borderColor:
                      connectionState.key === 'active'
                        ? theme.primary
                        : theme.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.connectionLabel,
                    {
                      color:
                        connectionState.key === 'active'
                          ? theme.primary
                          : theme.textSecondary,
                    },
                  ]}
                >
                  {connectionState.label}
                </Text>
              </View>

              {isOutgoingActive ? (
                <>
                  <Text
                    style={[
                      styles.timerText,
                      { color: theme.primary },
                      styles.tabularNums,
                    ]}
                  >
                    {selectedRhythm.label} • {formatElapsed(elapsedSeconds)}
                  </Text>
                  <Text style={[styles.syncDetail, { color: theme.textSecondary }]}>
                    {connectionState.detail} (Your phone does not vibrate)
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onStopOutgoingSession('sender')}
                    style={({ pressed }) => [
                      styles.circleStopBtn,
                      {
                        backgroundColor: pressed
                          ? theme.dangerSoft
                          : theme.danger,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.circleBtnLabel,
                        { color: theme.textOnPrimary },
                      ]}
                    >
                      STOP
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={isConnecting}
                    onPress={handleStartRemote}
                    style={({ pressed }) => [
                      styles.circleStartBtn,
                      {
                        backgroundColor: pressed
                          ? theme.primaryPressed
                          : theme.primary,
                        opacity:
                          isConnecting || safeSelectedFriends.length === 0
                            ? 0.65
                            : 1,
                      },
                    ]}
                  >
                    {isConnecting ? (
                      <ActivityIndicator
                        size="large"
                        color={theme.textOnPrimary}
                      />
                    ) : (
                      <>
                        <IrritateWaveIcon
                          color={theme.textOnPrimary}
                          accentColor={theme.textOnPrimary}
                          size={24}
                        />
                        <Text
                          style={[
                            styles.circleBtnLabel,
                            { color: theme.textOnPrimary },
                          ]}
                        >
                          IRRITATE
                        </Text>
                      </>
                    )}
                  </Pressable>
                  <Text style={[styles.syncDetail, { color: theme.textSecondary }]}>
                    {connectionState.detail}
                  </Text>
                </>
              )}
            </View>
          </>
        ) : (
          /* Live Incoming View (only rendered while a genuine remote incoming session is active) */
          <View style={styles.incomingStage}>
            <View
              style={[
                styles.incomingCard,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.primary,
                },
              ]}
            >
              <Text style={[styles.overline, { color: theme.textMuted }]}>
                ACTIVE INCOMING TOUCH
              </Text>
              <Text style={[styles.incomingSender, { color: theme.textPrimary }]}>
                {incomingSenderName}
              </Text>
              <Text style={[styles.incomingMeta, { color: theme.textSecondary }]}>
                Rhythm: {incomingRhythmLabel} •{' '}
                {incomingSession.senderIdentityVisible
                  ? 'Identity visible'
                  : 'Identity hidden by sender'}
              </Text>
              <Text style={[styles.incomingMsg, { color: theme.textPrimary }]}>
                "{incomingSession.customMessage || 'You received a touch!'}"
              </Text>
              <Text style={[styles.syncDetail, { color: theme.primary }]}>
                {vibrationEnabled
                  ? 'Vibrating on this device'
                  : 'Vibration disabled in your JoDe settings'}
              </Text>
            </View>

            <View style={styles.circleActionWrap}>
              <Text
                style={[
                  styles.timerText,
                  { color: theme.primary },
                  styles.tabularNums,
                ]}
              >
                Active • {formatElapsed(elapsedSeconds)}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => onStopIncomingSession('receiver')}
                style={({ pressed }) => [
                  styles.circleStopBtn,
                  {
                    backgroundColor: pressed ? theme.dangerSoft : theme.danger,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.circleBtnLabel,
                    { color: theme.textOnPrimary },
                  ]}
                >
                  STOP
                </Text>
              </Pressable>

              <Text style={[styles.safetyHint, { color: theme.textMuted }]}>
                Either sender or receiver can press STOP at any time. Sessions
                auto-stop after 120 seconds.
              </Text>
            </View>
          </View>
        )}
      </ScrollView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: SPACING.sm,
    paddingBottom: 36,
  },
  roleTabs: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    marginBottom: SPACING.sm,
  },
  roleTab: {
    flex: 1,
    minHeight: 44,
    borderBottomWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roleTabText: {
    fontSize: 14,
  },
  errorBanner: {
    marginTop: SPACING.sm,
    marginBottom: SPACING.sm,
    padding: 12,
    borderRadius: RADII.sm,
    borderWidth: 1,
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  lineRow: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  lineTextWrap: {
    flex: 1,
  },
  overline: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  lineTitle: {
    marginTop: 4,
    fontSize: 15,
    fontWeight: '600',
  },
  switchBlock: {
    marginTop: SPACING.lg,
    paddingVertical: 14,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
  },
  switchTextWrap: {
    flex: 1,
  },
  switchTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  switchSub: {
    marginTop: 3,
    fontSize: 12,
    lineHeight: 17,
  },
  previewHeader: {
    marginTop: SPACING.lg,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  editLink: {
    fontSize: 12,
    fontWeight: '700',
  },
  notifPreview: {
    padding: 14,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  notifTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  notifTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  notifBody: {
    marginTop: 6,
    fontSize: 14,
  },
  circleActionWrap: {
    marginTop: SPACING.lg,
    alignItems: 'center',
    gap: 10,
  },
  connectionPill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  connectionLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  circleStartBtn: {
    width: 148,
    height: 148,
    borderRadius: 74,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
    elevation: 4,
    shadowColor: '#182423',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 12,
  },
  circleStopBtn: {
    width: 148,
    height: 148,
    borderRadius: 74,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    elevation: 4,
    shadowColor: '#182423',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 12,
  },
  circleBtnLabel: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 1.3,
    textAlign: 'center',
  },
  timerText: {
    fontSize: 15,
    fontWeight: '700',
  },
  tabularNums: {
    fontVariant: ['tabular-nums'],
  },
  syncDetail: {
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
    paddingHorizontal: 12,
  },
  incomingStage: {
    marginTop: SPACING.md,
  },
  incomingCard: {
    padding: 18,
    borderRadius: RADII.md,
    borderWidth: 1,
    gap: 6,
  },
  incomingSender: {
    fontSize: 20,
    fontWeight: '700',
  },
  incomingMeta: {
    fontSize: 13,
  },
  incomingMsg: {
    marginTop: 4,
    fontSize: 14,
    fontWeight: '600',
  },
  safetyHint: {
    marginTop: 8,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    paddingHorizontal: 10,
  },
});
