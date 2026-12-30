import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import {
  getAndroidNotificationSettings,
  getOverlayCapability,
  openAndroidNotificationSettings,
  openOverlayPermissionSettings,
  setFloatingOverlayEnabled,
} from '../services/deviceRegistrationService';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  CHANGE_WINDOW_DAYS,
  formatAvailableDate,
  getJoDeIdChangeLimitStatus,
  MAX_CHANGES_PER_WINDOW,
} from '../utils/joDeIdRules';
import { normalizeAndroidNotificationState } from '../utils/notificationChannelRules';
import {
  FLOATING_OVERLAY_COPY,
  normalizeOverlayCapabilityState,
  OVERLAY_PERMISSION_STATES,
  resolveOverlayActionBehavior,
} from '../utils/overlayRules';
import {
  BellIcon,
  ChevronRightIcon,
  PaletteIcon,
  ProfileIcon,
  ShieldIcon,
  SlidersIcon,
} from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { JoDeSymbol } from '../components/JoDeWordmark';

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
  onRequestPermission,
  onSignOut,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const [channelStatus, setChannelStatus] = useState(() =>
    normalizeAndroidNotificationState(null, {
      platformOs: Platform.OS,
      nativeModuleAvailable: Platform.OS === 'android',
    })
  );
  const [overlayStatus, setOverlayStatus] = useState(() =>
    normalizeOverlayCapabilityState(null, {
      platformOs: Platform.OS,
      nativeModuleAvailable: Platform.OS === 'android',
    })
  );
  const [refreshingChannels, setRefreshingChannels] = useState(false);

  const loadChannelStatus = useCallback(async () => {
    setRefreshingChannels(true);
    try {
      const [next, nextOverlay] = await Promise.all([
        getAndroidNotificationSettings(),
        getOverlayCapability(),
      ]);
      setChannelStatus(next);
      setOverlayStatus(nextOverlay);
    } finally {
      setRefreshingChannels(false);
    }
  }, []);

  useEffect(() => {
    loadChannelStatus();
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        loadChannelStatus();
      }
    });
    return () => sub.remove();
  }, [loadChannelStatus]);

  const handleRequestPermission = async () => {
    triggerSelectionTick();
    if (typeof onRequestPermission === 'function') {
      await onRequestPermission();
    }
    await loadChannelStatus();
  };

  const handleOpenChannelSettings = async (channelId = '') => {
    triggerSelectionTick();
    await openAndroidNotificationSettings(channelId);
  };

  const handleOverlayAction = async () => {
    triggerSelectionTick();
    const plan = resolveOverlayActionBehavior(overlayStatus);
    if (plan.action === 'disable_in_app') {
      await setFloatingOverlayEnabled(false);
      await loadChannelStatus();
      return;
    }
    if (plan.action === 'enable_in_app') {
      await setFloatingOverlayEnabled(true);
      await loadChannelStatus();
      return;
    }
    if (plan.action === 'explain_then_open_settings') {
      Alert.alert(
        FLOATING_OVERLAY_COPY.permissionTitle,
        FLOATING_OVERLAY_COPY.permissionBody,
        [
          { text: 'Not Now', style: 'cancel' },
          {
            text: 'Open Settings',
            onPress: () => {
              openOverlayPermissionSettings();
            },
          },
        ]
      );
    }
  };

  const handleOpenOverlayAndroidSettings = async () => {
    triggerSelectionTick();
    await openOverlayPermissionSettings();
  };

  const visibleCategories = channelStatus.categories.filter(
    (c) => c.id === 'incoming_touches' || c.id === 'friend_requests'
  );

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
      title: 'Message Customization',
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
        <View style={styles.headerTitleRow}>
          <JoDeSymbol size={22} />
          <Text style={[styles.screenTitle, { color: theme.textPrimary }]}>
            Profile
          </Text>
        </View>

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

        {/* OPTIONAL FLOATING OVERLAY PERMISSION (SEPARATE FROM NOTIFICATIONS) */}
        <View style={styles.notificationSettingsSection}>
          <View style={styles.channelSectionHeader}>
            <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
              {FLOATING_OVERLAY_COPY.title}
            </Text>
            <View
              style={[
                styles.badge,
                {
                  backgroundColor:
                    overlayStatus.state === OVERLAY_PERMISSION_STATES.ENABLED
                      ? theme.primarySoft
                      : theme.surfaceMuted,
                },
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  {
                    color:
                      overlayStatus.state === OVERLAY_PERMISSION_STATES.ENABLED
                        ? theme.primary
                        : theme.textSecondary,
                  },
                ]}
              >
                {overlayStatus.stateLabel}
              </Text>
            </View>
          </View>

          <View
            style={[
              styles.statusCard,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <Text style={[styles.channelDesc, { color: theme.textPrimary }]}>
              {FLOATING_OVERLAY_COPY.description}
            </Text>
            <Text style={[styles.osNote, { color: theme.textSecondary }]}>
              {overlayStatus.detailText}
            </Text>

            {overlayStatus.state !== OVERLAY_PERMISSION_STATES.UNAVAILABLE ? (
              <View style={styles.statusActions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={handleOverlayAction}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      backgroundColor:
                        overlayStatus.state === OVERLAY_PERMISSION_STATES.ENABLED
                          ? pressed
                            ? theme.surfaceTinted
                            : theme.surfaceMuted
                          : pressed
                            ? theme.primaryPressed
                            : theme.primary,
                      borderWidth:
                        overlayStatus.state === OVERLAY_PERMISSION_STATES.ENABLED
                          ? 1
                          : 0,
                      borderColor: theme.borderStrong,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.actionBtnText,
                      {
                        color:
                          overlayStatus.state === OVERLAY_PERMISSION_STATES.ENABLED
                            ? theme.textPrimary
                            : theme.textOnPrimary,
                      },
                    ]}
                  >
                    {overlayStatus.state === OVERLAY_PERMISSION_STATES.ENABLED
                      ? 'Disable'
                      : 'Enable'}
                  </Text>
                </Pressable>

                {overlayStatus.canOpenSettings && overlayStatus.canDrawOverlays ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={handleOpenOverlayAndroidSettings}
                    style={({ pressed }) => [
                      styles.channelSettingsBtn,
                      {
                        borderColor: theme.borderStrong,
                        backgroundColor: pressed
                          ? theme.primarySoft
                          : 'transparent',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.channelSettingsBtnText,
                        { color: theme.primary },
                      ]}
                    >
                      Open Android Overlay Settings
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>

        {/* NOTIFICATION SETTINGS: ANDROID NOTIFICATION CHANNELS */}
        <View style={styles.notificationSettingsSection}>
          <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
            Notification Settings
          </Text>

          <View style={styles.channelSectionHeader}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              ANDROID NOTIFICATION CHANNELS
            </Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => {
                triggerSelectionTick();
                loadChannelStatus();
              }}
            >
              <Text style={[styles.refreshLink, { color: theme.primary }]}>
                {refreshingChannels ? 'Checking...' : 'Refresh'}
              </Text>
            </Pressable>
          </View>

          <View
            style={[
              styles.statusCard,
              {
                backgroundColor: theme.surface,
                borderColor: channelStatus.notificationsEnabled
                  ? theme.border
                  : theme.danger,
              },
            ]}
          >
            <View style={styles.statusRow}>
              <Text style={[styles.statusLabel, { color: theme.textSecondary }]}>
                Notification Permission
              </Text>
              <Text
                style={[
                  styles.statusValue,
                  {
                    color:
                      channelStatus.permissionStatus === 'denied'
                        ? theme.danger
                        : theme.primary,
                  },
                ]}
              >
                {channelStatus.permissionStatus === 'granted'
                  ? 'Granted'
                  : channelStatus.permissionStatus === 'denied'
                    ? 'Denied'
                    : 'Unavailable in Expo Go / Web'}
              </Text>
            </View>

            <View style={styles.statusRow}>
              <Text style={[styles.statusLabel, { color: theme.textSecondary }]}>
                App Notifications
              </Text>
              <Text
                style={[
                  styles.statusValue,
                  {
                    color: channelStatus.notificationsEnabled
                      ? theme.primary
                      : theme.danger,
                  },
                ]}
              >
                {channelStatus.notificationsEnabled ? 'Allowed' : 'Blocked'}
              </Text>
            </View>

            <Text style={[styles.osNote, { color: theme.textMuted }]}>
              Android controls channel sound, alert vibration, importance, and
              lock-screen detail. Status updates automatically on return.
            </Text>

            <View
              style={[
                styles.samsungNoteBox,
                {
                  backgroundColor: channelStatus.isSamsungDevice
                    ? theme.primarySoft
                    : theme.surfaceTinted,
                  borderColor: channelStatus.isSamsungDevice
                    ? theme.primary
                    : theme.border,
                },
              ]}
            >
              <Text
                style={[styles.samsungNoteTitle, { color: theme.textPrimary }]}
              >
                {channelStatus.isSamsungDevice
                  ? 'Samsung tip: Categories hidden?'
                  : 'Samsung devices: Categories hidden?'}
              </Text>
              <Text
                style={[styles.samsungNoteBody, { color: theme.textSecondary }]}
              >
                Enable &quot;Manage notification categories for each app&quot;
                under Settings → Notifications → Advanced settings.
              </Text>
            </View>

            <View style={styles.statusActions}>
              {channelStatus.permissionStatus === 'denied' &&
              typeof onRequestPermission === 'function' ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={handleRequestPermission}
                  style={[styles.actionBtn, { backgroundColor: theme.danger }]}
                >
                  <Text
                    style={[
                      styles.actionBtnText,
                      { color: theme.textOnPrimary },
                    ]}
                  >
                    Allow Permission
                  </Text>
                </Pressable>
              ) : null}

              <Pressable
                accessibilityRole="button"
                onPress={() => handleOpenChannelSettings('')}
                style={({ pressed }) => [
                  styles.actionBtn,
                  {
                    backgroundColor: pressed
                      ? theme.primaryPressed
                      : theme.primary,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.actionBtnText,
                    { color: theme.textOnPrimary },
                  ]}
                >
                  Open All JoDe Notification Settings
                </Text>
              </Pressable>
            </View>
          </View>

          {visibleCategories.map((cat) => (
            <View
              key={cat.id}
              style={[
                styles.channelCard,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={styles.channelTopRow}>
                <View style={styles.channelTitleWrap}>
                  <Text
                    style={[styles.channelTitle, { color: theme.textPrimary }]}
                  >
                    {cat.name}
                  </Text>
                  <Text
                    style={[styles.channelDesc, { color: theme.textSecondary }]}
                  >
                    {cat.description}
                  </Text>
                </View>

                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: cat.enabled
                        ? theme.primarySoft
                        : theme.dangerSoft,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.badgeText,
                      { color: cat.enabled ? theme.primary : theme.danger },
                    ]}
                  >
                    {cat.enabled ? 'Enabled' : 'Disabled'}
                  </Text>
                </View>
              </View>

              <View style={[styles.metaGrid, { borderTopColor: theme.border }]}>
                <Text style={[styles.metaItem, { color: theme.textSecondary }]}>
                  Importance:{' '}
                  <Text style={styles.metaStrong}>{cat.importanceLabel}</Text>
                  {'  •  '}
                  Lock screen:{' '}
                  <Text style={styles.metaStrong}>
                    {cat.lockscreenVisibilityLabel}
                  </Text>
                </Text>
                <Text style={[styles.metaItem, { color: theme.textSecondary }]}>
                  Sound:{' '}
                  <Text style={styles.metaStrong}>
                    {cat.soundEnabled ? 'On' : 'Off'}
                  </Text>
                  {'  •  '}
                  Notification Vibration:{' '}
                  <Text style={styles.metaStrong}>
                    {cat.vibrationEnabled ? 'On' : 'Off'}
                  </Text>
                </Text>
              </View>

              <Pressable
                accessibilityRole="button"
                onPress={() => handleOpenChannelSettings(cat.id)}
                style={({ pressed }) => [
                  styles.channelSettingsBtn,
                  {
                    borderColor: theme.borderStrong,
                    backgroundColor: pressed
                      ? theme.primarySoft
                      : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.channelSettingsBtnText,
                    { color: theme.primary },
                  ]}
                >
                  Open Android Settings
                </Text>
              </Pressable>
            </View>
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
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
  notificationSettingsSection: {
    marginTop: SPACING.xl,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.2,
    marginBottom: 8,
  },
  channelSectionHeader: {
    marginBottom: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  refreshLink: {
    fontSize: 12,
    fontWeight: '700',
  },
  statusCard: {
    padding: 14,
    borderRadius: RADII.md,
    borderWidth: 1,
    marginBottom: 12,
    gap: 6,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  statusLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  statusValue: {
    fontSize: 13,
    fontWeight: '700',
  },
  osNote: {
    marginTop: 4,
    fontSize: 12,
    lineHeight: 17,
  },
  samsungNoteBox: {
    marginTop: 6,
    padding: 11,
    borderRadius: RADII.sm,
    borderWidth: 1,
    gap: 3,
  },
  samsungNoteTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  samsungNoteBody: {
    fontSize: 12,
    lineHeight: 17,
  },
  statusActions: {
    marginTop: 8,
    gap: 8,
  },
  actionBtn: {
    minHeight: 44,
    borderRadius: 999,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  channelCard: {
    padding: 14,
    borderRadius: RADII.md,
    borderWidth: 1,
    marginBottom: 12,
  },
  channelTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  channelTitleWrap: {
    flex: 1,
  },
  channelTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  channelDesc: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 17,
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  metaGrid: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 4,
  },
  metaItem: {
    fontSize: 12,
    lineHeight: 17,
  },
  metaStrong: {
    fontWeight: '600',
  },
  channelSettingsBtn: {
    marginTop: 10,
    minHeight: 40,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  channelSettingsBtnText: {
    fontSize: 13,
    fontWeight: '600',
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
