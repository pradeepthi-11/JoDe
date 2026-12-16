import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import { IrritateWaveIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';

export function AuthLoadingScreen({
  themeId,
  errorMessage,
  onRetry,
  onSignOut,
}) {
  const theme = THEMES[themeId] || THEMES.ocean;

  return (
    <AtmosphericBackground theme={theme}>
      <View style={styles.center}>
        <View style={[styles.logoCircle, { backgroundColor: theme.primary }]}>
          <IrritateWaveIcon
            color={theme.textOnPrimary}
            accentColor={theme.textOnPrimary}
            size={28}
          />
        </View>
        <Text style={[styles.brand, { color: theme.textPrimary }]}>JoDe</Text>

        {errorMessage ? (
          <View style={styles.errorBlock}>
            <Text style={[styles.errorText, { color: theme.danger }]}>
              {errorMessage}
            </Text>
            {onRetry ? (
              <Pressable
                accessibilityRole="button"
                onPress={onRetry}
                style={({ pressed }) => [
                  styles.retryBtn,
                  {
                    backgroundColor: pressed
                      ? theme.primaryPressed
                      : theme.primary,
                  },
                ]}
              >
                <Text
                  style={[styles.retryText, { color: theme.textOnPrimary }]}
                >
                  Retry
                </Text>
              </Pressable>
            ) : null}
            {onSignOut ? (
              <Pressable
                accessibilityRole="button"
                onPress={onSignOut}
                style={styles.signOutBtn}
              >
                <Text style={[styles.signOutText, { color: theme.danger }]}>
                  Sign Out
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <ActivityIndicator
            size="small"
            color={theme.primary}
            style={styles.spinner}
          />
        )}
      </View>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.lg,
  },
  logoCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brand: {
    ...TYPOGRAPHY.brand,
    marginTop: 14,
  },
  spinner: {
    marginTop: 18,
  },
  errorBlock: {
    marginTop: 18,
    alignItems: 'center',
    width: '100%',
    gap: 12,
  },
  errorText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    fontWeight: '600',
  },
  retryBtn: {
    minHeight: 44,
    paddingHorizontal: 28,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    fontSize: 14,
    fontWeight: '700',
  },
  signOutBtn: {
    minHeight: 38,
    justifyContent: 'center',
  },
  signOutText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
