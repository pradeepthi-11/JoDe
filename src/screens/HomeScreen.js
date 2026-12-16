import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ImageBackground,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { CONTINUOUS_PATTERNS } from '../constants/hapticsConfig';
import { SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import { getSenderConnectionState } from '../utils/sessionRules';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  ChevronRightIcon,
  ProfileIcon,
  RefreshIcon,
} from '../components/AppIcons';
import { OptionChipGroup } from '../components/OptionChipGroup';
import { TouchInstrument } from '../components/TouchInstrument';

const HOME_BACKGROUNDS = {
  ocean: require('../../assets/JoDe_Ocean_Background.jpg'),
  sunset: require('../../assets/JoDe_Sunset_Background.jpg'),
};

function formatElapsed(totalSeconds) {
  const mins = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const secs = String(totalSeconds % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export function HomeScreen({
  themeId,
  selectedFriends = [],
  outgoingSession = null,
  lastEndedOutgoing = null,
  isConnecting = false,
  refreshing = false,
  onRefresh,
  sessionSyncError = '',
  onStartRemoteSession,
  onUpdateRemoteRhythm,
  onStopOutgoingSession,
  onOpenProfile,
  onOpenRecipients,
  onOpenSendTouch,
}) {
  const theme = THEMES[themeId] || THEMES.ocean;
  const backgroundSource = theme.useHomePhoto ? HOME_BACKGROUNDS[theme.id] : null;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const [selectedRhythm, setSelectedRhythm] = useState(CONTINUOUS_PATTERNS[0]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [pressSignal, setPressSignal] = useState(0);
  const [localValidationError, setLocalValidationError] = useState('');

  const isWaveActive =
    outgoingSession?.status === 'waiting' ||
    outgoingSession?.status === 'active';

  // Keep rhythm chip synced to active remote session
  useEffect(() => {
    if (!outgoingSession?.rhythmId) return;
    const match = CONTINUOUS_PATTERNS.find(
      (p) => p.id === outgoingSession.rhythmId
    );
    if (match) {
      setSelectedRhythm(match);
    }
  }, [outgoingSession?.rhythmId]);

  useEffect(() => {
    if (!isWaveActive) {
      setElapsedSeconds(0);
      return undefined;
    }

    setElapsedSeconds(0);
    const tick = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(tick);
  }, [isWaveActive, outgoingSession?.sessionId]);

  // SENDER FLOW: Sends remote Firestore commands only; NEVER vibrates locally
  const handleIrritateOrStop = async () => {
    if (isConnecting) return;
    setPressSignal((prev) => prev + 1);
    setLocalValidationError('');

    if (isWaveActive) {
      await onStopOutgoingSession('sender');
      return;
    }

    if (selectedFriends.length === 0) {
      setLocalValidationError(
        'Select at least 1 friend before pressing IRRITATE.'
      );
      return;
    }

    const res = await onStartRemoteSession({
      rhythmId: selectedRhythm.id,
      intensityId: 'medium',
      senderIdentityVisible: true,
    });
    if (!res?.ok && res?.message) {
      setLocalValidationError(res.message);
    }
  };

  const handleSelectRhythm = async (option) => {
    setSelectedRhythm(option);
    setLocalValidationError('');

    if (isWaveActive) {
      const res = await onUpdateRemoteRhythm({ rhythmId: option.id });
      if (!res?.ok && res?.message) {
        setLocalValidationError(res.message);
      }
      return;
    }

    triggerSelectionTick();
  };

  const connectionState = getSenderConnectionState(
    outgoingSession || lastEndedOutgoing,
    isConnecting
  );

  const errorText = localValidationError || sessionSyncError;
  const statusText = errorText || connectionState.detail;

  const recipientSummary =
    selectedFriends.length === 0
      ? 'Select friend'
      : selectedFriends.length === 1
        ? `${selectedFriends[0].displayName} (@${selectedFriends[0].joDeId})`
        : `${selectedFriends.length} friends selected`;

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 12 : 56;

  const handleManualRefresh = async () => {
    if (refreshing || !onRefresh) return;
    triggerSelectionTick();
    setLocalValidationError('');
    const res = await onRefresh();
    if (res && !res.ok && !res.skipped && res.message) {
      setLocalValidationError(res.message);
    }
  };

  const content = (
    <ScrollView
      contentContainerStyle={[
        styles.scrollContent,
        { paddingTop: topInset, paddingHorizontal: horizontalPad },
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
      {/* Header */}
      <View
        style={[
          styles.headerBar,
          {
            backgroundColor: theme.surface,
            borderColor: theme.border,
          },
        ]}
      >
        <View style={styles.brandBlock}>
          <Text style={[styles.brandWordmark, { color: theme.textPrimary }]}>
            JoDe
          </Text>
          <Text style={[styles.tagline, { color: theme.textSecondary }]}>
            A little touch. Across any distance.
          </Text>
        </View>

        <View style={styles.headerRight}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh friends and sessions"
            disabled={refreshing}
            onPress={handleManualRefresh}
            style={({ pressed }) => [
              styles.profileBtn,
              {
                backgroundColor: pressed
                  ? theme.surfaceTinted
                  : theme.surfaceSolid,
                borderColor: theme.border,
                opacity: refreshing ? 0.65 : 1,
              },
            ]}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={theme.primary} />
            ) : (
              <RefreshIcon color={theme.primary} size={17} />
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open profile"
            onPress={onOpenProfile}
            style={({ pressed }) => [
              styles.profileBtn,
              {
                backgroundColor: pressed
                  ? theme.surfaceTinted
                  : theme.surfaceSolid,
                borderColor: theme.border,
              },
            ]}
          >
            <ProfileIcon color={theme.primary} size={19} />
          </Pressable>
        </View>
      </View>

      {/* Step 1: Select Friend */}
      <View style={styles.recipientWrap}>
        <Pressable
          accessibilityRole="button"
          onPress={onOpenRecipients}
          style={({ pressed }) => [
            styles.friendSelector,
            {
              backgroundColor: pressed ? theme.surfaceTinted : theme.surface,
              borderColor:
                selectedFriends.length > 0
                  ? theme.primary
                  : theme.borderStrong,
            },
          ]}
        >
          <View
            style={[
              styles.accentDot,
              {
                backgroundColor:
                  selectedFriends.length > 0 ? theme.primary : theme.accent,
              },
            ]}
          />
          <Text style={[styles.flowLabel, { color: theme.textSecondary }]}>
            To:
          </Text>
          <Text
            style={[styles.friendSelectorText, { color: theme.primary }]}
            numberOfLines={1}
          >
            {recipientSummary}
          </Text>
          <ChevronRightIcon color={theme.primary} size={13} />
        </Pressable>
      </View>

      {/* Step 2: Continuous Wave Rhythm */}
      <View
        style={[
          styles.rhythmSurface,
          {
            backgroundColor: theme.surface,
            borderColor: theme.border,
          },
        ]}
      >
        <OptionChipGroup
          label="Continuous Rhythm"
          options={CONTINUOUS_PATTERNS}
          selectedId={selectedRhythm.id}
          onSelect={handleSelectRhythm}
          theme={theme}
          disabled={isConnecting}
        />
      </View>

      {/* Step 3: Circular IRRITATE Remote Sender Centerpiece */}
      <View style={styles.centerpiece}>
        <TouchInstrument
          theme={theme}
          isActive={isWaveActive}
          disabled={isConnecting}
          rhythmLabel={selectedRhythm.label}
          elapsedText={formatElapsed(elapsedSeconds)}
          pressSignal={pressSignal}
          onPress={handleIrritateOrStop}
        />

        <View
          style={[
            styles.statusPill,
            {
              backgroundColor: errorText ? theme.dangerSoft : theme.surface,
              borderColor: errorText ? theme.danger : theme.border,
            },
          ]}
        >
          <Text
            style={[
              styles.statusText,
              {
                color: errorText ? theme.danger : theme.textPrimary,
              },
            ]}
          >
            {statusText}
          </Text>
        </View>

        {isWaveActive || isConnecting ? (
          <View style={styles.activeSessionBanner}>
            <View
              style={[
                styles.syncPill,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <Text
                style={[styles.sessionSyncNote, { color: theme.primary }]}
              >
                {connectionState.label} • Sender stays silent
              </Text>
            </View>
            {isWaveActive ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => onStopOutgoingSession('sender')}
                style={({ pressed }) => [
                  styles.stopSessionBtn,
                  {
                    backgroundColor: pressed
                      ? theme.dangerSoft
                      : theme.surfaceSolid,
                    borderColor: theme.danger,
                  },
                ]}
              >
                <Text style={[styles.stopSessionText, { color: theme.danger }]}>
                  STOP SESSION
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Session & Incoming View Shortcut */}
      <Pressable
        accessibilityRole="button"
        onPress={() =>
          onOpenSendTouch({
            rhythmId: selectedRhythm.id,
          })
        }
        style={({ pressed }) => [
          styles.sessionLink,
          {
            backgroundColor: pressed ? theme.surfaceTinted : theme.surface,
            borderColor: theme.border,
          },
        ]}
      >
        <Text style={[styles.sessionLinkText, { color: theme.primary }]}>
          Session controls, identity & incoming view
        </Text>
        <ChevronRightIcon color={theme.primary} size={15} />
      </Pressable>
    </ScrollView>
  );

  if (!backgroundSource) {
    return (
      <View style={[styles.background, { backgroundColor: theme.bgBase }]}>
        {content}
      </View>
    );
  }

  return (
    <ImageBackground
      source={backgroundSource}
      resizeMode="cover"
      style={[styles.background, { backgroundColor: theme.bgBase }]}
    >
      <View
        pointerEvents="none"
        style={[styles.scrim, { backgroundColor: theme.homeOverlay }]}
      />
      {content}
    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  background: {
    flex: 1,
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
  },
  scrollContent: {
    paddingBottom: 28,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 18,
    borderWidth: 1,
  },
  brandBlock: {
    flex: 1,
  },
  brandWordmark: {
    ...TYPOGRAPHY.brand,
  },
  tagline: {
    fontSize: 13,
    marginTop: 2,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  profileBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recipientWrap: {
    marginTop: SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
  },
  accentDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  flowLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  friendSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 15,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: '100%',
  },
  friendSelectorText: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  rhythmSurface: {
    marginTop: SPACING.md,
    paddingHorizontal: 14,
    paddingBottom: 14,
    paddingTop: 2,
    borderRadius: 18,
    borderWidth: 1,
  },
  centerpiece: {
    marginTop: SPACING.md,
    alignItems: 'center',
  },
  statusPill: {
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusText: {
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  activeSessionBanner: {
    marginTop: SPACING.sm,
    alignItems: 'center',
    gap: 10,
    width: '100%',
  },
  syncPill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  sessionSyncNote: {
    fontSize: 11,
    fontWeight: '700',
  },
  stopSessionBtn: {
    minHeight: 46,
    paddingHorizontal: 28,
    borderRadius: 999,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopSessionText: {
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1.4,
  },
  sessionLink: {
    marginTop: SPACING.lg,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 46,
  },
  sessionLinkText: {
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
});
