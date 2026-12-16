import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  BackHandler,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { auth } from './firebase';
import { getWorkerBaseUrl, isWorkerPushConfigured } from './src/constants/appConfig';
import { CONTINUOUS_PATTERNS } from './src/constants/hapticsConfig';
import { THEMES } from './src/constants/themes';
import {
  signOutCurrentUser,
  subscribeToAuthState,
} from './src/services/authService';
import {
  fetchFriendRequestsSnapshot,
  fetchFriendshipsSnapshot,
  mapFriendError,
  subscribeToFriendRequests,
  subscribeToFriendships,
} from './src/services/friendService';
import {
  fetchUserProfile,
  mapJoDeIdError,
} from './src/services/joDeIdService';
import {
  acknowledgeRemoteWaveSession,
  createRemoteWaveSession,
  fetchTouchSessionsSnapshot,
  mapSessionError,
  measureServerClockOffset,
  SESSION_SAFETY_TIMEOUT_MS,
  stopRemoteWaveSession,
  subscribeToTouchSessions,
  updateRemoteWaveRhythm,
} from './src/services/sessionService';
import {
  startContinuousVibration,
  stopContinuousVibration,
} from './src/services/vibrationService';
import {
  getActiveNativeSession,
  hasNativePushModule,
  registerCurrentDeviceForPush,
  requestNotificationPermission,
  startRemoteNativeVibration,
  stopRemoteNativeVibration,
  subscribeToNativePushEvents,
  syncNativeNotificationPreferences,
  unregisterDeviceOnSignOut,
} from './src/services/deviceRegistrationService';
import {
  buildAcceptedFriendsList,
  partitionFriendRequests,
} from './src/utils/friendRules';
import {
  canAcknowledgeIncomingVibration,
  canStartNewOutgoingSession,
  decideNativeStopSessionId,
  getReceiverVibrationKey,
  invalidateRequestLifecycle,
  isRemoteSessionStale,
  MAX_SESSION_RECIPIENTS,
  needsServerClockCalibration,
  runWithInFlightMutex,
  selectRelevantTouchSessions,
  shouldTriggerNativeForegroundStart,
} from './src/utils/sessionRules';
import { BottomTabBar } from './src/components/BottomTabBar';
import { IncomingWaveBanner } from './src/components/IncomingWaveBanner';
import { AddFriendsScreen } from './src/screens/AddFriendsScreen';
import { AuthLoadingScreen } from './src/screens/AuthLoadingScreen';
import { FriendsScreen } from './src/screens/FriendsScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { JoDeIdScreen } from './src/screens/JoDeIdScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { NotificationCustomizationScreen } from './src/screens/NotificationCustomizationScreen';
import { PrivacySettingsScreen } from './src/screens/PrivacySettingsScreen';
import { ProfileScreen } from './src/screens/ProfileScreen';
import { RecipientSelectionScreen } from './src/screens/RecipientSelectionScreen';
import { RequestsScreen } from './src/screens/RequestsScreen';
import { SendTouchScreen } from './src/screens/SendTouchScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { SignupScreen } from './src/screens/SignupScreen';
import { ThemeSelectionScreen } from './src/screens/ThemeSelectionScreen';

