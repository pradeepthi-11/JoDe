import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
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
import {
  acceptFriendRequest,
  declineFriendRequest,
  mapFriendError,
  sendFriendRequest,
} from '../services/friendService';
import {
  mapJoDeIdError,
  searchUserDirectoryById,
} from '../services/joDeIdService';
import { triggerSelectionTick } from '../services/vibrationService';
import {
  formatSyncTimestamp,
  getRelationshipWithUser,
} from '../utils/friendRules';
import {
  mergeUniqueDirectoryResults,
  parseJoDeIdSearchQuery,
} from '../utils/joDeIdRules';
import { SearchIcon } from '../components/AppIcons';
import { AtmosphericBackground } from '../components/AtmosphericBackground';
import { ScreenHeader } from '../components/ScreenHeader';

export function AddFriendsScreen({
  themeId,
  currentUserUid,
  currentUserProfile,
  joDeId,
  friendRequests = [],
  friendships = [],
  refreshing = false,
  lastUpdatedAt = 0,
  onRefresh,
  onBack,
}) {
  const theme = THEMES[themeId] || THEMES.coastal;
  const { width } = useWindowDimensions();
  const horizontalPad = width < 360 ? SPACING.md : SPACING.lg;

  const [searchBy, setSearchBy] = useState('username');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [localRefreshing, setLocalRefreshing] = useState(false);
  const [busyUid, setBusyUid] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [results, setResults] = useState([]);

  const requestCounterRef = useRef(0);

  const handleManualRefresh = async () => {
    if (refreshing || localRefreshing) return;
    triggerSelectionTick();
    setFeedback(null);
    setLocalRefreshing(true);
    try {
      if (onRefresh) {
        const res = await onRefresh();
        if (res && !res.ok && !res.skipped && res.message) {
          setFeedback({ ok: false, text: res.message });
          return;
        }
      }
      if (query.trim()) {
        const parsed = parseJoDeIdSearchQuery(query);
        if (parsed.valid) {
          const lookup = await searchUserDirectoryById(query, currentUserUid);
          if (lookup.found && lookup.profile) {
            setResults((prev) => mergeUniqueDirectoryResults(prev, lookup.profile));
          }
        }
      }
    } catch (error) {
      setFeedback({ ok: false, text: mapJoDeIdError(error) });
    } finally {
      setLocalRefreshing(false);
    }
  };

  const handleSearch = async () => {
    if (searching) return;
    triggerSelectionTick();
    setFeedback(null);

    const parsed = parseJoDeIdSearchQuery(query);
    if (!parsed.valid) {
      setFeedback({
        ok: false,
        text: parsed.error,
      });
      return;
    }

    const requestId = ++requestCounterRef.current;
    setSearching(true);

    try {
      const lookup = await searchUserDirectoryById(query, currentUserUid);
      if (requestId !== requestCounterRef.current) return;

      if (!lookup.found || !lookup.profile) {
        setFeedback({
          ok: false,
          text: `No user found with JoDe ID "@${lookup.normalizedQuery}".`,
        });
        return;
      }

      setResults((prev) => mergeUniqueDirectoryResults(prev, lookup.profile));

      if (lookup.profile.isSelf || lookup.profile.uid === currentUserUid) {
        setFeedback({
          ok: true,
          text: `@${lookup.profile.joDeId} is your own JoDe profile.`,
        });
      }
    } catch (error) {
      if (requestId !== requestCounterRef.current) return;
      setFeedback({
        ok: false,
        text: mapJoDeIdError(error),
      });
    } finally {
      if (requestId === requestCounterRef.current) {
        setSearching(false);
      }
    }
  };

  const handleSendRequest = async (targetProfile) => {
    if (busyUid) return;
    triggerSelectionTick();
    setFeedback(null);
    setBusyUid(targetProfile.uid);

    try {
      await sendFriendRequest({
        currentUserProfile: currentUserProfile || {
          uid: currentUserUid,
          joDeId,
        },
        targetProfile,
      });
      setFeedback({
        ok: true,
        text: `Friend request sent to @${targetProfile.joDeId}.`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: mapFriendError(error),
      });
    } finally {
      setBusyUid('');
    }
  };

  const handleAccept = async (profile, req) => {
    if (busyUid || !req?.pairId) return;
    triggerSelectionTick();
    setFeedback(null);
    setBusyUid(profile.uid);

    try {
      await acceptFriendRequest({
        pairId: req.pairId,
        currentUid: currentUserUid,
      });
      setFeedback({
        ok: true,
        text: `You and @${profile.joDeId} are now friends.`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: mapFriendError(error),
      });
    } finally {
      setBusyUid('');
    }
  };

  const handleDecline = async (profile, req) => {
    if (busyUid || !req?.pairId) return;
    triggerSelectionTick();
    setFeedback(null);
    setBusyUid(profile.uid);

    try {
      await declineFriendRequest({
        pairId: req.pairId,
        currentUid: currentUserUid,
      });
      setFeedback({
        ok: true,
        text: `Declined friend request from @${profile.joDeId}.`,
      });
    } catch (error) {
      setFeedback({
        ok: false,
        text: mapFriendError(error),
      });
    } finally {
      setBusyUid('');
    }
  };

  const renderRelationshipAction = (profile) => {
    const relation = getRelationshipWithUser({
      currentUid: currentUserUid,
      targetUid: profile.uid,
      friendships,
      friendRequests,
    });
    const isBusy = busyUid === profile.uid;

    if (relation.status === 'self') {
      return (
        <View
          style={[
            styles.statusTag,
            {
              backgroundColor: theme.surfaceTinted,
              borderColor: theme.borderStrong,
            },
          ]}
        >
          <Text style={[styles.statusTagText, { color: theme.primary }]}>
            You
          </Text>
        </View>
      );
    }

    if (relation.status === 'friends') {
      return (
        <View
          style={[
            styles.statusTag,
            {
              backgroundColor: theme.surfaceTinted,
              borderColor: theme.primary,
            },
          ]}
        >
          <Text style={[styles.statusTagText, { color: theme.primary }]}>
            Friends
          </Text>
        </View>
      );
    }

    if (relation.status === 'outgoing_pending') {
      return (
        <View
          style={[
            styles.statusTag,
            {
              backgroundColor: theme.surfaceTinted,
              borderColor: theme.borderStrong,
            },
          ]}
        >
          <Text style={[styles.statusTagText, { color: theme.primary }]}>
            Request Sent
          </Text>
        </View>
      );
    }

    if (relation.status === 'incoming_pending' && relation.request) {
      return (
        <View style={styles.incomingActions}>
          <Pressable
            accessibilityRole="button"
            disabled={Boolean(busyUid)}
            onPress={() => handleAccept(profile, relation.request)}
            style={({ pressed }) => [
              styles.smallPrimaryBtn,
              {
                backgroundColor: pressed ? theme.primaryPressed : theme.primary,
                opacity: busyUid && !isBusy ? 0.55 : 1,
              },
            ]}
          >
            {isBusy ? (
              <ActivityIndicator size="small" color={theme.textOnPrimary} />
            ) : (
              <Text
                style={[styles.smallBtnText, { color: theme.textOnPrimary }]}
              >
                Accept
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={Boolean(busyUid)}
            onPress={() => handleDecline(profile, relation.request)}
            style={({ pressed }) => [
              styles.smallDeclineBtn,
              {
                borderColor: theme.danger,
                backgroundColor: pressed ? theme.dangerSoft : 'transparent',
                opacity: busyUid && !isBusy ? 0.55 : 1,
              },
            ]}
          >
            <Text style={[styles.smallBtnText, { color: theme.danger }]}>
              Decline
            </Text>
          </Pressable>
        </View>
      );
    }

    return (
      <Pressable
        accessibilityRole="button"
        disabled={Boolean(busyUid)}
        onPress={() => handleSendRequest(profile)}
        style={({ pressed }) => [
          styles.addFriendBtn,
          {
            backgroundColor: pressed ? theme.primaryPressed : theme.primary,
            opacity: busyUid && !isBusy ? 0.55 : 1,
          },
        ]}
      >
        {isBusy ? (
          <ActivityIndicator size="small" color={theme.textOnPrimary} />
        ) : (
          <Text style={[styles.addFriendBtnText, { color: theme.textOnPrimary }]}>
            Add Friend
          </Text>
        )}
      </Pressable>
    );
  };

  return (
    <AtmosphericBackground theme={theme}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScreenHeader
          title="Add Friends"
          subtitle="Search by username or JoDe ID"
          rightText={formatSyncTimestamp(lastUpdatedAt) || undefined}
          onRefresh={handleManualRefresh}
          refreshing={refreshing || localRefreshing}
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
              refreshing={refreshing || localRefreshing}
              onRefresh={handleManualRefresh}
              tintColor={theme.primary}
              colors={[theme.primary]}
            />
          }
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.methodTabs, { borderBottomColor: theme.border }]}>
            {[
              { id: 'username', label: 'Unique Username' },
              { id: 'jodeId', label: 'JoDe User ID' },
            ].map((item) => {
              const active = searchBy === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    triggerSelectionTick();
                    setSearchBy(item.id);
                    setFeedback(null);
                  }}
                  style={[
                    styles.methodTab,
                    {
                      borderBottomColor: active ? theme.primary : 'transparent',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.methodText,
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

          <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
            {searchBy === 'username' ? 'ENTER USERNAME' : 'ENTER JoDe ID'}
          </Text>

          <View
            style={[
              styles.inputRow,
              {
                borderColor: theme.borderStrong,
                backgroundColor: theme.surface,
              },
            ]}
          >
            <SearchIcon color={theme.textMuted} size={18} />
            <TextInput
              value={query}
              onChangeText={(text) => {
                setQuery(text);
                if (feedback) setFeedback(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={handleSearch}
              editable={!searching}
              placeholder={
                searchBy === 'username' ? 'e.g. @sam_river' : 'e.g. sam_river'
              }
              placeholderTextColor={theme.textMuted}
              style={[styles.input, { color: theme.textPrimary }]}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            disabled={searching}
            onPress={handleSearch}
            style={({ pressed }) => [
              styles.searchBtn,
              {
                backgroundColor: pressed ? theme.primaryPressed : theme.primary,
                opacity: searching ? 0.65 : 1,
              },
            ]}
          >
            {searching ? (
              <ActivityIndicator size="small" color={theme.textOnPrimary} />
            ) : (
              <Text
                style={[styles.searchBtnText, { color: theme.textOnPrimary }]}
              >
                Find Person
              </Text>
            )}
          </Pressable>

          {feedback ? (
            <View
              style={[
                styles.feedbackBanner,
                {
                  backgroundColor: feedback.ok
                    ? theme.surface
                    : theme.dangerSoft,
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

          {results.length > 0 ? (
            <View style={styles.resultsSection}>
              <View style={styles.resultsHeader}>
                <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
                  MATCHING PROFILES
                </Text>
                {results.length > 1 ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      triggerSelectionTick();
                      setResults([]);
                      setFeedback(null);
                    }}
                  >
                    <Text style={[styles.clearText, { color: theme.primary }]}>
                      Clear
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <View
                style={[styles.resultsList, { borderTopColor: theme.border }]}
              >
                {results.map((profile) => {
                  const initial = (
                    profile.displayName?.[0] ||
                    profile.joDeId?.[0] ||
                    'J'
                  ).toUpperCase();

                  return (
                    <View
                      key={profile.uid}
                      style={[
                        styles.resultRow,
                        { borderBottomColor: theme.border },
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
                          style={[
                            styles.avatarInitial,
                            { color: theme.primary },
                          ]}
                        >
                          {initial}
                        </Text>
                      </View>

                      <View style={styles.resultMeta}>
                        <Text
                          style={[
                            styles.resultName,
                            { color: theme.textPrimary },
                          ]}
                          numberOfLines={1}
                        >
                          {profile.displayName}
                        </Text>
                        <Text
                          style={[
                            styles.resultHandle,
                            { color: theme.textSecondary },
                          ]}
                          numberOfLines={1}
                        >
                          @{profile.joDeId}
                        </Text>
                      </View>

                      {renderRelationshipAction(profile)}
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          <View style={[styles.idFooter, { borderTopColor: theme.border }]}>
            <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
              YOUR JoDe ID
            </Text>
            <Text style={[styles.idValue, { color: theme.textPrimary }]}>
              {joDeId ? `@${joDeId}` : 'Not set yet'}
            </Text>
            <Text style={[styles.idHint, { color: theme.textSecondary }]}>
              Friends find your profile using your unique @JoDe ID. Email addresses stay private and both users must accept before sharing waves.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </AtmosphericBackground>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  content: {
    paddingTop: SPACING.md,
    paddingBottom: 36,
  },
  methodTabs: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    marginBottom: SPACING.lg,
  },
  methodTab: {
    flex: 1,
    minHeight: 44,
    borderBottomWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  methodText: {
    fontSize: 14,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 8,
  },
  inputRow: {
    minHeight: 50,
    paddingHorizontal: 14,
    borderRadius: RADII.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  input: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 10,
  },
  searchBtn: {
    marginTop: SPACING.md,
    minHeight: 48,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnText: {
    fontSize: 15,
    fontWeight: '700',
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
  resultsSection: {
    marginTop: SPACING.lg,
  },
  resultsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  clearText: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 8,
  },
  resultsList: {
    borderTopWidth: 1,
  },
  resultRow: {
    minHeight: 68,
    paddingVertical: 10,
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
  resultMeta: {
    flex: 1,
  },
  resultName: {
    fontSize: 15,
    fontWeight: '600',
  },
  resultHandle: {
    marginTop: 2,
    fontSize: 13,
  },
  addFriendBtn: {
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addFriendBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  incomingActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  smallPrimaryBtn: {
    minHeight: 34,
    paddingHorizontal: 12,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallDeclineBtn: {
    minHeight: 34,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  statusTag: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusTagText: {
    fontSize: 12,
    fontWeight: '700',
  },
  idFooter: {
    marginTop: SPACING.xl,
    paddingTop: SPACING.lg,
    borderTopWidth: 1,
  },
  idValue: {
    fontSize: 16,
    fontWeight: '700',
  },
  idHint: {
    marginTop: 5,
    fontSize: 12,
    lineHeight: 18,
  },
});
