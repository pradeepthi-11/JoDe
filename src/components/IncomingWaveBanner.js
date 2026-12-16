import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CONTINUOUS_PATTERNS } from '../constants/hapticsConfig';
import { RADII, SPACING } from '../constants/themes';
import { IrritateWaveIcon } from './AppIcons';

function formatElapsed(seconds) {
  const mins = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secs = String(seconds % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export function IncomingWaveBanner({
  theme,
  session,
  vibrationPausedReason = '',
  onStop,
}) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (!session?.sessionId) {
      setElapsedSeconds(0);
      return undefined;
    }

    setElapsedSeconds(0);
    const interval = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [session?.sessionId]);

  if (!session) return null;

  const rhythmLabel =
    CONTINUOUS_PATTERNS.find((p) => p.id === session.rhythmId)?.label ||
    'Steady';
  const senderLabel = session.senderIdentityVisible
    ? session.senderDisplayName || 'Friend'
    : 'Private Touch';

  return (
    <View
      style={[
        styles.banner,
        {
          backgroundColor: theme.surfaceSolid,
          borderColor: theme.primary,
        },
      ]}
    >
      <View style={styles.leftRow}>
        <View style={[styles.iconBadge, { backgroundColor: theme.primarySoft }]}>
          <IrritateWaveIcon
            color={theme.primary}
            accentColor={theme.secondary}
            size={20}
          />
        </View>
        <View style={styles.textCol}>
          <Text
            style={[styles.title, { color: theme.textPrimary }]}
            numberOfLines={1}
          >
            {senderLabel} • {rhythmLabel} ({formatElapsed(elapsedSeconds)})
          </Text>
          <Text
            style={[styles.subtitle, { color: theme.textSecondary }]}
            numberOfLines={1}
          >
            {vibrationPausedReason || session.customMessage || 'Incoming wave'}
          </Text>
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Stop incoming vibration"
        onPress={onStop}
        style={({ pressed }) => [
          styles.stopBtn,
          {
            backgroundColor: pressed ? theme.dangerSoft : theme.danger,
          },
        ]}
      >
        <Text style={[styles.stopText, { color: theme.textOnPrimary }]}>
          STOP
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    marginHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: RADII.md,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    elevation: 4,
    shadowColor: '#112222',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
  },
  leftRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: {
    flex: 1,
  },
  title: {
    fontSize: 13,
    fontWeight: '700',
  },
  subtitle: {
    marginTop: 2,
    fontSize: 12,
  },
  stopBtn: {
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
});
