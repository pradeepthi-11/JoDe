import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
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
import { SPACING, THEMES } from '../constants/themes';
import { getProfileInitials } from '../utils/homeViewRules';
import { getSenderConnectionState } from '../utils/sessionRules';
import { triggerSelectionTick } from '../services/vibrationService';
import { ChevronRightIcon, RefreshIcon } from '../components/AppIcons';
import { HomeFriendsCard } from '../components/HomeFriendsCard';
import {
  JoDeHorizontalLogo,
  JODE_BRAND_CYAN,
} from '../components/JoDeWordmark';
import { OptionChipGroup } from '../components/OptionChipGroup';
import { ThemeWaveBackdrop } from '../components/ThemeWaveBackdrop';
import { TouchInstrument } from '../components/TouchInstrument';

function formatElapsed(totalSeconds) {
  const mins = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const secs = String(totalSeconds % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export function HomeScreen({
  themeId,
  user = null,
  userProfile = null,
  friends = [],
  friendPresenceMap = {},
  selectedFriends = [],
  outgoingSession = null,
  lastEndedOutgoing = null,
  stopConfirmationNotice = '',
  onDismissStopNotice,
  isConnecting = false,
  refreshing = false,
  isVisible = true,
  onRefresh,
  sessionSyncError = '',
  onToggleFriendSelection,
  onStartRemoteSession,
  onUpdateRemoteRhythm,
  onStopOutgoingSession,
  onOpenProfile,
  onOpenRecipients,
  onOpenSendTouch,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const isNarrow = width < 360;
  const horizontalPad = isNarrow ? SPACING.md : SPACING.lg;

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
  const handleTouchOrStop = async () => {
    if (isConnecting) return;
    setPressSignal((prev) => prev + 1);
    setLocalValidationError('');

    if (isWaveActive) {
      await onStopOutgoingSession('sender');
      return;
    }

    if (selectedFriends.length === 0) {
      setLocalValidationError(
        'Select at least 1 friend before pressing TOUCH.'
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

  const handleToggleFriend = (friendUid) => {
    setLocalValidationError('');
    if (onToggleFriendSelection) {
      onToggleFriendSelection(friendUid);
    }
  };

  const connectionState = getSenderConnectionState(
    outgoingSession || lastEndedOutgoing,
    isConnecting
  );

  const errorText = localValidationError || sessionSyncError;
  const activeFeedback = isConnecting
    ? 'Connecting...'
    : outgoingSession?.status === 'active'
      ? Array.isArray(outgoingSession.activeReceiverUids) &&
        outgoingSession.activeReceiverUids.length > 1
        ? `${outgoingSession.activeReceiverUids.length} recipients vibrating`
        : 'Recipient vibrating'
      : isWaveActive
        ? connectionState.detail
        : '';

  const userInitials = getProfileInitials(
    userProfile?.displayName || user?.displayName,
    userProfile?.joDeId || user?.email
  );
  const profileAvatarUri =
    typeof userProfile?.photoURL === 'string' && userProfile.photoURL.trim()
      ? userProfile.photoURL.trim()
      : typeof user?.photoURL === 'string' && user.photoURL.trim()
        ? user.photoURL.trim()
        : '';

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 10 : 52;

  const handleManualRefresh = async () => {
    if (refreshing || !onRefresh) return;
    triggerSelectionTick();
    setLocalValidationError('');
    const res = await onRefresh();
    if (res && !res.ok && !res.skipped && res.message) {
      setLocalValidationError(res.message);
    }
  };

  return (
    <ThemeWaveBackdrop theme={theme} animate isVisible={isVisible}>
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
        {/* Top Section: JoDe Logo, Refresh, Profile Avatar & Friendly Greeting */}
        <View style={styles.topSection}>
          <View style={styles.headerRow}>
            <View style={styles.brandMarkWrap}>
              <JoDeHorizontalLogo
                symbolSize={26}
                wordmarkSize={25}
                wordmarkColor={JODE_BRAND_CYAN}
                gap={7}
              />
            </View>

            <View style={styles.headerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Refresh friends and sessions"
                disabled={refreshing}
                onPress={handleManualRefresh}
                style={({ pressed }) => [
                  styles.refreshBtn,
                  {
                    backgroundColor: pressed
                      ? theme.surfaceTinted
                      : theme.surface,
                    borderColor: theme.border,
                    opacity: refreshing ? 0.65 : 1,
                  },
                ]}
              >
                {refreshing ? (
                  <ActivityIndicator size="small" color={theme.primary} />
                ) : (
                  <RefreshIcon color={theme.primary} size={16} />
                )}
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open profile"
                onPress={() => {
                  triggerSelectionTick();
                  if (onOpenProfile) onOpenProfile();
                }}
                style={({ pressed }) => [
                  styles.avatarBtn,
                  {
                    backgroundColor: pressed
                      ? theme.surfaceTinted
                      : theme.surfaceSolid,
                    borderColor: theme.borderStrong,
                  },
                ]}
              >
                {profileAvatarUri ? (
                  <Image
                    source={{ uri: profileAvatarUri }}
                    style={styles.avatarImage}
                  />
                ) : (
                  <Text style={[styles.avatarInitials, { color: theme.primary }]}>
                    {userInitials}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>

          <View style={styles.greetingBlock}>
            <Text
              style={[
                styles.greetingTitle,
                { color: theme.textPrimary },
              ]}
            >
              Hi there,
            </Text>
            <Text
              style={[
                styles.greetingSubtitle,
                { color: theme.textSecondary },
              ]}
            >
              Send a touch to stay closer
            </Text>
          </View>
        </View>

        {/* Central Focal Point: Circular TOUCH Button & Live Session Status */}
        <View style={styles.centerpiece}>
          <TouchInstrument
            theme={theme}
            isActive={isWaveActive}
            disabled={isConnecting}
            rhythmLabel={selectedRhythm.label}
            elapsedText={formatElapsed(elapsedSeconds)}
            pressSignal={pressSignal}
            onPress={handleTouchOrStop}
          />

          {errorText || activeFeedback ? (
            <View
              style={[
                styles.statusPill,
                {
                  backgroundColor: errorText
                    ? theme.dangerSoft
                    : theme.surfaceSolid,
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
                {errorText || activeFeedback}
              </Text>
            </View>
          ) : stopConfirmationNotice ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (onDismissStopNotice) onDismissStopNotice();
              }}
              style={[
                styles.statusPill,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.border,
                },
              ]}
            >
              <Text style={[styles.statusText, { color: theme.textSecondary }]}>
                {stopConfirmationNotice}
              </Text>
            </Pressable>
          ) : null}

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

        {/* Lower Section: Friends Card + Streamlined Rhythm & Session Controls */}
        <View style={styles.lowerSection}>
          <HomeFriendsCard
            theme={theme}
            friends={friends}
            friendPresenceMap={friendPresenceMap}
            selectedFriends={selectedFriends}
            activeReceiverUids={outgoingSession?.activeReceiverUids}
            onToggleFriend={handleToggleFriend}
            onOpenAllFriends={onOpenRecipients}
          />

          <View style={styles.rhythmWrap}>
            <OptionChipGroup
              options={CONTINUOUS_PATTERNS}
              selectedId={selectedRhythm.id}
              onSelect={handleSelectRhythm}
              theme={theme}
              disabled={isConnecting}
            />
          </View>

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
                backgroundColor: pressed
                  ? theme.surfaceTinted
                  : theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <Text style={[styles.sessionLinkText, { color: theme.primary }]}>
              Session options, strength &amp; identity
            </Text>
            <ChevronRightIcon color={theme.primary} size={14} />
          </Pressable>
        </View>
      </ScrollView>
    </ThemeWaveBackdrop>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
    paddingBottom: 22,
    gap: 12,
  },
  topSection: {
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandMarkWrap: {
    alignItems: 'flex-start',
  },
  brandWordmark: {
    fontSize: 27,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  brandWaveAccent: {
    marginTop: 1,
    width: 34,
    height: 3,
    borderRadius: 2,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  refreshBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImage: {
    width: 39,
    height: 39,
    borderRadius: 19.5,
  },
  avatarInitials: {
    fontSize: 15,
    fontWeight: '700',
  },
  greetingBlock: {
    marginTop: 2,
  },
  greetingTitle: {
    fontSize: 25,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  greetingSubtitle: {
    marginTop: 2,
    fontSize: 14,
    fontWeight: '500',
  },
  photoTextHalo: {
    textShadowColor: 'rgba(255, 255, 255, 0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
  },
  centerpiece: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  statusPill: {
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusText: {
    fontSize: 12.5,
    fontWeight: '600',
    textAlign: 'center',
  },
  stopSessionBtn: {
    marginTop: 10,
    minHeight: 42,
    paddingHorizontal: 24,
    borderRadius: 999,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopSessionText: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  lowerSection: {
    gap: 10,
  },
  rhythmWrap: {
    marginTop: -6,
  },
  sessionLink: {
    paddingHorizontal: 15,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 44,
  },
  sessionLinkText: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
});
