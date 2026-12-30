import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  JoDeHorizontalLogo,
  JoDeSymbol,
  JODE_BRAND_CYAN,
} from '../components/JoDeWordmark';
import { ThemeWaveBackdrop } from '../components/ThemeWaveBackdrop';
import { CONTINUOUS_PATTERNS } from '../constants/hapticsConfig';
import { RADII, SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import { buildIncomingTouchViewState } from '../utils/sessionRules';

const MAX_DISPLAY_SECONDS = 120;

export function IncomingTouchScreen({
  themeId,
  session,
  senderUsername = '',
  vibrationEnabled = true,
  clockOffsetMs = 0,
  onStop,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [stopping, setStopping] = useState(false);

  const coreAnim = useRef(new Animated.Value(0)).current;

  // Reset local stopping state cleanly when a new incoming session arrives
  useEffect(() => {
    setStopping(false);
    setNowMs(Date.now());
  }, [session?.id]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setAppActive(next === 'active');
      if (next === 'active') {
        setNowMs(Date.now());
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const intervalId = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(intervalId);
  }, []);

  // Subtle breathing motion while the incoming experience is visible & active
  useEffect(() => {
    if (!appActive) {
      coreAnim.setValue(0);
      return undefined;
    }

    const coreLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(coreAnim, {
          toValue: 1,
          duration: 950,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(coreAnim, {
          toValue: 0,
          duration: 950,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );

    coreLoop.start();
    return () => {
      coreLoop.stop();
    };
  }, [appActive, coreAnim]);

  const {
    rhythmLabel,
    elapsedLabel,
    isPrivateSender,
    senderDisplayName,
    cleanHandle,
    customMessage,
  } = useMemo(
    () =>
      buildIncomingTouchViewState({
        session,
        themeId,
        senderUsername,
        vibrationEnabled,
        clockOffsetMs,
        nowMs,
        rhythmOptions: CONTINUOUS_PATTERNS,
      }),
    [session, themeId, senderUsername, vibrationEnabled, clockOffsetMs, nowMs]
  );

  const coreScale = coreAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.05],
  });

  const handleStopPress = () => {
    if (stopping) return;
    setStopping(true);
    onStop?.();
  };

  return (
    <ThemeWaveBackdrop theme={theme}>
      <View style={styles.safeArea}>
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {/* Official Horizontal JoDe Brand Header */}
          <View style={styles.brandRow}>
            <JoDeHorizontalLogo
              symbolSize={26}
              wordmarkSize={22}
              wordmarkColor={JODE_BRAND_CYAN}
              gap={8}
            />
          </View>

          {/* Top Active Status + Live Elapsed Timer */}
          <View style={styles.topRow}>
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.borderStrong,
                },
              ]}
            >
              <View style={[styles.liveDot, { backgroundColor: theme.primary }]} />
              <Text style={[styles.statusText, { color: theme.textPrimary }]}>
                INCOMING TOUCH ACTIVE
              </Text>
            </View>

            <View
              style={[
                styles.timerBadge,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.borderStrong,
                },
              ]}
            >
              <Text style={[styles.timerText, { color: theme.primary }]}>
                {elapsedLabel}
              </Text>
            </View>
          </View>

          {/* Center Experience: Unadorned Official Symbol, Sender Identity & Message */}
          <View style={styles.centerStage}>
            <View style={styles.stickerStage}>
              <Animated.View
                style={[
                  styles.symbolPulseWrap,
                  { transform: [{ scale: coreScale }] },
                ]}
              >
                <JoDeSymbol
                  size={108}
                  accessible
                  accessibilityLabel="JoDe vibration symbol"
                />
              </Animated.View>
              <View
                style={[
                  styles.stickerRhythmPill,
                  { backgroundColor: theme.primary },
                ]}
              >
                <Text
                  style={[
                    styles.stickerRhythmPillText,
                    { color: theme.textOnPrimary },
                  ]}
                >
                  {rhythmLabel}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.identityCard,
                {
                  backgroundColor: theme.surfaceSolid,
                  borderColor: theme.borderStrong,
                },
              ]}
            >
              <Text style={[styles.senderLabel, { color: theme.textMuted }]}>
                FROM
              </Text>
              <Text style={[styles.senderName, { color: theme.textPrimary }]}>
                {senderDisplayName}
              </Text>
              {cleanHandle ? (
                <Text style={[styles.senderHandle, { color: theme.primary }]}>
                  {cleanHandle}
                </Text>
              ) : isPrivateSender ? (
                <Text style={[styles.senderHandle, { color: theme.textSecondary }]}>
                  Sender identity hidden
                </Text>
              ) : null}

              <View
                style={[
                  styles.messageBox,
                  {
                    backgroundColor: theme.surfaceTinted,
                    borderColor: theme.border,
                  },
                ]}
              >
                <Text style={[styles.messageText, { color: theme.textPrimary }]}>
                  "{customMessage}"
                </Text>
              </View>

              <View style={styles.metaChipsRow}>
                <View
                  style={[
                    styles.metaChip,
                    { backgroundColor: theme.primarySoft },
                  ]}
                >
                  <Text style={[styles.metaChipText, { color: theme.primary }]}>
                    Rhythm: {rhythmLabel}
                  </Text>
                </View>
                <View
                  style={[
                    styles.metaChip,
                    {
                      backgroundColor: vibrationEnabled
                        ? theme.accentSoft
                        : theme.surfaceTinted,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.metaChipText,
                      {
                        color: vibrationEnabled
                          ? theme.textPrimary
                          : theme.textMuted,
                      },
                    ]}
                  >
                    {vibrationEnabled ? 'Vibrating now' : 'Vibration muted'}
                  </Text>
                </View>
              </View>
            </View>
          </View>

          {/* Bottom Immediate STOP Action */}
          <View style={styles.bottomActions}>
            <Pressable
              onPress={handleStopPress}
              disabled={stopping}
              accessibilityRole="button"
              accessibilityLabel="Stop incoming touch"
              style={({ pressed }) => [
                styles.stopButton,
                {
                  backgroundColor: theme.danger,
                  opacity: stopping ? 0.72 : pressed ? 0.9 : 1,
                  transform: [{ scale: pressed ? 0.985 : 1 }],
                },
              ]}
            >
              <Text style={styles.stopButtonLabel}>
                {stopping ? 'STOPPING...' : 'STOP'}
              </Text>
              <Text style={styles.stopButtonSub}>
                End incoming vibration immediately
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </ThemeWaveBackdrop>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingTop:
      (Platform.OS === 'android' ? StatusBar.currentHeight || 28 : 48) +
      SPACING.md,
    paddingBottom: SPACING.xl + SPACING.md,
  },
  brandRow: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.sm,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  liveDot: {
    width: 9,
    height: 9,
    borderRadius: 999,
  },
  statusText: {
    ...TYPOGRAPHY.caption,
    fontSize: 11,
    letterSpacing: 1.1,
    fontWeight: '700',
  },
  timerBadge: {
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  timerText: {
    ...TYPOGRAPHY.label,
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  centerStage: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: SPACING.lg,
    gap: SPACING.lg,
  },
  stickerStage: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  symbolPulseWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  stickerRhythmPill: {
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: RADII.pill,
  },
  stickerRhythmPillText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  identityCard: {
    width: '100%',
    borderRadius: RADII.xl,
    borderWidth: 1,
    paddingVertical: SPACING.lg,
    paddingHorizontal: SPACING.lg,
    alignItems: 'center',
    shadowColor: '#0F2E2B',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.12,
    shadowRadius: 16,
    elevation: 4,
  },
  senderLabel: {
    ...TYPOGRAPHY.caption,
    letterSpacing: 1.4,
    fontWeight: '700',
    marginBottom: 4,
  },
  senderName: {
    ...TYPOGRAPHY.hero,
    fontSize: 28,
    lineHeight: 34,
    textAlign: 'center',
  },
  senderHandle: {
    ...TYPOGRAPHY.bodyStrong,
    marginTop: 4,
    textAlign: 'center',
  },
  messageBox: {
    width: '100%',
    marginTop: SPACING.md,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.md,
    borderRadius: RADII.lg,
    borderWidth: 1,
  },
  messageText: {
    ...TYPOGRAPHY.body,
    fontSize: 16,
    lineHeight: 23,
    textAlign: 'center',
    fontWeight: '500',
  },
  metaChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: SPACING.md,
  },
  metaChip: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: RADII.pill,
  },
  metaChipText: {
    ...TYPOGRAPHY.caption,
    fontSize: 12,
    fontWeight: '600',
  },
  bottomActions: {
    paddingTop: SPACING.sm,
  },
  stopButton: {
    minHeight: 74,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: SPACING.xl,
    shadowColor: '#6E1E1E',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 7,
  },
  stopButtonLabel: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 1.6,
  },
  stopButtonSub: {
    color: 'rgba(255, 255, 255, 0.88)',
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },
});
