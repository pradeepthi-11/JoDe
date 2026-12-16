import {
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  CHANGE_WINDOW_DAYS,
  formatAvailableDate,
  getJoDeIdChangeLimitStatus,
  MAX_CHANGES_PER_WINDOW,
} from '../utils/joDeIdRules';
import {
  BellIcon,
  ChevronRightIcon,
  PaletteIcon,
  ProfileIcon,
  ShieldIcon,
  SlidersIcon,
} from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';

const PRIVACY_LABELS = {
  all: 'All Accepted Friends',
  selected: 'Only Selected Friends',
  nobody: 'Nobody',
};

export function ProfileScreen({
  themeId,
  user,
  userProfile,
  privacyMode,
  customMessage,
  onOpenEditJoDeId,
  onOpenThemeSelection,
  onOpenNotifications,
  onOpenPrivacy,
  onOpenSettings,
  onSignOut,
}) {
  const theme = THEMES[themeId] || THEMES.ocean;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const displayName =
    userProfile?.displayName?.trim() ||
    user?.displayName?.trim() ||
    'JoDe Member';
  const email = user?.email || '';
  const joDeId = userProfile?.joDeId || '';
  const limitStatus = getJoDeIdChangeLimitStatus(userProfile);
  const initialLetter = (displayName[0] || email[0] || 'J').toUpperCase();

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 12 : 56;

  const editIdSubtitle = !joDeId
    ? 'Choose your unique JoDe ID'
    : !limitStatus.canChange && limitStatus.nextAvailableAt
      ? `@${joDeId} • 0 of ${MAX_CHANGES_PER_WINDOW} left (${CHANGE_WINDOW_DAYS}d) • Available ${formatAvailableDate(limitStatus.nextAvailableAt)}`
      : `@${joDeId} • ${limitStatus.remainingChanges} of ${MAX_CHANGES_PER_WINDOW} changes left (rolling ${CHANGE_WINDOW_DAYS}d)`;

  const rows = [
    {
      id: 'editJoDeId',
      title: 'Edit JoDe ID',
      value: editIdSubtitle,
      Icon: ProfileIcon,
      onPress: onOpenEditJoDeId,
    },
    {
      id: 'theme',
      title: 'Color Theme',
      value: `${theme.label} — ${theme.subtitle}`,
      Icon: PaletteIcon,
      onPress: onOpenThemeSelection,
    },
    {
      id: 'notifications',
      title: 'Notification Customization',
      value: customMessage?.trim() || 'You received a touch!',
      Icon: BellIcon,
      onPress: onOpenNotifications,
    },
    {
      id: 'privacy',
      title: 'Who can send me touches?',
      value: PRIVACY_LABELS[privacyMode] || 'All Accepted Friends',
      Icon: ShieldIcon,
      onPress: onOpenPrivacy,
    },
    {
      id: 'settings',
      title: 'Settings',
      value: 'Appearance, rhythms, privacy & account',
      Icon: SlidersIcon,
      onPress: onOpenSettings,
    },
  ];

  return (
    <AtmosphericBackground theme={theme}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: topInset, paddingHorizontal: horizontalPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.screenTitle, { color: theme.textPrimary }]}>
          Profile
        </Text>

        <View style={styles.identityBlock}>
          <View
            style={[
              styles.avatarCircle,
              {
                backgroundColor: theme.surfaceSolid,
                borderColor: theme.borderStrong,
              },
            ]}
          >
            <Text style={[styles.avatarLetter, { color: theme.primary }]}>
              {initialLetter}
            </Text>
          </View>

          <Text style={[styles.displayName, { color: theme.textPrimary }]}>
            {displayName}
          </Text>
          {joDeId ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                triggerSelectionTick();
                if (onOpenEditJoDeId) onOpenEditJoDeId();
              }}
              style={[
                styles.joDeIdBadge,
                {
                  backgroundColor: theme.surfaceTinted,
                  borderColor: theme.borderStrong,
                },
              ]}
            >
              <Text style={[styles.joDeIdLabel, { color: theme.textMuted }]}>
                JoDe ID
              </Text>
              <Text style={[styles.joDeIdValue, { color: theme.primary }]}>
                @{joDeId}
              </Text>
            </Pressable>
          ) : null}
          <Text style={[styles.handleText, { color: theme.textSecondary }]}>
            {email}
          </Text>
        </View>

        <View style={[styles.listGroup, { borderTopColor: theme.border }]}>
          {rows.map(({ id, title, value, Icon, onPress }) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              onPress={() => {
                triggerSelectionTick();
                onPress();
              }}
              style={({ pressed }) => [
                styles.listRow,
                {
                  borderBottomColor: theme.border,
                  backgroundColor: pressed ? theme.surfaceTinted : 'transparent',
                },
              ]}
            >
              <View
                style={[styles.iconBox, { backgroundColor: theme.surface }]}
              >
                <Icon color={theme.primary} size={18} />
              </View>
              <View style={styles.rowContent}>
                <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>
                  {title}
                </Text>
                <Text
                  style={[styles.rowValue, { color: theme.textSecondary }]}
                  numberOfLines={2}
                >
                  {value}
                </Text>
              </View>
              <ChevronRightIcon color={theme.textMuted} size={15} />
            </Pressable>
          ))}
        </View>

        {onSignOut ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              triggerSelectionTick();
              onSignOut();
            }}
            style={({ pressed }) => [
              styles.signOutBtn,
              {
                borderColor: theme.danger,
                backgroundColor: pressed ? theme.dangerSoft : 'transparent',
              },
            ]}
          >
            <Text style={[styles.signOutText, { color: theme.danger }]}>
              Sign Out
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: 32,
  },
  screenTitle: {
    ...TYPOGRAPHY.screenTitle,
  },
  identityBlock: {
    marginTop: SPACING.lg,
    alignItems: 'center',
    paddingBottom: SPACING.xl,
  },
  avatarCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: {
    fontSize: 28,
    fontWeight: '700',
  },
  displayName: {
    marginTop: 14,
    fontSize: 19,
    fontWeight: '700',
  },
  joDeIdBadge: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  joDeIdLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  joDeIdValue: {
    fontSize: 15,
    fontWeight: '700',
  },
  handleText: {
    marginTop: 6,
    fontSize: 13,
  },
  listGroup: {
    borderTopWidth: 1,
  },
  listRow: {
    minHeight: 64,
    paddingVertical: 12,
    paddingHorizontal: 4,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowContent: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowValue: {
    marginTop: 2,
    fontSize: 12,
  },
  signOutBtn: {
    marginTop: SPACING.xl,
    minHeight: 48,
    borderRadius: 999,
    borderWidth: 1.2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signOutText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
