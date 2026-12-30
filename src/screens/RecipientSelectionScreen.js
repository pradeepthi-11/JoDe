import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES } from '../constants/themes';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  formatSyncTimestamp,
  resolveFriendDisplayName,
} from '../utils/friendRules';
import { getProfileInitials } from '../utils/homeViewRules';
import { formatFriendPresenceDisplay } from '../utils/presenceRules';
import { MAX_SESSION_RECIPIENTS } from '../utils/sessionRules';
import { CheckIcon, FriendsIcon, SearchIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { ScreenHeader } from '../components/ScreenHeader';

export function RecipientSelectionScreen({
  themeId,
  friends = [],
  friendPresenceMap = {},
  selectedFriendUids = [],
  loading = false,
  refreshing = false,
  syncError = '',
  lastUpdatedAt = 0,
  onRefresh,
  onToggleFriendSelection,
  onClearSelection,
  onBack,
  onOpenAddFriends,
  onContinueToSendTouch,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const [mode, setMode] = useState(
    selectedFriendUids.length > 1 ? 'group' : 'individual'
  );
  const [filterText, setFilterText] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const handleManualRefresh = async () => {
    if (refreshing || !onRefresh) return;
    triggerSelectionTick();
    setRefreshError('');
    const res = await onRefresh();
    if (res && !res.ok && !res.skipped && res.message) {
      setRefreshError(res.message);
    }
  };

  const filteredFriends = useMemo(() => {
    const q = filterText.trim().toLowerCase().replace(/^@/, '');
    if (!q) return friends;
    return friends.filter(
      (f) =>
        f.displayName.toLowerCase().includes(q) ||
        f.joDeId.toLowerCase().includes(q)
    );
  }, [friends, filterText]);

  const handleModeSwitch = (nextMode) => {
    triggerSelectionTick();
    setMode(nextMode);
    if (nextMode === 'individual' && selectedFriendUids.length > 1) {
      const keepUid = selectedFriendUids[0];
      if (onClearSelection) onClearSelection();
      if (onToggleFriendSelection && keepUid) {
        onToggleFriendSelection(keepUid, 'single');
      }
    }
  };

  return (
    <AtmosphericBackground theme={theme}>
      <ScreenHeader
        title="Select Friends"
        subtitle={
          selectedFriendUids.length > 0
            ? `${selectedFriendUids.length} friend${selectedFriendUids.length > 1 ? 's' : ''} selected`
            : 'Choose accepted friends to notify'
        }
        rightText={formatSyncTimestamp(lastUpdatedAt) || undefined}
        onRefresh={handleManualRefresh}
        refreshing={refreshing}
        onBack={onBack}
        theme={theme}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: horizontalPad },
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
        <View style={[styles.modeBar, { borderBottomColor: theme.border }]}>
          {[
            { id: 'individual', label: 'Individual (1)' },
            { id: 'group', label: `Group (up to ${MAX_SESSION_RECIPIENTS})` },
          ].map((item) => {
            const active = mode === item.id;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => handleModeSwitch(item.id)}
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

        <Text style={[styles.modeCaption, { color: theme.textSecondary }]}>
          {mode === 'individual'
            ? 'Send a live Continuous Wave session to one friend.'
            : `Select up to ${MAX_SESSION_RECIPIENTS} accepted friends to vibrate simultaneously.`}
        </Text>

        <View style={[styles.searchLine, { borderBottomColor: theme.border }]}>
          <SearchIcon color={theme.textMuted} size={17} />
          <TextInput
            value={filterText}
            onChangeText={setFilterText}
            placeholder="Filter accepted friends..."
            placeholderTextColor={theme.textMuted}
            style={[styles.searchInput, { color: theme.textPrimary }]}
          />
        </View>

        {refreshError || syncError ? (
          <View
            style={[
              styles.errorBanner,
              {
                backgroundColor: theme.dangerSoft,
                borderColor: theme.danger,
              },
            ]}
          >
            <Text style={[styles.errorText, { color: theme.danger }]}>
              {refreshError || syncError}
            </Text>
          </View>
        ) : null}

        {loading && friends.length === 0 ? (
          <View style={styles.emptyBox}>
            <ActivityIndicator size="large" color={theme.primary} />
            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              Loading accepted friends...
            </Text>
          </View>
        ) : friends.length === 0 ? (
          <View style={styles.emptyBox}>
            <View
              style={[
                styles.emblemShell,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                },
              ]}
            >
              <FriendsIcon color={theme.primary} size={22} />
            </View>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              No accepted friends yet
            </Text>
            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              Add and accept a friend first. Only accepted mutual friends can receive remote waves.
            </Text>

            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                onPress={onOpenAddFriends}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: pressed
                      ? theme.primaryPressed
                      : theme.primary,
                  },
                ]}
              >
                <Text
                  style={[styles.primaryBtnText, { color: theme.textOnPrimary }]}
                >
                  Add Friends
                </Text>
              </Pressable>
            </View>
          </View>
        ) : filteredFriends.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              No matches found
            </Text>
            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              No accepted friend matches "{filterText.trim()}".
            </Text>
          </View>
        ) : (
          <View style={styles.listWrap}>
            <View style={styles.listHeader}>
              <Text style={[styles.overline, { color: theme.textMuted }]}>
                ACCEPTED FRIENDS ({selectedFriendUids.length} SELECTED)
              </Text>
              {selectedFriendUids.length > 0 && onClearSelection ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    triggerSelectionTick();
                    onClearSelection();
                  }}
                >
                  <Text style={[styles.clearLink, { color: theme.primary }]}>
                    Clear
                  </Text>
                </Pressable>
              ) : null}
            </View>

            <View style={[styles.listBorder, { borderTopColor: theme.border }]}>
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
                const presence = formatFriendPresenceDisplay(
                  friendPresenceMap?.[friend.uid],
                  nowMs
                );

                return (
                  <Pressable
                    key={friend.uid}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      triggerSelectionTick();
                      if (onToggleFriendSelection) {
                        onToggleFriendSelection(
                          friend.uid,
                          mode === 'group' ? 'group' : 'single'
                        );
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
                        <CheckIcon color={theme.textOnPrimary} size={17} />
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

                    <Text
                      style={[
                        styles.selectState,
                        {
                          color: selected ? theme.primary : theme.textMuted,
                        },
                      ]}
                    >
                      {selected ? 'Selected' : 'Tap to select'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                disabled={selectedFriendUids.length === 0}
                onPress={onContinueToSendTouch}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: pressed
                      ? theme.primaryPressed
                      : theme.primary,
                    opacity: selectedFriendUids.length === 0 ? 0.5 : 1,
                  },
                ]}
              >
                <Text
                  style={[styles.primaryBtnText, { color: theme.textOnPrimary }]}
                >
                  {selectedFriendUids.length > 0
                    ? `Continue (${selectedFriendUids.length} selected)`
                    : 'Select a friend to continue'}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                onPress={onBack}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  {
                    borderColor: theme.borderStrong,
                    backgroundColor: pressed
                      ? theme.surfaceTinted
                      : theme.surface,
                  },
                ]}
              >
                <Text style={[styles.secondaryBtnText, { color: theme.primary }]}>
                  Done
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </ScrollView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: SPACING.sm,
    paddingBottom: 32,
  },
  modeBar: {
    flexDirection: 'row',
    borderBottomWidth: 1,
  },
  modeTab: {
    flex: 1,
    minHeight: 44,
    borderBottomWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeTabText: {
    fontSize: 14,
  },
  modeCaption: {
    marginTop: 12,
    fontSize: 13,
    lineHeight: 19,
  },
  searchLine: {
    marginTop: SPACING.md,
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
  errorBanner: {
    marginTop: SPACING.md,
    padding: 12,
    borderRadius: RADII.sm,
    borderWidth: 1,
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  listWrap: {
    marginTop: SPACING.lg,
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  overline: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  clearLink: {
    fontSize: 12,
    fontWeight: '700',
  },
  listBorder: {
    borderTopWidth: 1,
  },
  friendRow: {
    minHeight: 62,
    paddingVertical: 9,
    paddingHorizontal: 6,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: {
    width: 38,
    height: 38,
    borderRadius: 19,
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
  selectState: {
    fontSize: 12,
    fontWeight: '700',
  },
  emptyBox: {
    marginTop: SPACING.xl,
    alignItems: 'center',
    paddingHorizontal: SPACING.sm,
  },
  emblemShell: {
    width: 60,
    height: 60,
    borderRadius: 30,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.md,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  emptyBody: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  actions: {
    marginTop: SPACING.lg,
    width: '100%',
    gap: 10,
  },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    minHeight: 46,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
