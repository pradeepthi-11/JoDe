import { useEffect, useState } from 'react';
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { triggerSelectionTick } from '../services/vibrationService';
import { resolveFriendDisplayName } from '../utils/friendRules';
import {
  formatHomeFriendsSummary,
  getProfileInitials,
  orderFriendsForHomePreview,
  selectHomePreviewFriends,
} from '../utils/homeViewRules';
import { formatFriendPresenceDisplay, PRESENCE_STATUS } from '../utils/presenceRules';
import { ChevronRightIcon, FriendsIcon } from './AppIcons';

export function HomeFriendsCard({
  theme,
  friends = [],
  friendPresenceMap = {},
  selectedFriends = [],
  activeReceiverUids = [],
  onToggleFriend,
  onOpenAllFriends,
}) {
  const { width } = useWindowDimensions();
  const isNarrow = width < 360;
  const avatarSize = isNarrow ? 46 : 50;
  const itemWidth = isNarrow ? 94 : 106;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const { totalCount, selectedCount } = selectHomePreviewFriends(
    friends,
    selectedFriends
  );
  const orderedFriends = orderFriendsForHomePreview(friends, selectedFriends);
  const selectedSet = new Set(
    (Array.isArray(selectedFriends) ? selectedFriends : []).map((f) => f?.uid)
  );
  const activeSet = new Set(
    Array.isArray(activeReceiverUids) ? activeReceiverUids : []
  );
  const summaryText = formatHomeFriendsSummary({ totalCount, selectedCount });

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.surfaceSolid,
          borderColor: theme.border,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Manage friends and recipients"
        onPress={() => {
          triggerSelectionTick();
          if (onOpenAllFriends) onOpenAllFriends();
        }}
        style={styles.headerRow}
      >
        <View style={styles.headerLeft}>
          <FriendsIcon color={theme.primary} size={18} />
          <Text style={[styles.headerTitle, { color: theme.textPrimary }]}>
            Friends
          </Text>
        </View>

        <View style={styles.headerRight}>
          <View
            style={[
              styles.countDot,
              {
                backgroundColor:
                  selectedCount > 0
                    ? theme.primary
                    : totalCount > 0
                      ? theme.secondary
                      : theme.borderStrong,
              },
            ]}
          />
          <Text
            style={[styles.summaryText, { color: theme.textSecondary }]}
            numberOfLines={1}
          >
            {summaryText}
          </Text>
          <ChevronRightIcon color={theme.textMuted} size={13} />
        </View>
      </Pressable>

      {orderedFriends.length === 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            triggerSelectionTick();
            if (onOpenAllFriends) onOpenAllFriends();
          }}
          style={({ pressed }) => [
            styles.emptyAction,
            {
              backgroundColor: pressed ? theme.surfaceTinted : theme.surfaceMuted,
              borderColor: theme.border,
            },
          ]}
        >
          <Text style={[styles.emptyActionText, { color: theme.primary }]}>
            Add or select a friend to send a touch
          </Text>
          <ChevronRightIcon color={theme.primary} size={13} />
        </Pressable>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.avatarScrollContent}
        >
          {orderedFriends.map((friend) => {
            const isSelected = selectedSet.has(friend.uid);
            const isVibrating = activeSet.has(friend.uid);
            const displayName = resolveFriendDisplayName(friend);
            const presence = formatFriendPresenceDisplay(
              friendPresenceMap?.[friend.uid],
              nowMs
            );
            const initials = getProfileInitials(displayName, friend.joDeId);
            const avatarUri =
              typeof friend.photoURL === 'string' && friend.photoURL.trim()
                ? friend.photoURL.trim()
                : typeof friend.avatarUrl === 'string' && friend.avatarUrl.trim()
                  ? friend.avatarUrl.trim()
                  : '';

            return (
              <Pressable
                key={friend.uid}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`${displayName}, ${presence.statusText}, ${
                  isSelected ? 'selected' : 'tap to select'
                }`}
                onPress={() => {
                  triggerSelectionTick();
                  if (onToggleFriend) onToggleFriend(friend.uid);
                }}
                style={({ pressed }) => [
                  styles.friendSlot,
                  {
                    width: itemWidth,
                    opacity: pressed ? 0.8 : 1,
                    backgroundColor: isSelected
                      ? theme.surfaceTinted
                      : 'transparent',
                    borderColor: isSelected ? theme.borderStrong : 'transparent',
                  },
                ]}
              >
                <View
                  style={[
                    styles.avatarRing,
                    {
                      width: avatarSize + 4,
                      height: avatarSize + 4,
                      borderRadius: (avatarSize + 4) / 2,
                      borderColor: isSelected
                        ? theme.primary
                        : theme.border,
                      borderWidth: isSelected ? 2 : 1,
                      backgroundColor: isSelected
                        ? theme.primarySoft
                        : theme.surfaceTinted,
                    },
                  ]}
                >
                  {avatarUri ? (
                    <Image
                      source={{ uri: avatarUri }}
                      style={{
                        width: avatarSize - 2,
                        height: avatarSize - 2,
                        borderRadius: (avatarSize - 2) / 2,
                      }}
                    />
                  ) : (
                    <Text
                      style={[
                        styles.avatarInitials,
                        {
                          color: theme.primary,
                          fontSize: isNarrow ? 15 : 16,
                        },
                      ]}
                    >
                      {initials}
                    </Text>
                  )}

                  <View
                    style={[
                      styles.statusBadgeDot,
                      {
                        borderColor: theme.surfaceSolid,
                        backgroundColor: isVibrating
                          ? theme.secondary
                          : presence.status === PRESENCE_STATUS.ONLINE ||
                              presence.status === PRESENCE_STATUS.AWAY ||
                              presence.status === PRESENCE_STATUS.OFFLINE
                            ? presence.dotColor
                            : theme.borderStrong,
                      },
                    ]}
                  />
                </View>

                <Text
                  style={[
                    styles.friendName,
                    {
                      color: theme.textPrimary,
                      fontWeight: isSelected ? '700' : '600',
                    },
                  ]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {displayName}
                </Text>

                <View style={styles.presenceInline}>
                  <View
                    style={[
                      styles.presenceMiniDot,
                      { backgroundColor: presence.dotColor },
                    ]}
                  />
                  <Text
                    style={[
                      styles.presenceLabel,
                      {
                        color:
                          presence.status === PRESENCE_STATUS.ONLINE
                            ? theme.textPrimary
                            : theme.textSecondary,
                      },
                    ]}
                    numberOfLines={2}
                    ellipsizeMode="tail"
                  >
                    {presence.statusText}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 15,
    paddingVertical: 13,
    elevation: 2,
    shadowColor: '#112B2D',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  countDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  summaryText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  avatarScrollContent: {
    paddingTop: 12,
    paddingBottom: 2,
    gap: 8,
  },
  friendSlot: {
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderWidth: 1,
    gap: 4,
  },
  avatarRing: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitials: {
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  statusBadgeDot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: 13,
    height: 13,
    borderRadius: 6.5,
    borderWidth: 2,
  },
  friendName: {
    fontSize: 12.5,
    textAlign: 'center',
    width: '100%',
  },
  presenceInline: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: 4,
    width: '100%',
  },
  presenceMiniDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginTop: 4,
  },
  presenceLabel: {
    flexShrink: 1,
    fontSize: 10.5,
    lineHeight: 14,
    textAlign: 'center',
  },
  emptyAction: {
    marginTop: 10,
    minHeight: 42,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  emptyActionText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
});
