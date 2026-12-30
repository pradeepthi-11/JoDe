import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import { mapFriendError, removeFriendship } from '../services/friendService';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  formatSyncTimestamp,
  resolveFriendDisplayName,
} from '../utils/friendRules';
import { getProfileInitials } from '../utils/homeViewRules';
import { formatFriendPresenceDisplay } from '../utils/presenceRules';
import {
  CheckIcon,
  FriendsIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
} from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { JoDeSymbol } from '../components/JoDeWordmark';

export function FriendsScreen({
  themeId,
  friends = [],
  friendPresenceMap = {},
  loading = false,
  refreshing = false,
  lastUpdatedAt = 0,
  onRefresh,
  syncError = '',
  selectedFriendUids = [],
  onToggleFriendSelection,
  onOpenAddFriends,
  onOpenRecipientSelection,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;
  const [query, setQuery] = useState('');
  const [selectionMode, setSelectionMode] = useState('single');
  const [removingId, setRemovingId] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 12 : 56;

  const filteredFriends = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, '');
    if (!q) return friends;
    return friends.filter(
      (f) =>
        f.displayName.toLowerCase().includes(q) ||
        f.joDeId.toLowerCase().includes(q)
    );
  }, [friends, query]);

  const handleManualRefresh = async () => {
    if (refreshing || !onRefresh) return;
    triggerSelectionTick();
    setFeedback(null);
    const res = await onRefresh();
    if (res && !res.ok && !res.skipped && res.message) {
      setFeedback({ ok: false, text: res.message });
    }
  };

  const performRemoveFriend = async (friend) => {
    if (removingId) return;
    setFeedback(null);
    setRemovingId(friend.friendshipId);
    try {
      await removeFriendship({ friendshipId: friend.friendshipId });
      setFeedback({
        ok: true,
        text: `Removed @${friend.joDeId} from your friends.`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: mapFriendError(error),
      });
    } finally {
      setRemovingId('');
    }
  };

  const handleRequestRemove = (friend) => {
    triggerSelectionTick();
    if (Platform.OS === 'web') {
      performRemoveFriend(friend);
      return;
    }

    Alert.alert(
      'Remove Friend',
      `Disconnect from ${friend.displayName} (@${friend.joDeId})?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => performRemoveFriend(friend),
        },
      ]
    );
  };

  const lastUpdatedLabel = formatSyncTimestamp(lastUpdatedAt);

  return (
    <AtmosphericBackground theme={theme}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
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
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View style={styles.titleBlock}>
            <View style={styles.headerTitleRow}>
              <JoDeSymbol size={22} />
              <Text style={[styles.title, { color: theme.textPrimary }]}>
                Friends
              </Text>
            </View>
            {lastUpdatedLabel ? (
              <Text style={[styles.updatedHint, { color: theme.textMuted }]}>
                {lastUpdatedLabel}
              </Text>
            ) : null}
          </View>

          <View style={styles.headerActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh friends"
              disabled={refreshing}
              onPress={handleManualRefresh}
              style={({ pressed }) => [
                styles.refreshBtn,
                {
                  borderColor: theme.border,
                  backgroundColor: pressed ? theme.surfaceTinted : theme.surface,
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
              onPress={() => {
                triggerSelectionTick();
                onOpenAddFriends();
              }}
              style={({ pressed }) => [
                styles.addBtn,
                {
                  backgroundColor: pressed ? theme.primaryPressed : theme.primary,
                },
              ]}
            >
              <PlusIcon color={theme.textOnPrimary} size={14} />
              <Text style={[styles.addBtnText, { color: theme.textOnPrimary }]}>
                Add
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={[styles.searchLine, { borderBottomColor: theme.border }]}>
          <SearchIcon color={theme.textMuted} size={17} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Filter by name or @username"
            placeholderTextColor={theme.textMuted}
            style={[styles.searchInput, { color: theme.textPrimary }]}
          />
        </View>

        <View style={[styles.modeRow, { borderBottomColor: theme.border }]}>
          <Text style={[styles.modeLabel, { color: theme.textSecondary }]}>
            Selection mode
          </Text>
          <View style={styles.modeTabs}>
            {[
              { id: 'single', label: 'Individual' },
              { id: 'group', label: 'Group' },
            ].map((item) => {
              const active = selectionMode === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    triggerSelectionTick();
                    setSelectionMode(item.id);
                  }}
                  style={[
                    styles.modeTab,
                    {
                      borderBottomColor: active ? theme.primary : 'transparent',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modeTabText,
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
        </View>

        {syncError ? (
          <View
            style={[
              styles.feedbackBanner,
              {
                backgroundColor: theme.dangerSoft,
                borderColor: theme.danger,
              },
            ]}
          >
            <Text style={[styles.feedbackText, { color: theme.danger }]}>
              {syncError}
            </Text>
          </View>
        ) : null}

        {feedback ? (
          <View
            style={[
              styles.feedbackBanner,
              {
                backgroundColor: feedback.ok ? theme.surface : theme.dangerSoft,
                borderColor: feedback.ok ? theme.primary : theme.danger,
              },
            ]}
          >
            <Text
              style={[
                styles.feedbackText,
                { color: feedback.ok ? theme.primary : theme.danger },
              ]}
            >
              {feedback.text}
            </Text>
          </View>
        ) : null}

        {loading && friends.length === 0 ? (
          <View style={styles.emptyState}>
            <ActivityIndicator size="large" color={theme.primary} />
            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              Syncing accepted friends from Firestore...
            </Text>
          </View>
        ) : friends.length === 0 ? (
          <View style={styles.emptyState}>
            <View
              style={[
                styles.emblemShell,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                },
              ]}
            >
              <FriendsIcon color={theme.primary} size={26} />
            </View>

            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              No friends connected yet
            </Text>
            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              Accepted friends appear here automatically for two-way Continuous Wave sessions. Pull down or tap Refresh to check for new updates.
            </Text>

            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                onPress={onOpenAddFriends}
                style={({ pressed }) => [
                  styles.primaryAction,
                  {
                    backgroundColor: pressed
                      ? theme.primaryPressed
                      : theme.primary,
                  },
                ]}
              >
                <Text
                  style={[styles.primaryActionText, { color: theme.textOnPrimary }]}
                >
                  Find Friends
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                onPress={onOpenRecipientSelection}
                style={({ pressed }) => [
                  styles.secondaryAction,
                  {
                    borderColor: theme.borderStrong,
                    backgroundColor: pressed
                      ? theme.surfaceTinted
                      : theme.surface,
                  },
                ]}
              >
                <Text
                  style={[styles.secondaryActionText, { color: theme.primary }]}
                >
                  Recipient Selection
                </Text>
              </Pressable>
            </View>
          </View>
        ) : filteredFriends.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              No matching friends
            </Text>
            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              No connected friend matches "{query.trim()}".
            </Text>
          </View>
        ) : (
          <View style={styles.friendsSection}>
            <Text style={[styles.sectionOverline, { color: theme.textMuted }]}>
              CONNECTED ({filteredFriends.length})
              {selectedFriendUids.length > 0
                ? ` • ${selectedFriendUids.length} SELECTED`
                : ''}
            </Text>

            <View style={[styles.friendsList, { borderTopColor: theme.border }]}>
              {filteredFriends.map((friend) => {
                const selected = selectedFriendUids.includes(friend.uid);
                const displayName = resolveFriendDisplayName(friend);
                const initial = getProfileInitials(displayName, friend.joDeId);
                const avatarUri =
                  typeof friend.photoURL === 'string' && friend.photoURL.trim()
                    ? friend.photoURL.trim()
                    : typeof friend.avatarUrl === 'string' &&
                        friend.avatarUrl.trim()
                      ? friend.avatarUrl.trim()
                      : '';
                const isRemoving = removingId === friend.friendshipId;
                const presence = formatFriendPresenceDisplay(
                  friendPresenceMap?.[friend.uid],
                  nowMs
                );

                return (
                  <Pressable
                    key={friend.friendshipId || friend.uid}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      triggerSelectionTick();
                      if (onToggleFriendSelection) {
                        onToggleFriendSelection(friend.uid, selectionMode);
                      }
                    }}
                    style={[
                      styles.friendRow,
                      {
                        borderBottomColor: theme.border,
                        backgroundColor: selected
                          ? theme.surfaceTinted
                          : 'transparent',
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.avatarCircle,
                        {
                          backgroundColor: selected
                            ? theme.primary
                            : theme.surfaceSolid,
                          borderColor: selected
                            ? theme.primary
                            : theme.borderStrong,
                        },
                      ]}
                    >
                      {selected ? (
                        <CheckIcon color={theme.textOnPrimary} size={18} />
                      ) : avatarUri ? (
                        <Image
                          source={{ uri: avatarUri }}
                          style={styles.avatarImage}
                        />
                      ) : (
                        <Text
                          style={[
                            styles.avatarInitial,
                            { color: theme.primary },
                          ]}
                        >
                          {initial}
                        </Text>
                      )}
                    </View>

                    <View style={styles.friendMeta}>
                      <Text
                        style={[styles.friendName, { color: theme.textPrimary }]}
                        numberOfLines={1}
                        ellipsizeMode="tail"
                      >
                        {displayName}
                      </Text>
                      <View style={styles.friendPresenceRow}>
                        <View
                          style={[
                            styles.presenceDot,
                            { backgroundColor: presence.dotColor },
                          ]}
                        />
                        <Text
                          style={[
                            styles.friendHandle,
                            { color: theme.textSecondary },
                          ]}
                          numberOfLines={1}
                          ellipsizeMode="tail"
                        >
                          {presence.statusText}
                        </Text>
                      </View>
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      disabled={Boolean(removingId)}
                      onPress={() => handleRequestRemove(friend)}
                      style={({ pressed }) => [
                        styles.removeBtn,
                        {
                          borderColor: theme.borderStrong,
                          backgroundColor: pressed
                            ? theme.dangerSoft
                            : theme.surface,
                          opacity: removingId && !isRemoving ? 0.55 : 1,
                        },
                      ]}
                    >
                      {isRemoving ? (
                        <ActivityIndicator size="small" color={theme.danger} />
                      ) : (
                        <Text
                          style={[
                            styles.removeBtnText,
                            { color: theme.textSecondary },
                          ]}
                        >
                          Remove
                        </Text>
                      )}
                    </Pressable>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
      </ScrollView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: 32,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  titleBlock: {
    flex: 1,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    ...TYPOGRAPHY.screenTitle,
  },
  updatedHint: {
    fontSize: 11,
    marginTop: 2,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  refreshBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtn: {
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  addBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  searchLine: {
    marginTop: SPACING.lg,
    minHeight: 46,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 10,
  },
  modeRow: {
    marginTop: SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
  },
  modeLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  modeTabs: {
    flexDirection: 'row',
    gap: 16,
  },
  modeTab: {
    minHeight: 42,
    borderBottomWidth: 2,
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  modeTabText: {
    fontSize: 13,
  },
  feedbackBanner: {
    marginTop: SPACING.md,
    padding: 12,
    borderRadius: RADII.sm,
    borderWidth: 1,
  },
  feedbackText: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '600',
  },
  friendsSection: {
    marginTop: SPACING.lg,
  },
  sectionOverline: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 8,
  },
  friendsList: {
    borderTopWidth: 1,
  },
  friendRow: {
    minHeight: 66,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: {
    width: 40,
    height: 40,
    borderRadius: 20,
  },
  avatarInitial: {
    fontSize: 15,
    fontWeight: '700',
  },
  friendMeta: {
    flex: 1,
  },
  friendPresenceRow: {
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  presenceDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  friendName: {
    fontSize: 15,
    fontWeight: '600',
  },
  friendHandle: {
    flexShrink: 1,
    fontSize: 12,
  },
  removeBtn: {
    minHeight: 34,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  emptyState: {
    marginTop: SPACING.xl,
    paddingVertical: SPACING.lg,
    alignItems: 'center',
  },
  emblemShell: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.md,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyBody: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    paddingHorizontal: 8,
  },
  actions: {
    marginTop: SPACING.lg,
    width: '100%',
    gap: 10,
  },
  primaryAction: {
    minHeight: 48,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryActionText: {
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryAction: {
    minHeight: 46,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryActionText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
