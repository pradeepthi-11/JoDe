import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { RADII, SPACING, THEMES, TYPOGRAPHY } from '../constants/themes';
import {
  acceptFriendRequest,
  cancelFriendRequest,
  declineFriendRequest,
  mapFriendError,
} from '../services/friendService';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  formatSyncTimestamp,
  resolveFocusedFriendRequest,
} from '../utils/friendRules';
import { RefreshIcon, RequestsIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';

export function RequestsScreen({
  themeId,
  currentUid,
  incomingRequests = [],
  sentRequests = [],
  friendRequests = [],
  friendships = [],
  focusedRequestId = '',
  onClearFocusedRequest,
  loading = false,
  refreshing = false,
  lastUpdatedAt = 0,
  onRefresh,
  syncError = '',
  onOpenAddFriends,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;
  const [section, setSection] = useState('incoming');
  const [busyPairId, setBusyPairId] = useState('');
  const [feedback, setFeedback] = useState(null);

  const focusedResolution = resolveFocusedFriendRequest({
    requestId: focusedRequestId,
    incomingRequests,
    sentRequests,
    friendRequests,
    friendships,
    currentUid,
  });

  useEffect(() => {
    if (focusedResolution.hasTarget && focusedResolution.preferredSection) {
      setSection(focusedResolution.preferredSection);
    }
  }, [
    focusedResolution.hasTarget,
    focusedResolution.preferredSection,
    focusedRequestId,
  ]);

  const topInset =
    Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 12 : 56;

  const activeList = section === 'incoming' ? incomingRequests : sentRequests;

  const handleManualRefresh = async () => {
    if (refreshing || !onRefresh) return;
    triggerSelectionTick();
    setFeedback(null);
    const res = await onRefresh();
    if (res && !res.ok && !res.skipped && res.message) {
      setFeedback({ ok: false, text: res.message });
    }
  };

  const handleAccept = async (req) => {
    if (busyPairId) return;
    triggerSelectionTick();
    setFeedback(null);
    setBusyPairId(req.pairId);
    try {
      await acceptFriendRequest({ pairId: req.pairId, currentUid });
      onClearFocusedRequest?.();
      setFeedback({
        ok: true,
        text: `You and @${req.senderJoDeId} are now friends.`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: mapFriendError(error),
      });
    } finally {
      setBusyPairId('');
    }
  };

  const handleDecline = async (req) => {
    if (busyPairId) return;
    triggerSelectionTick();
    setFeedback(null);
    setBusyPairId(req.pairId);
    try {
      await declineFriendRequest({ pairId: req.pairId, currentUid });
      onClearFocusedRequest?.();
      setFeedback({
        ok: true,
        text: `Declined friend request from @${req.senderJoDeId}.`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: mapFriendError(error),
      });
    } finally {
      setBusyPairId('');
    }
  };

  const handleCancel = async (req) => {
    if (busyPairId) return;
    triggerSelectionTick();
    setFeedback(null);
    setBusyPairId(req.pairId);
    try {
      await cancelFriendRequest({ pairId: req.pairId, currentUid });
      onClearFocusedRequest?.();
      setFeedback({
        ok: true,
        text: `Cancelled friend request to @${req.receiverJoDeId}.`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: mapFriendError(error),
      });
    } finally {
      setBusyPairId('');
    }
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
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View style={styles.titleBlock}>
            <Text style={[styles.title, { color: theme.textPrimary }]}>
              Requests
            </Text>
            {lastUpdatedLabel ? (
              <Text style={[styles.updatedHint, { color: theme.textMuted }]}>
                {lastUpdatedLabel}
              </Text>
            ) : null}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh requests"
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
        </View>

        <View style={[styles.segmentBar, { borderBottomColor: theme.border }]}>
          {[
            { id: 'incoming', label: `Incoming (${incomingRequests.length})` },
            { id: 'sent', label: `Sent (${sentRequests.length})` },
          ].map((item) => {
            const active = section === item.id;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  triggerSelectionTick();
                  setSection(item.id);
                  setFeedback(null);
                }}
                style={[
                  styles.segmentTab,
                  {
                    borderBottomColor: active ? theme.primary : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.segmentText,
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

        {!loading && focusedResolution.hasTarget && focusedResolution.notice ? (
          <View
            style={[
              styles.feedbackBanner,
              styles.focusedNoticeRow,
              {
                backgroundColor: theme.surface,
                borderColor: theme.primary,
              },
            ]}
          >
            <Text style={[styles.feedbackText, styles.focusedNoticeText, { color: theme.textPrimary }]}>
              {focusedResolution.notice}
            </Text>
            {onClearFocusedRequest ? (
              <Pressable accessibilityRole="button" onPress={onClearFocusedRequest}>
                <Text style={[styles.dismissLink, { color: theme.primary }]}>
                  Dismiss
                </Text>
              </Pressable>
            ) : null}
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

        {loading && activeList.length === 0 ? (
          <View style={styles.emptyState}>
            <ActivityIndicator size="large" color={theme.primary} />
            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              Syncing friend requests from Firestore...
            </Text>
          </View>
        ) : activeList.length === 0 ? (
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
              <RequestsIcon color={theme.primary} size={24} />
            </View>

            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              {section === 'incoming'
                ? 'No incoming requests'
                : 'No sent requests'}
            </Text>

            <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
              {section === 'incoming'
                ? 'Incoming friend invitations appear here in real time. Pull down or tap Refresh to check now.'
                : 'Requests you send from Add Friends appear here until accepted or declined.'}
            </Text>

            <Pressable
              accessibilityRole="button"
              onPress={onOpenAddFriends}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  backgroundColor: pressed ? theme.primaryPressed : theme.primary,
                },
              ]}
            >
              <Text style={[styles.actionBtnText, { color: theme.textOnPrimary }]}>
                Add Friends
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={[styles.listGroup, { borderTopColor: theme.border }]}>
            {activeList.map((req) => {
              const isIncoming = section === 'incoming';
              const displayName = isIncoming
                ? req.senderDisplayName || 'JoDe Member'
                : req.receiverDisplayName || 'JoDe Member';
              const handle = isIncoming
                ? req.senderJoDeId
                : req.receiverJoDeId;
              const initial = (displayName[0] || handle?.[0] || 'J').toUpperCase();
              const isBusy = busyPairId === req.pairId;
              const isFocused = Boolean(
                focusedRequestId &&
                  (req.pairId === focusedRequestId || req.id === focusedRequestId)
              );

              return (
                <View
                  key={req.pairId || req.id}
                  style={[
                    styles.requestRow,
                    {
                      borderBottomColor: theme.border,
                      backgroundColor: isFocused
                        ? theme.primarySoft
                        : 'transparent',
                      paddingHorizontal: isFocused ? 8 : 0,
                      borderRadius: isFocused ? RADII.sm : 0,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.avatarCircle,
                      {
                        backgroundColor: theme.surfaceSolid,
                        borderColor: theme.borderStrong,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.avatarInitial, { color: theme.primary }]}
                    >
                      {initial}
                    </Text>
                  </View>

                  <View style={styles.rowMeta}>
                    <Text
                      style={[styles.rowName, { color: theme.textPrimary }]}
                      numberOfLines={1}
                    >
                      {displayName}
                    </Text>
                    <Text
                      style={[styles.rowHandle, { color: theme.textSecondary }]}
                      numberOfLines={1}
                    >
                      @{handle} •{' '}
                      {isFocused
                        ? 'New notification'
                        : isIncoming
                          ? 'Incoming'
                          : 'Pending'}
                    </Text>
                  </View>

                  {isIncoming ? (
                    <View style={styles.rowActions}>
                      <Pressable
                        accessibilityRole="button"
                        disabled={Boolean(busyPairId)}
                        onPress={() => handleAccept(req)}
                        style={({ pressed }) => [
                          styles.acceptBtn,
                          {
                            backgroundColor: pressed
                              ? theme.primaryPressed
                              : theme.primary,
                            opacity: busyPairId && !isBusy ? 0.55 : 1,
                          },
                        ]}
                      >
                        {isBusy ? (
                          <ActivityIndicator
                            size="small"
                            color={theme.textOnPrimary}
                          />
                        ) : (
                          <Text
                            style={[
                              styles.acceptBtnText,
                              { color: theme.textOnPrimary },
                            ]}
                          >
                            Accept
                          </Text>
                        )}
                      </Pressable>

                      <Pressable
                        accessibilityRole="button"
                        disabled={Boolean(busyPairId)}
                        onPress={() => handleDecline(req)}
                        style={({ pressed }) => [
                          styles.declineBtn,
                          {
                            borderColor: theme.danger,
                            backgroundColor: pressed
                              ? theme.dangerSoft
                              : 'transparent',
                            opacity: busyPairId && !isBusy ? 0.55 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.declineBtnText,
                            { color: theme.danger },
                          ]}
                        >
                          Decline
                        </Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      disabled={Boolean(busyPairId)}
                      onPress={() => handleCancel(req)}
                      style={({ pressed }) => [
                        styles.cancelBtn,
                        {
                          borderColor: theme.borderStrong,
                          backgroundColor: pressed
                            ? theme.surfaceTinted
                            : theme.surface,
                          opacity: busyPairId && !isBusy ? 0.55 : 1,
                        },
                      ]}
                    >
                      {isBusy ? (
                        <ActivityIndicator size="small" color={theme.primary} />
                      ) : (
                        <Text
                          style={[
                            styles.cancelBtnText,
                            { color: theme.textSecondary },
                          ]}
                        >
                          Cancel
                        </Text>
                      )}
                    </Pressable>
                  )}
                </View>
              );
            })}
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
  focusedNoticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  focusedNoticeText: {
    flex: 1,
  },
  dismissLink: {
    fontSize: 12,
    fontWeight: '700',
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
  title: {
    ...TYPOGRAPHY.screenTitle,
  },
  updatedHint: {
    fontSize: 11,
    marginTop: 2,
  },
  refreshBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBar: {
    marginTop: SPACING.md,
    flexDirection: 'row',
    borderBottomWidth: 1,
  },
  segmentTab: {
    flex: 1,
    minHeight: 44,
    borderBottomWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    fontSize: 14,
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
  listGroup: {
    marginTop: SPACING.md,
    borderTopWidth: 1,
  },
  requestRow: {
    minHeight: 70,
    paddingVertical: 11,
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
  avatarInitial: {
    fontSize: 17,
    fontWeight: '700',
  },
  rowMeta: {
    flex: 1,
  },
  rowName: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowHandle: {
    marginTop: 2,
    fontSize: 12,
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  acceptBtn: {
    minHeight: 34,
    paddingHorizontal: 13,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  acceptBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  declineBtn: {
    minHeight: 34,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  declineBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  cancelBtn: {
    minHeight: 34,
    paddingHorizontal: 13,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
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
    fontSize: 17,
    fontWeight: '700',
  },
  emptyBody: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    paddingHorizontal: 10,
  },
  actionBtn: {
    marginTop: SPACING.lg,
    minHeight: 46,
    paddingHorizontal: 28,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
