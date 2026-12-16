import {
  ActivityIndicator,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SPACING } from '../constants/themes';
import { BackChevronIcon, RefreshIcon } from './AppIcons';

export function ScreenHeader({
  title,
  subtitle,
  onBack,
  rightText,
  onRefresh,
  refreshing = false,
  theme,
}) {
  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 10 : 52;

  return (
    <View
      style={[
        styles.wrapper,
        {
          paddingTop: topInset,
          borderBottomColor: theme.border,
        },
      ]}
    >
      <View style={styles.row}>
        {onBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={onBack}
            style={({ pressed }) => [
              styles.backBtn,
              {
                backgroundColor: pressed ? theme.accentSoft : theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <BackChevronIcon color={theme.textPrimary} size={18} />
          </Pressable>
        ) : null}

        <View style={styles.titleBlock}>
          <Text
            style={[styles.title, { color: theme.textPrimary }]}
            numberOfLines={1}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text
              style={[styles.subtitle, { color: theme.textSecondary }]}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>

        {rightText ? (
          <Text style={[styles.rightText, { color: theme.textMuted }]}>
            {rightText}
          </Text>
        ) : null}

        {onRefresh ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Refresh ${title}`}
            disabled={refreshing}
            onPress={onRefresh}
            style={({ pressed }) => [
              styles.backBtn,
              {
                backgroundColor: pressed ? theme.surfaceTinted : theme.surface,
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
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.sm,
    borderBottomWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 46,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: {
    flex: 1,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 12,
    marginTop: 1,
  },
  rightText: {
    fontSize: 11,
    fontWeight: '600',
  },
});