export default function App() {
  const [themeId, setThemeId] = useState('ocean');
  const [authChecking, setAuthChecking] = useState(true);
  const [user, setUser] = useState(null);
  const [authScreen, setAuthScreen] = useState('login');

  const [signupInFlight, setSignupInFlight] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [userProfile, setUserProfile] = useState(null);
  const [profileError, setProfileError] = useState('');
  const [pendingSetupId, setPendingSetupId] = useState('');
  const [pendingFullName, setPendingFullName] = useState('');

  const signupInFlightRef = useRef(false);
  const pendingSignupRef = useRef({ fullName: '', desiredJoDeId: '' });

  const [activeTab, setActiveTab] = useState('touch');
  const [routeStack, setRouteStack] = useState([]);

  const [friendRequests, setFriendRequests] = useState([]);
  const [friendships, setFriendships] = useState([]);
  const [friendRequestsSyncError, setFriendRequestsSyncError] = useState('');
  const [friendshipsSyncError, setFriendshipsSyncError] = useState('');
  const [friendsInitialLoading, setFriendsInitialLoading] = useState(false);
  const [selectedFriendUids, setSelectedFriendUids] = useState([]);

  const [refreshingFriends, setRefreshingFriends] = useState(false);
  const [refreshingRequests, setRefreshingRequests] = useState(false);
  const [refreshingSessions, setRefreshingSessions] = useState(false);
  const [lastFriendsUpdatedAt, setLastFriendsUpdatedAt] = useState(0);
  const [lastRequestsUpdatedAt, setLastRequestsUpdatedAt] = useState(0);
  const [lastSessionsUpdatedAt, setLastSessionsUpdatedAt] = useState(0);
  const [listenerGeneration, setListenerGeneration] = useState(0);

  const [touchSessions, setTouchSessions] = useState([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [confirmedNativeSessionId, setConfirmedNativeSessionId] = useState('');
  const [sessionSyncError, setSessionSyncError] = useState('');
  const [sessionConnecting, setSessionConnecting] = useState(false);
  const [appState, setAppState] = useState(AppState.currentState || 'active');
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(null);

  const refreshFriendsInFlightRef = useRef(false);
  const refreshRequestsInFlightRef = useRef(false);
  const refreshSessionsInFlightRef = useRef(false);
  const startSessionInFlightRef = useRef(false);
  const startSessionTokenRef = useRef(null);
  const startSessionAbortRef = useRef(null);
  const authGenerationRef = useRef(0);
  const currentAuthUidRef = useRef(null);
  const clockCalibrationInFlightRef = useRef(false);
  const lastClockCalibrationAttemptRef = useRef(0);
  const activeReceiverVibKeyRef = useRef(null);
  const prevIncomingSessionIdRef = useRef(null);
  const nativeStartTriggeredKeyRef = useRef(null);
  const ackSentSessionRef = useRef('');
  const incomingSessionRef = useRef(null);
  const outgoingSessionRef = useRef(null);

  const [privacyMode, setPrivacyMode] = useState('all');
  const [notificationPrefs, setNotificationPrefs] = useState({
    customMessage: 'You received a touch!',
    soundEnabled: true,
    previewEnabled: true,
    vibrationEnabled: true,
    lockScreenVisibility: 'public',
  });

  const activeTheme = THEMES[themeId] || THEMES.ocean;
  const currentRoute =
    routeStack.length > 0 ? routeStack[routeStack.length - 1] : null;

  const loadUserProfile = useCallback(async (uid) => {
    if (!uid) return;
    setProfileLoading(true);
    setProfileError('');
    try {
      const profile = await fetchUserProfile(uid);
      setUserProfile(profile);
    } catch (error) {
      setProfileError(mapJoDeIdError(error));
    } finally {
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToAuthState((firebaseUser) => {
      const prevUid = currentAuthUidRef.current;
      const nextUid = firebaseUser?.uid || null;
      if (prevUid !== nextUid) {
        currentAuthUidRef.current = nextUid;
        invalidateRequestLifecycle({
          generationRef: authGenerationRef,
          inFlightRef: startSessionInFlightRef,
          activeTokenRef: startSessionTokenRef,
          abortControllerRef: startSessionAbortRef,
        });
        setSessionConnecting(false);
        setSessionSyncError('');
        setSessionsLoaded(false);
        setConfirmedNativeSessionId('');
        prevIncomingSessionIdRef.current = null;
        nativeStartTriggeredKeyRef.current = null;
      }
      if (!firebaseUser) {
        if (prevUid) {
          stopContinuousVibration();
          unregisterDeviceOnSignOut({ firebaseUser: null }).catch(() => {});
        }
        signupInFlightRef.current = false;
        pendingSignupRef.current = { fullName: '', desiredJoDeId: '' };
        setSignupInFlight(false);
        setRouteStack([]);
        setActiveTab('touch');
        setAuthScreen('login');
        setUser(null);
        setUserProfile(null);
        setProfileError('');
        setPendingSetupId('');
        setPendingFullName('');
        setProfileLoading(false);
        setServerClockOffsetMs(null);
      } else {
        const preservedName =
          firebaseUser.displayName || pendingSignupRef.current.fullName || '';
        setUser({
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          displayName: preservedName,
        });
      }
      setAuthChecking(false);
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!user?.uid || signupInFlight) return;
    loadUserProfile(user.uid);
  }, [user?.uid, signupInFlight, loadUserProfile]);

  useEffect(() => {
    if (!user?.uid || !userProfile?.joDeId || signupInFlight) {
      setFriendRequests([]);
      setFriendships([]);
      setFriendRequestsSyncError('');
      setFriendshipsSyncError('');
      setFriendsInitialLoading(false);
      setSelectedFriendUids([]);
      return undefined;
    }

    setFriendsInitialLoading(true);
    let requestsSettled = false;
    let friendshipsSettled = false;
    const markSettled = () => {
      if (requestsSettled && friendshipsSettled) {
        setFriendsInitialLoading(false);
      }
    };

    const unsubRequests = subscribeToFriendRequests(
      user.uid,
      (items) => {
        requestsSettled = true;
        setFriendRequests(items);
        setFriendRequestsSyncError('');
        setLastRequestsUpdatedAt(Date.now());
        markSettled();
      },
      (error) => {
        requestsSettled = true;
        setFriendRequestsSyncError(mapFriendError(error));
        markSettled();
      }
    );

    const unsubFriendships = subscribeToFriendships(
      user.uid,
      (items) => {
        friendshipsSettled = true;
        setFriendships(items);
        setFriendshipsSyncError('');
        setLastFriendsUpdatedAt(Date.now());
        markSettled();
      },
      (error) => {
        friendshipsSettled = true;
        setFriendshipsSyncError(mapFriendError(error));
        markSettled();
      }
    );

    return () => {
      unsubRequests();
      unsubFriendships();
    };
  }, [user?.uid, userProfile?.joDeId, signupInFlight, listenerGeneration]);

  const friendsSyncError = friendshipsSyncError || friendRequestsSyncError;

  const { incoming: incomingRequests, sent: sentRequests } = useMemo(
    () => partitionFriendRequests(friendRequests, user?.uid),
    [friendRequests, user?.uid]
  );

  const acceptedFriends = useMemo(
    () => buildAcceptedFriendsList(friendships, user?.uid),
    [friendships, user?.uid]
  );

  useEffect(() => {
    const validSet = new Set(acceptedFriends.map((f) => f.uid));
    setSelectedFriendUids((prev) => prev.filter((uid) => validSet.has(uid)));
  }, [acceptedFriends]);

  const handleToggleFriendSelection = useCallback((friendUid, selectionMode) => {
    setSelectedFriendUids((prev) => {
      if (selectionMode === 'single') {
        return prev.length === 1 && prev[0] === friendUid ? [] : [friendUid];
      }
      if (prev.includes(friendUid)) {
        return prev.filter((uid) => uid !== friendUid);
      }
      if (prev.length >= MAX_SESSION_RECIPIENTS) {
        return prev;
      }
      return [...prev, friendUid];
    });
  }, []);

  const selectedFriends = useMemo(() => {
    const selectedSet = new Set(selectedFriendUids);
    return acceptedFriends.filter((f) => selectedSet.has(f.uid));
  }, [acceptedFriends, selectedFriendUids]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setAppState(nextState);
    });
    return () => sub.remove();
  }, []);

  // Single deduplicated real-time listener for all touchSessions involving current user
  useEffect(() => {
    if (!user?.uid || !userProfile?.joDeId || signupInFlight) {
      setTouchSessions([]);
      setSessionsLoaded(false);
      setConfirmedNativeSessionId('');
      setSessionSyncError('');
      setSessionConnecting(false);
      if (activeReceiverVibKeyRef.current !== null) {
        stopContinuousVibration();
        activeReceiverVibKeyRef.current = null;
      }
      prevIncomingSessionIdRef.current = null;
      nativeStartTriggeredKeyRef.current = null;
      ackSentSessionRef.current = '';
      return undefined;
    }

    const unsubSessions = subscribeToTouchSessions(
      user.uid,
      (items) => {
        setTouchSessions(items);
        setSessionsLoaded(true);
        setSessionSyncError('');
        setLastSessionsUpdatedAt(Date.now());
      },
      (error) => {
        setSessionsLoaded(true);
        setSessionSyncError(mapSessionError(error));
      }
    );

    return () => {
      unsubSessions();
    };
  }, [user?.uid, userProfile?.joDeId, signupInFlight, listenerGeneration]);

  // Calibrate server-to-device clock offset lazily if a non-ended session looks stale
  // under an uncalibrated local clock, preventing false drops when the device clock is ahead.
  useEffect(() => {
    if (
      !user?.uid ||
      !userProfile?.joDeId ||
      !userProfile?.displayName ||
      signupInFlight ||
      appState !== 'active'
    ) {
      return undefined;
    }

    const nowMs = Date.now();
    if (
      !needsServerClockCalibration(
        touchSessions,
        user.uid,
        nowMs,
        serverClockOffsetMs
      )
    ) {
      return undefined;
    }

    if (
      clockCalibrationInFlightRef.current ||
      nowMs - lastClockCalibrationAttemptRef.current < 15000
    ) {
      return undefined;
    }

    let cancelled = false;
    clockCalibrationInFlightRef.current = true;
    lastClockCalibrationAttemptRef.current = nowMs;

    measureServerClockOffset(user, userProfile.displayName)
      .then((offsetMs) => {
        if (!cancelled && typeof offsetMs === 'number') {
          setServerClockOffsetMs(offsetMs);
        }
      })
      .catch(() => {})
      .finally(() => {
        clockCalibrationInFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [
    touchSessions,
    user?.uid,
    userProfile?.joDeId,
    userProfile?.displayName,
    signupInFlight,
    appState,
    serverClockOffsetMs,
  ]);

  const effectiveClockOffsetMs =
    typeof serverClockOffsetMs === 'number' ? serverClockOffsetMs : 0;

  const { outgoingSession, incomingSession, lastEndedOutgoing } = useMemo(
    () =>
      selectRelevantTouchSessions(touchSessions, user?.uid, Date.now(), {
        clockOffsetMs: effectiveClockOffsetMs,
      }),
    [touchSessions, user?.uid, effectiveClockOffsetMs]
  );

  outgoingSessionRef.current = outgoingSession;
  incomingSessionRef.current = incomingSession;

  // Register FCM token, handle token rotation, and sync preferences to native Kotlin storage
  useEffect(() => {
    if (!user?.uid || !userProfile?.joDeId || signupInFlight) {
      return undefined;
    }

    let cancelled = false;
    const workerBaseUrl = getWorkerBaseUrl();

    (async () => {
      if (hasNativePushModule()) {
        await requestNotificationPermission();
        if (!cancelled && auth.currentUser?.uid === user.uid) {
          await registerCurrentDeviceForPush({
            firebaseUser: auth.currentUser,
            workerBaseUrl,
          });
        }
      }
    })();

    const unsubNative = subscribeToNativePushEvents({
      onTokenRefresh: (newToken) => {
        if (!cancelled && auth.currentUser?.uid === user.uid && newToken) {
          registerCurrentDeviceForPush({
            firebaseUser: auth.currentUser,
            overrideToken: newToken,
            workerBaseUrl,
          }).catch(() => {});
        }
      },
      onNativeSessionChanged: (evt) => {
        if (cancelled || !evt?.sessionId) return;
        if (evt.status === 'active' && evt.vibratingConfirmed === true) {
          setConfirmedNativeSessionId(evt.sessionId);
        } else if (
          evt.status === 'ended' ||
          evt.status === 'verify_denied' ||
          evt.status === 'verify_failed' ||
          evt.status === 'active_muted' ||
          evt.status === 'no_vibrator'
        ) {
          setConfirmedNativeSessionId((prev) =>
            prev === evt.sessionId ? '' : prev
          );
          if (evt.status === 'ended' || evt.status === 'verify_failed') {
            nativeStartTriggeredKeyRef.current = null;
          }
          if (evt.status === 'verify_failed') {
            setSessionSyncError(
              'Unable to verify incoming touch with server. Check your connection.'
            );
          }
        }
        fetchTouchSessionsSnapshot(user.uid)
          .then((items) => {
            if (!cancelled) {
              setTouchSessions(items);
              setSessionsLoaded(true);
              setLastSessionsUpdatedAt(Date.now());
            }
          })
          .catch(() => {});
      },
    });

    return () => {
      cancelled = true;
      unsubNative();
    };
  }, [user?.uid, userProfile?.joDeId, signupInFlight]);

  useEffect(() => {
    syncNativeNotificationPreferences(
      notificationPrefs,
      effectiveClockOffsetMs
    ).catch(() => {});
  }, [notificationPrefs, effectiveClockOffsetMs]);

  // RECEIVER-ONLY VIBRATION ENGINE: Never triggers for outgoing (sender) sessions
  useEffect(() => {
    const isForeground = appState === 'active';
    const nativeOwnsRemoteVibration =
      hasNativePushModule() && isWorkerPushConfigured();
    const pendingCalibration = needsServerClockCalibration(
      touchSessions,
      user?.uid,
      Date.now(),
      serverClockOffsetMs
    );

    const shouldVibrateInJs =
      !nativeOwnsRemoteVibration &&
      Boolean(incomingSession) &&
      !isRemoteSessionStale(
        incomingSession,
        Date.now(),
        SESSION_SAFETY_TIMEOUT_MS,
        effectiveClockOffsetMs
      ) &&
      isForeground &&
      notificationPrefs.vibrationEnabled !== false;

    if (!shouldVibrateInJs) {
      if (activeReceiverVibKeyRef.current !== null) {
        stopContinuousVibration();
        activeReceiverVibKeyRef.current = null;
      }
    } else {
      const nextKey = getReceiverVibrationKey(incomingSession);
      if (nextKey && activeReceiverVibKeyRef.current !== nextKey) {
        const rhythmOption =
          CONTINUOUS_PATTERNS.find((p) => p.id === incomingSession.rhythmId) ||
          CONTINUOUS_PATTERNS[0];
        const vibResult = startContinuousVibration(
          rhythmOption,
          incomingSession.intensityId || 'medium'
        );
        if (vibResult.ok) {
          activeReceiverVibKeyRef.current = nextKey;
        } else {
          setSessionSyncError(vibResult.message);
        }
      }
    }

    if (!incomingSession) {
      ackSentSessionRef.current = '';
      nativeStartTriggeredKeyRef.current = null;
      const stopSid = decideNativeStopSessionId({
        incomingSession,
        prevIncomingSessionId: prevIncomingSessionIdRef.current,
        sessionsLoaded,
        touchSessions,
        needsClockCalibration: pendingCalibration,
      });
      if (stopSid) {
        prevIncomingSessionIdRef.current = null;
        setConfirmedNativeSessionId('');
        if (nativeOwnsRemoteVibration) {
          stopRemoteNativeVibration(stopSid).catch(() => {});
        }
      }
      return;
    }

    prevIncomingSessionIdRef.current = incomingSession.sessionId;

    if (nativeOwnsRemoteVibration) {
      // Check if native service already confirmed vibration while locked/backgrounded
      if (confirmedNativeSessionId !== incomingSession.sessionId) {
        getActiveNativeSession().then((activeNative) => {
          if (
            activeNative?.sessionId === incomingSession.sessionId &&
            activeNative?.vibratingConfirmed === true
          ) {
            setConfirmedNativeSessionId(incomingSession.sessionId);
          }
        });
      }

      // Trigger native verification & vibration when open or opened from fallback notification
      const fgStart = shouldTriggerNativeForegroundStart({
        incomingSession,
        nativeOwnsRemoteVibration,
        appState,
        lastTriggeredKey: nativeStartTriggeredKeyRef.current,
      });
      if (fgStart.shouldStart && fgStart.targetKey) {
        nativeStartTriggeredKeyRef.current = fgStart.targetKey;
        startRemoteNativeVibration(incomingSession.sessionId).then((res) => {
          if (!res?.started && nativeStartTriggeredKeyRef.current === fgStart.targetKey) {
            nativeStartTriggeredKeyRef.current = null;
          }
        });
      }
    }

    const ackAllowed = canAcknowledgeIncomingVibration({
      incomingSession,
      nativeOwnsRemoteVibration,
      confirmedNativeSessionId,
      jsVibratingKey: activeReceiverVibKeyRef.current,
      vibrationEnabled: notificationPrefs.vibrationEnabled !== false,
    });

    if (
      ackAllowed &&
      incomingSession.sessionId &&
      ackSentSessionRef.current !== incomingSession.sessionId &&
      user?.uid
    ) {
      ackSentSessionRef.current = incomingSession.sessionId;
      acknowledgeRemoteWaveSession({
        sessionId: incomingSession.sessionId,
        receiverUid: user.uid,
      }).catch(() => {});
    }
  }, [
    incomingSession,
    sessionsLoaded,
    touchSessions,
    confirmedNativeSessionId,
    appState,
    notificationPrefs.vibrationEnabled,
    user?.uid,
    effectiveClockOffsetMs,
    serverClockOffsetMs,
  ]);

  // Cleanup any receiver vibration and pending session requests on root unmount
  useEffect(() => {
    return () => {
      invalidateRequestLifecycle({
        generationRef: authGenerationRef,
        inFlightRef: startSessionInFlightRef,
        activeTokenRef: startSessionTokenRef,
        abortControllerRef: startSessionAbortRef,
      });
      if (activeReceiverVibKeyRef.current !== null) {
        stopContinuousVibration();
        activeReceiverVibKeyRef.current = null;
      }
    };
  }, []);

  // Safety timeout for active/waiting sessions so no remote session remains open indefinitely
  useEffect(() => {
    const targetSession = outgoingSession || incomingSession;
    if (!targetSession?.sessionId || !user?.uid) return undefined;

    const actorRole =
      targetSession.senderUid === user.uid ? 'timeout' : 'timeout';
    const timer = setTimeout(() => {
      if (incomingSessionRef.current?.sessionId === targetSession.sessionId) {
        stopContinuousVibration();
        activeReceiverVibKeyRef.current = null;
      }
      stopRemoteWaveSession({
        sessionId: targetSession.sessionId,
        actorUid: user.uid,
        stoppedByRole: actorRole,
      }).catch(() => {});
    }, SESSION_SAFETY_TIMEOUT_MS);

    return () => clearTimeout(timer);
  }, [outgoingSession?.sessionId, incomingSession?.sessionId, user?.uid]);

  // MANUAL SERVER REFRESH HANDLERS (re-fetch Firestore + revive errored listeners)
  const handleRefreshFriends = useCallback(async () => {
    if (!user?.uid || refreshFriendsInFlightRef.current) {
      return { ok: false, skipped: true };
    }
    refreshFriendsInFlightRef.current = true;
    setRefreshingFriends(true);
    try {
      const freshFriendships = await fetchFriendshipsSnapshot(user.uid);
      setFriendships(freshFriendships);
      setFriendshipsSyncError('');
      setLastFriendsUpdatedAt(Date.now());
      if (friendshipsSyncError) {
        setListenerGeneration((n) => n + 1);
      }
      return { ok: true, count: freshFriendships.length };
    } catch (error) {
      const msg = mapFriendError(error);
      setFriendshipsSyncError(msg);
      return { ok: false, message: msg };
    } finally {
      refreshFriendsInFlightRef.current = false;
      setRefreshingFriends(false);
    }
  }, [user?.uid, friendshipsSyncError]);

  const handleRefreshRequests = useCallback(async () => {
    if (!user?.uid || refreshRequestsInFlightRef.current) {
      return { ok: false, skipped: true };
    }
    refreshRequestsInFlightRef.current = true;
    setRefreshingRequests(true);
    try {
      const [freshRequests, freshFriendships] = await Promise.all([
        fetchFriendRequestsSnapshot(user.uid),
        fetchFriendshipsSnapshot(user.uid),
      ]);
      setFriendRequests(freshRequests);
      setFriendships(freshFriendships);
      setFriendRequestsSyncError('');
      setFriendshipsSyncError('');
      const now = Date.now();
      setLastRequestsUpdatedAt(now);
      setLastFriendsUpdatedAt(now);
      if (friendRequestsSyncError || friendshipsSyncError) {
        setListenerGeneration((n) => n + 1);
      }
      return { ok: true };
    } catch (error) {
      const msg = mapFriendError(error);
      setFriendRequestsSyncError(msg);
      return { ok: false, message: msg };
    } finally {
      refreshRequestsInFlightRef.current = false;
      setRefreshingRequests(false);
    }
  }, [user?.uid, friendRequestsSyncError, friendshipsSyncError]);

  const handleRefreshSessions = useCallback(async () => {
    if (!user?.uid || refreshSessionsInFlightRef.current) {
      return { ok: false, skipped: true };
    }
    refreshSessionsInFlightRef.current = true;
    setRefreshingSessions(true);
    try {
      const [freshSessions, freshFriendships] = await Promise.all([
        fetchTouchSessionsSnapshot(user.uid),
        fetchFriendshipsSnapshot(user.uid),
      ]);
      setTouchSessions(freshSessions);
      setFriendships(freshFriendships);
      setSessionSyncError('');
      setFriendshipsSyncError('');
      const now = Date.now();
      setLastSessionsUpdatedAt(now);
      setLastFriendsUpdatedAt(now);
      if (sessionSyncError || friendshipsSyncError) {
        setListenerGeneration((n) => n + 1);
      }
      return { ok: true };
    } catch (error) {
      const msg = mapSessionError(error);
      setSessionSyncError(msg);
      return { ok: false, message: msg };
    } finally {
      refreshSessionsInFlightRef.current = false;
      setRefreshingSessions(false);
    }
  }, [user?.uid, sessionSyncError, friendshipsSyncError]);

  // SENDER ACTIONS: Strictly remote Firestore commands; NEVER vibrate locally
  const handleStartRemoteSession = useCallback(
    async ({
      rhythmId = 'steady',
      intensityId = 'medium',
      senderIdentityVisible = true,
    }) => {
      return runWithInFlightMutex(
        startSessionInFlightRef,
        async ({ signal, isCurrent }) => {
          if (!isCurrent() || !user?.uid) {
            return { ok: false, message: 'Sign in required.' };
          }

          const conflictCheck = canStartNewOutgoingSession({
            outgoingSession: outgoingSessionRef.current,
            incomingSession: incomingSessionRef.current,
            clockOffsetMs: effectiveClockOffsetMs,
          });
          if (!conflictCheck.allowed) {
            return { ok: false, message: conflictCheck.reason };
          }

          if (selectedFriendUids.length === 0) {
            return {
              ok: false,
              message:
                'Select at least 1 accepted friend before pressing IRRITATE.',
            };
          }

          setSessionSyncError('');
          setSessionConnecting(true);
          try {
            const created = await createRemoteWaveSession({
              senderUid: user.uid,
              senderDisplayName:
                userProfile?.displayName || user?.displayName || 'JoDe Friend',
              senderIdentityVisible,
              customMessage: notificationPrefs.customMessage,
              receiverUids: selectedFriendUids,
              rhythmId,
              intensityId,
              signal,
            });
            if (!isCurrent()) {
              return { ok: false, skipped: true };
            }
            return { ok: true, session: created };
          } catch (error) {
            if (!isCurrent()) {
              return { ok: false, skipped: true };
            }
            const msg = mapSessionError(error);
            setSessionSyncError(msg);
            return { ok: false, message: msg };
          } finally {
            if (isCurrent()) {
              setSessionConnecting(false);
            }
          }
        },
        {
          generationRef: authGenerationRef,
          activeTokenRef: startSessionTokenRef,
          abortControllerRef: startSessionAbortRef,
        }
      );
    },
    [
      user?.uid,
      user?.displayName,
      userProfile?.displayName,
      selectedFriendUids,
      notificationPrefs.customMessage,
      effectiveClockOffsetMs,
    ]
  );

  const handleUpdateRemoteRhythm = useCallback(
    async ({ rhythmId, intensityId }) => {
      const current = outgoingSessionRef.current;
      if (!current?.sessionId || !user?.uid) return { ok: false };
      setSessionSyncError('');
      try {
        await updateRemoteWaveRhythm({
          sessionId: current.sessionId,
          senderUid: user.uid,
          rhythmId,
          intensityId,
        });
        return { ok: true };
      } catch (error) {
        const msg = mapSessionError(error);
        setSessionSyncError(msg);
        return { ok: false, message: msg };
      }
    },
    [user?.uid]
  );

  const handleStopOutgoingSession = useCallback(
    async (stoppedByRole = 'sender') => {
      const current = outgoingSessionRef.current;
      if (!current?.sessionId || !user?.uid) return { ok: true };
      setSessionSyncError('');
      try {
        await stopRemoteWaveSession({
          sessionId: current.sessionId,
          actorUid: user.uid,
          stoppedByRole,
        });
        return { ok: true };
      } catch (error) {
        const msg = mapSessionError(error);
        setSessionSyncError(msg);
        return { ok: false, message: msg };
      }
    },
    [user?.uid]
  );

  const handleStopIncomingSession = useCallback(
    async (stoppedByRole = 'receiver') => {
      stopContinuousVibration();
      activeReceiverVibKeyRef.current = null;
      const current = incomingSessionRef.current;
      nativeStartTriggeredKeyRef.current = null;
      setConfirmedNativeSessionId('');
      if (current?.sessionId) {
        stopRemoteNativeVibration(current.sessionId).catch(() => {});
      }
      if (!current?.sessionId || !user?.uid) return { ok: true };
      try {
        await stopRemoteWaveSession({
          sessionId: current.sessionId,
          actorUid: user.uid,
          stoppedByRole,
        });
        return { ok: true };
      } catch (error) {
        const msg = mapSessionError(error);
        setSessionSyncError(msg);
        return { ok: false, message: msg };
      }
    },
    [user?.uid]
  );

  const handleBeforeSignup = useCallback(({ fullName, desiredJoDeId }) => {
    signupInFlightRef.current = true;
    pendingSignupRef.current = {
      fullName: fullName || '',
      desiredJoDeId: desiredJoDeId || '',
    };
    setSignupInFlight(true);
    setPendingFullName(fullName || '');
    setPendingSetupId(desiredJoDeId || '');
  }, []);

  const handleAccountCreated = useCallback(
    (createdUser, desiredJoDeId = '', fullName = '') => {
      signupInFlightRef.current = false;
      setSignupInFlight(false);
      if (!createdUser) return;

      const finalName =
        String(fullName || '').trim() ||
        String(createdUser.displayName || '').trim() ||
        pendingSignupRef.current.fullName;
      const finalId =
        desiredJoDeId || pendingSignupRef.current.desiredJoDeId || '';

      setPendingFullName(finalName);
      setPendingSetupId(finalId);
      setUserProfile(null);
      setUser({
        uid: createdUser.uid,
        email: createdUser.email,
        displayName: finalName,
      });
    },
    []
  );

  const handleSignupFailed = useCallback(() => {
    signupInFlightRef.current = false;
    pendingSignupRef.current = { fullName: '', desiredJoDeId: '' };
    setSignupInFlight(false);
    setPendingFullName('');
    setPendingSetupId('');
  }, []);

  const handleJoDeIdUpdated = useCallback((updatedProfile) => {
    pendingSignupRef.current = { fullName: '', desiredJoDeId: '' };
    setUserProfile(updatedProfile);
    setPendingSetupId('');
    setPendingFullName('');
  }, []);

  const performSignOut = useCallback(async () => {
    stopContinuousVibration();
    try {
      await unregisterDeviceOnSignOut({
        firebaseUser: auth.currentUser,
        workerBaseUrl: getWorkerBaseUrl(),
      });
      await signOutCurrentUser();
    } catch (error) {
      if (Platform.OS !== 'web') {
        Alert.alert(
          'Sign Out Failed',
          error?.message || 'Unable to sign out right now. Please try again.'
        );
      }
    }
  }, []);

  const handleRequestSignOut = useCallback(() => {
    if (Platform.OS === 'web') {
      performSignOut();
      return;
    }

    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out of JoDe?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign Out', style: 'destructive', onPress: performSignOut },
      ]
    );
  }, [performSignOut]);

  const pushRoute = useCallback((name, params = {}) => {
    if (activeReceiverVibKeyRef.current === null) {
      stopContinuousVibration();
    }
    setRouteStack((prev) => [...prev, { name, params }]);
  }, []);

  const popRoute = useCallback(() => {
    if (activeReceiverVibKeyRef.current === null) {
      stopContinuousVibration();
    }
    setRouteStack((prev) => prev.slice(0, -1));
  }, []);

  const handleSelectTab = useCallback((tabId) => {
    if (activeReceiverVibKeyRef.current === null) {
      stopContinuousVibration();
    }
    setRouteStack([]);
    setActiveTab(tabId);
  }, []);

  const updateNotificationPrefs = useCallback((patch) => {
    setNotificationPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (!user || signupInFlight) {
          if (authScreen === 'signup' && !signupInFlight) {
            setAuthScreen('login');
            return true;
          }
          return false;
        }
        if (!userProfile?.joDeId) {
          return false;
        }
        if (routeStack.length > 0) {
          popRoute();
          return true;
        }
        if (activeTab !== 'touch') {
          handleSelectTab('touch');
          return true;
        }
        return false;
      }
    );

    return () => subscription.remove();
  }, [
    user,
    signupInFlight,
    userProfile?.joDeId,
    authScreen,
    routeStack.length,
    activeTab,
    popRoute,
    handleSelectTab,
  ]);

  const renderSubScreen = () => {
    switch (currentRoute.name) {
      case 'addFriends':
        return (
          <AddFriendsScreen
            themeId={themeId}
            currentUserUid={user?.uid}
            currentUserProfile={userProfile}
            joDeId={userProfile?.joDeId}
            friendRequests={friendRequests}
            friendships={friendships}
            refreshing={refreshingRequests}
            lastUpdatedAt={lastRequestsUpdatedAt}
            onRefresh={handleRefreshRequests}
            onBack={popRoute}
          />
        );

      case 'recipientSelection':
        return (
          <RecipientSelectionScreen
            themeId={themeId}
            friends={acceptedFriends}
            selectedFriendUids={selectedFriendUids}
            loading={friendsInitialLoading}
            refreshing={refreshingFriends}
            syncError={friendshipsSyncError}
            lastUpdatedAt={lastFriendsUpdatedAt}
            onRefresh={handleRefreshFriends}
            onToggleFriendSelection={handleToggleFriendSelection}
            onClearSelection={() => setSelectedFriendUids([])}
            onBack={popRoute}
            onOpenAddFriends={() => pushRoute('addFriends')}
            onContinueToSendTouch={() => pushRoute('sendTouch')}
          />
        );

      case 'sendTouch':
        return (
          <SendTouchScreen
            themeId={themeId}
            selectedFriends={selectedFriends}
            customMessage={notificationPrefs.customMessage}
            initialRhythmId={currentRoute.params?.rhythmId}
            outgoingSession={outgoingSession}
            lastEndedOutgoing={lastEndedOutgoing}
            incomingSession={incomingSession}
            isConnecting={sessionConnecting}
            sessionSyncError={sessionSyncError}
            refreshing={refreshingSessions}
            lastUpdatedAt={lastSessionsUpdatedAt}
            onRefresh={handleRefreshSessions}
            vibrationEnabled={notificationPrefs.vibrationEnabled}
            onStartRemoteSession={handleStartRemoteSession}
            onUpdateRemoteRhythm={handleUpdateRemoteRhythm}
            onStopOutgoingSession={handleStopOutgoingSession}
            onStopIncomingSession={handleStopIncomingSession}
            onBack={popRoute}
            onOpenRecipients={() => pushRoute('recipientSelection')}
            onOpenNotifications={() => pushRoute('notifications')}
          />
        );

      case 'editJoDeId':
        return (
          <JoDeIdScreen
            themeId={themeId}
            mode="edit"
            user={user}
            userProfile={userProfile}
            onComplete={(updated) => {
              handleJoDeIdUpdated(updated);
              popRoute();
            }}
            onBack={popRoute}
          />
        );

      case 'settings':
        return (
          <SettingsScreen
            themeId={themeId}
            user={user}
            privacyMode={privacyMode}
            notificationPrefs={notificationPrefs}
            onBack={popRoute}
            onOpenThemeSelection={() => pushRoute('themeSelection')}
            onOpenTouchStudio={() => handleSelectTab('touch')}
            onOpenPrivacy={() => pushRoute('privacy')}
            onOpenNotifications={() => pushRoute('notifications')}
            onSignOut={handleRequestSignOut}
          />
        );

      case 'notifications':
        return (
          <NotificationCustomizationScreen
            themeId={themeId}
            notificationPrefs={notificationPrefs}
            onUpdatePrefs={updateNotificationPrefs}
            onBack={popRoute}
          />
        );

      case 'privacy':
        return (
          <PrivacySettingsScreen
            themeId={themeId}
            privacyMode={privacyMode}
            onSelectPrivacyMode={setPrivacyMode}
            onBack={popRoute}
            onOpenAddFriends={() => pushRoute('addFriends')}
          />
        );

      case 'themeSelection':
        return (
          <ThemeSelectionScreen
            themeId={themeId}
            onSelectTheme={setThemeId}
            onBack={popRoute}
          />
        );

      default:
        return null;
    }
  };

  const renderTabScreen = () => {
    switch (activeTab) {
      case 'friends':
        return (
          <FriendsScreen
            themeId={themeId}
            currentUid={user?.uid}
            friends={acceptedFriends}
            loading={friendsInitialLoading}
            refreshing={refreshingFriends}
            lastUpdatedAt={lastFriendsUpdatedAt}
            onRefresh={handleRefreshFriends}
            syncError={friendshipsSyncError}
            selectedFriendUids={selectedFriendUids}
            onToggleFriendSelection={handleToggleFriendSelection}
            onOpenAddFriends={() => pushRoute('addFriends')}
            onOpenRecipientSelection={() => pushRoute('recipientSelection')}
          />
        );

      case 'requests':
        return (
          <RequestsScreen
            themeId={themeId}
            currentUid={user?.uid}
            incomingRequests={incomingRequests}
            sentRequests={sentRequests}
            loading={friendsInitialLoading}
            refreshing={refreshingRequests}
            lastUpdatedAt={lastRequestsUpdatedAt}
            onRefresh={handleRefreshRequests}
            syncError={friendsSyncError}
            onOpenAddFriends={() => pushRoute('addFriends')}
          />
        );

      case 'profile':
        return (
          <ProfileScreen
            themeId={themeId}
            user={user}
            userProfile={userProfile}
            privacyMode={privacyMode}
            customMessage={notificationPrefs.customMessage}
            onOpenEditJoDeId={() => pushRoute('editJoDeId')}
            onOpenThemeSelection={() => pushRoute('themeSelection')}
            onOpenNotifications={() => pushRoute('notifications')}
            onOpenPrivacy={() => pushRoute('privacy')}
            onOpenSettings={() => pushRoute('settings')}
            onSignOut={handleRequestSignOut}
          />
        );

      case 'touch':
      default:
        return (
          <HomeScreen
            themeId={themeId}
            selectedFriends={selectedFriends}
            outgoingSession={outgoingSession}
            lastEndedOutgoing={lastEndedOutgoing}
            isConnecting={sessionConnecting}
            refreshing={refreshingSessions}
            onRefresh={handleRefreshSessions}
            sessionSyncError={sessionSyncError}
            onStartRemoteSession={handleStartRemoteSession}
            onUpdateRemoteRhythm={handleUpdateRemoteRhythm}
            onStopOutgoingSession={handleStopOutgoingSession}
            onOpenProfile={() => handleSelectTab('profile')}
            onOpenRecipients={() => pushRoute('recipientSelection')}
            onOpenSendTouch={(params) => pushRoute('sendTouch', params)}
          />
        );
    }
  };

  if (authChecking) {
    return (
      <View style={[styles.container, { backgroundColor: activeTheme.bgBase }]}>
        <StatusBar style={activeTheme.statusBarStyle} />
        <AuthLoadingScreen themeId={themeId} />
      </View>
    );
  }

  if (!user || signupInFlight) {
    return (
      <View style={[styles.container, { backgroundColor: activeTheme.bgBase }]}>
        <StatusBar style={activeTheme.statusBarStyle} />
        {authScreen === 'signup' ? (
          <SignupScreen
            themeId={themeId}
            onNavigateToLogin={() => setAuthScreen('login')}
            onBeforeSignup={handleBeforeSignup}
            onAccountCreated={handleAccountCreated}
            onSignupFailed={handleSignupFailed}
          />
        ) : (
          <LoginScreen
            themeId={themeId}
            onCycleTheme={setThemeId}
            onNavigateToSignup={() => setAuthScreen('signup')}
          />
        )}
      </View>
    );
  }

  if (profileLoading || profileError) {
    return (
      <View style={[styles.container, { backgroundColor: activeTheme.bgBase }]}>
        <StatusBar style={activeTheme.statusBarStyle} />
        <AuthLoadingScreen
          themeId={themeId}
          errorMessage={profileError}
          onRetry={() => loadUserProfile(user.uid)}
          onSignOut={handleRequestSignOut}
        />
      </View>
    );
  }

  if (!userProfile?.joDeId) {
    return (
      <View style={[styles.container, { backgroundColor: activeTheme.bgBase }]}>
        <StatusBar style={activeTheme.statusBarStyle} />
        <JoDeIdScreen
          themeId={themeId}
          mode="setup"
          user={user}
          userProfile={userProfile}
          initialId={pendingSetupId}
          fallbackDisplayName={pendingFullName}
          onComplete={handleJoDeIdUpdated}
          onSignOut={handleRequestSignOut}
        />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: activeTheme.bgBase }]}>
      <StatusBar style={activeTheme.statusBarStyle} />
      <View style={styles.screenArea}>
        {currentRoute ? renderSubScreen() : renderTabScreen()}
      </View>
      {incomingSession ? (
        <IncomingWaveBanner
          theme={activeTheme}
          session={incomingSession}
          vibrationPausedReason={
            notificationPrefs.vibrationEnabled === false
              ? 'Vibration disabled in settings'
              : ''
          }
          onStop={() => handleStopIncomingSession('receiver')}
        />
      ) : null}
      {!currentRoute ? (
        <BottomTabBar
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
          theme={activeTheme}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  screenArea: {
    flex: 1,
  },
});
