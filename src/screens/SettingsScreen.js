import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SPACING, THEMES } from '../constants/themes';
import { triggerSelectionTick } from '../services/vibrationService';
import { ChevronRightIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { ScreenHeader } from '../components/ScreenHeader';

const PRIVACY_LABELS = {
  all: 'All Accepted Friends',
  selected: 'Only Selected Friends',
  nobody: 'Nobody',
};

export function SettingsScreen({
  themeId,
  user,
  privacyMode,
  notificationPrefs,
  onBack,
  onOpenThemeSelection,
  onOpenTouchStudio,
  onOpenPrivacy,
  onOpenNotifications,
  onSignOut,
}) {
  const theme = THEMES[themeId] || THEMES.ocean;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  return (
    <AtmosphericBackground theme={theme}>
      <ScreenHeader
        title="Settings"
        onBack={onBack}
        theme={theme}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: horizontalPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>
          APPEARANCE
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            triggerSelectionTick();
            onOpenThemeSelection();
          }}
          style={({ pressed }) => [
            styles.row,
            {
              borderTopColor: theme.border,
              borderBottomColor: theme.border,
              backgroundColor: pressed ? theme.surfaceTinted : 'transparent',
            },
          ]}
        >
          <View style={styles.rowText}>
            <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
              Color Theme
            </Text>
            <Text style={[styles.rowSub, { color: theme.textSecondary }]}>
              {theme.label} — {theme.subtitle}
            </Text>
          </View>
          <ChevronRightIcon color={theme.textMuted} size={15} />
        </Pressable>

        <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>
          CONTINUOUS WAVE
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            triggerSelectionTick();
            onOpenTouchStudio();
          }}
          style={({ pressed }) => [
            styles.row,
            {
              borderTopColor: theme.border,
              borderBottomColor: theme.border,
              backgroundColor: pressed ? theme.surfaceTinted : 'transparent',
            },
          ]}
        >
          <View style={styles.rowText}>
            <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
              Rhythm Preferences
            </Text>
            <Text style={[styles.rowSub, { color: theme.textSecondary }]}>
              Steady, Pulse, Double Beat & Rapid rhythms
            </Text>
          </View>
          <ChevronRightIcon color={theme.textMuted} size={15} />
        </Pressable>

        <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>
          PRIVACY
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            triggerSelectionTick();
            onOpenPrivacy();
          }}
          style={({ pressed }) => [
            styles.row,
            {
              borderTopColor: theme.border,
              borderBottomColor: theme.border,
              backgroundColor: pressed ? theme.surfaceTinted : 'transparent',
            },
          ]}
        >
          <View style={styles.rowText}>
            <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
              Who can send me touches?
            </Text>
            <Text style={[styles.rowSub, { color: theme.textSecondary }]}>
              {PRIVACY_LABELS[privacyMode] || 'All Accepted Friends'}
            </Text>
          </View>
          <ChevronRightIcon color={theme.textMuted} size={15} />
        </Pressable>

        <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>
          NOTIFICATIONS
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            triggerSelectionTick();
            onOpenNotifications();
          }}
          style={({ pressed }) => [
            styles.row,
            {
              borderTopColor: theme.border,
              borderBottomColor: theme.border,
              backgroundColor: pressed ? theme.surfaceTinted : 'transparent',
            },
          ]}
        >
          <View style={styles.rowText}>
            <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
              Notification Customization
            </Text>
            <Text
              style={[styles.rowSub, { color: theme.textSecondary }]}
              numberOfLines={1}
            >
              {notificationPrefs.soundEnabled ? 'Sound on' : 'Silent'} •{' '}
              {notificationPrefs.previewEnabled
                ? 'Preview visible'
                : 'Preview hidden'}
            </Text>
          </View>
          <ChevronRightIcon color={theme.textMuted} size={15} />
        </Pressable>

        <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>
          ACCOUNT
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={!onSignOut}
          onPress={() => {
            triggerSelectionTick();
            if (onSignOut) onSignOut();
          }}
          style={({ pressed }) => [
            styles.row,
            {
              borderTopColor: theme.border,
              borderBottomColor: theme.border,
              backgroundColor: pressed ? theme.dangerSoft : 'transparent',
            },
          ]}
        >
          <View style={styles.rowText}>
            <Text style={[styles.rowTitle, { color: theme.danger }]}>
              Sign Out
            </Text>
            <Text style={[styles.rowSub, { color: theme.textSecondary }]}>
              {user?.email || 'Signed in'}
            </Text>
          </View>
          <ChevronRightIcon color={theme.danger} size={15} />
        </Pressable>
      </ScrollView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: SPACING.sm,
    paddingBottom: 36,
  },
  sectionHeader: {
    marginTop: SPACING.lg,
    marginBottom: 8,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  row: {
    minHeight: 62,
    paddingVertical: 12,
    paddingHorizontal: 4,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  rowText: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowSub: {
    marginTop: 3,
    fontSize: 12,
  },
});
