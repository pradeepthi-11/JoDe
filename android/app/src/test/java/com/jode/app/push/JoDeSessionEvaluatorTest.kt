package com.jode.app.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JoDeSessionEvaluatorTest {
    private val senderUid = "uid-alice"
    private val receiverUid = "uid-bob"
    private val baseNowMs = 1_765_900_000_000L

    private fun basePayloadMap(
        type: String = "SESSION_START",
        sessionId: String = "sess_alice_1001",
        version: Long = 100L,
        rhythmId: String = "steady",
        intensityId: String = "medium",
        createdAtMs: Long = baseNowMs,
        expiresAtMs: Long = baseNowMs + 120_000L,
        senderVisible: Boolean = true,
    ): Map<String, String> = mapOf(
        "type" to type,
        "sessionId" to sessionId,
        "sessionVersion" to version.toString(),
        "senderUidHash" to JoDeSessionEvaluator.sha256Hex(senderUid),
        "senderIdentityVisible" to if (senderVisible) "true" else "false",
        "senderDisplayName" to if (senderVisible) "Alice" else "Private Touch",
        "customMessage" to "Thinking of you",
        "rhythmId" to rhythmId,
        "intensityId" to intensityId,
        "createdAtMs" to createdAtMs.toString(),
        "expiresAtMs" to expiresAtMs.toString(),
        "dispatchId" to "$sessionId:$type:$version",
    )

    @Test
    fun messageValidation_rejectsMalformedAndUnsupportedPayloads() {
        assertNull(JoDeSessionEvaluator.parsePushData(emptyMap()))
        assertNull(
            JoDeSessionEvaluator.parsePushData(
                basePayloadMap(sessionId = "../bad/path")
            )
        )
        assertNull(
            JoDeSessionEvaluator.parsePushData(
                basePayloadMap(type = "UNKNOWN_ACTION")
            )
        )
        assertNull(
            JoDeSessionEvaluator.parsePushData(
                basePayloadMap(rhythmId = "earthquake")
            )
        )

        val valid = JoDeSessionEvaluator.parsePushData(basePayloadMap(senderVisible = false))
        assertNotNull(valid)
        assertEquals("Private Touch", valid!!.senderDisplayName)
        assertFalse(valid.senderIdentityVisible)
    }

    @Test
    fun senderExclusion_neverVibratesOnSenderDevice() {
        val store = InMemorySessionStateStore()
        val payload = JoDeSessionEvaluator.parsePushData(basePayloadMap())!!

        val decision = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = payload,
            localUid = senderUid,
            nowMs = baseNowMs + 500L,
            store = store,
        )
        assertTrue(decision is EvaluatedAction.Ignore)
        assertEquals("sender-excluded", (decision as EvaluatedAction.Ignore).reason)

        // Even backend reconciliation excludes sender if uid matches senderUidHash
        val verifiedSnapshot = VerifiedSessionSnapshot(
            sessionId = payload.sessionId,
            sessionVersion = 100L,
            status = "waiting",
            rhythmId = "steady",
            intensityId = "medium",
            senderIdentityVisible = true,
            senderDisplayName = "Alice",
            senderUidHash = payload.senderUidHash,
            customMessage = "Hello",
            createdAtMs = baseNowMs,
            expiresAtMs = baseNowMs + 120_000L,
            remainingMs = 119_000L,
        )
        val verifiedDecision = JoDeSessionEvaluator.reconcileVerifiedSession(
            verified = verifiedSnapshot,
            localUid = senderUid,
            nowMs = baseNowMs + 600L,
            store = store,
            allowActivateNewSession = true,
        )
        assertTrue(verifiedDecision is EvaluatedAction.StopVibration)
        assertEquals("sender-excluded", (verifiedDecision as EvaluatedAction.StopVibration).reason)
    }

    @Test
    fun sessionExpiry_rejectsExpiredPayloadsAndClampsMax120Seconds() {
        val store = InMemorySessionStateStore()
        val payload = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(
                createdAtMs = baseNowMs,
                expiresAtMs = baseNowMs + 500_000L, // Even if payload lies about 500s
            )
        )!!

        // At +1s, remainingMs is strictly clamped to <= 120_000L
        val valid = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = payload,
            localUid = receiverUid,
            nowMs = baseNowMs + 1_000L,
            store = store,
        )
        assertTrue(valid is EvaluatedAction.VerifyAndStart)
        assertTrue((valid as EvaluatedAction.VerifyAndStart).remainingMs <= JoDeVibrationPatterns.MAX_SESSION_DURATION_MS)
        assertEquals(119_000L, valid.remainingMs)

        // At +121s (past 120_000 ms hard limit), must reject as expired
        val expired = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = payload,
            localUid = receiverUid,
            nowMs = baseNowMs + 121_000L,
            store = store,
        )
        assertTrue(expired is EvaluatedAction.Ignore)
        assertEquals("session-expired", (expired as EvaluatedAction.Ignore).reason)
    }

    @Test
    fun duplicateStart_andDelayedStartAfterStop_areRejectedSafely() {
        val store = InMemorySessionStateStore()
        val startPayload = JoDeSessionEvaluator.parsePushData(basePayloadMap(version = 200L))!!

        // Verify and activate session on receiver
        val verified = VerifiedSessionSnapshot(
            sessionId = startPayload.sessionId,
            sessionVersion = 200L,
            status = "waiting",
            rhythmId = "steady",
            intensityId = "medium",
            senderIdentityVisible = true,
            senderDisplayName = "Alice",
            senderUidHash = startPayload.senderUidHash,
            customMessage = "Hello",
            createdAtMs = baseNowMs,
            expiresAtMs = baseNowMs + 120_000L,
            remainingMs = 119_000L,
        )
        val started = JoDeSessionEvaluator.reconcileVerifiedSession(
            verified = verified,
            localUid = receiverUid,
            nowMs = baseNowMs + 1_000L,
            store = store,
            allowActivateNewSession = true,
        )
        assertTrue(started is EvaluatedAction.VerifyAndStart)

        // Duplicate START with same or lower version is ignored
        val dupStart = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = startPayload,
            localUid = receiverUid,
            nowMs = baseNowMs + 2_000L,
            store = store,
        )
        assertTrue(dupStart is EvaluatedAction.Ignore)
        assertEquals("duplicate-start", (dupStart as EvaluatedAction.Ignore).reason)

        // STOP arrives
        val stopPayload = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(type = "SESSION_STOP", version = 300L)
        )!!
        val stopDecision = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = stopPayload,
            localUid = receiverUid,
            nowMs = baseNowMs + 3_000L,
            store = store,
        )
        assertTrue(stopDecision is EvaluatedAction.StopVibration)

        // Delayed START arriving after STOP is rejected (never restarts ended session!)
        val delayedStart = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = JoDeSessionEvaluator.parsePushData(basePayloadMap(version = 400L))!!,
            localUid = receiverUid,
            nowMs = baseNowMs + 4_000L,
            store = store,
        )
        assertTrue(delayedStart is EvaluatedAction.Ignore)
        assertEquals("session-already-ended", (delayedStart as EvaluatedAction.Ignore).reason)
    }

    @Test
    fun stopBeforeStart_andRhythmOrdering_preventOutOfOrderVibration() {
        // 1. STOP arriving before START tombstones session so late START is ignored
        val store1 = InMemorySessionStateStore()
        val earlyStop = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(type = "SESSION_STOP", sessionId = "sess_race_stop", version = 10L)
        )!!
        val stopRes = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = earlyStop,
            localUid = receiverUid,
            nowMs = baseNowMs + 100L,
            store = store1,
        )
        assertTrue(stopRes is EvaluatedAction.StopVibration)

        val lateStart = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(type = "SESSION_START", sessionId = "sess_race_stop", version = 5L)
        )!!
        val lateRes = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = lateStart,
            localUid = receiverUid,
            nowMs = baseNowMs + 200L,
            store = store1,
        )
        assertTrue(lateRes is EvaluatedAction.Ignore)
        assertEquals("session-already-ended", (lateRes as EvaluatedAction.Ignore).reason)

        // 2. Rhythm update arriving before START is ignored; older version rhythm updates ignored
        val store2 = InMemorySessionStateStore()
        val earlyRhythm = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(type = "SESSION_RHYTHM_UPDATE", sessionId = "sess_rhythm_1", version = 150L, rhythmId = "rapid")
        )!!
        val beforeStart = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = earlyRhythm,
            localUid = receiverUid,
            nowMs = baseNowMs + 100L,
            store = store2,
        )
        assertTrue(beforeStart is EvaluatedAction.Ignore)
        assertEquals("rhythm-before-start", (beforeStart as EvaluatedAction.Ignore).reason)

        // Activate v=100, verify v=150 accepted, older v=120 rejected after v=150 applied
        JoDeSessionEvaluator.reconcileVerifiedSession(
            verified = VerifiedSessionSnapshot(
                sessionId = "sess_rhythm_1",
                sessionVersion = 100L,
                status = "waiting",
                rhythmId = "steady",
                intensityId = "medium",
                senderIdentityVisible = true,
                senderDisplayName = "Alice",
                senderUidHash = earlyRhythm.senderUidHash,
                customMessage = "Hello",
                createdAtMs = baseNowMs,
                expiresAtMs = baseNowMs + 120_000L,
                remainingMs = 119_000L,
            ),
            localUid = receiverUid,
            nowMs = baseNowMs + 1_000L,
            store = store2,
            allowActivateNewSession = true,
        )

        val newerRhythm = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = earlyRhythm, // v=150
            localUid = receiverUid,
            nowMs = baseNowMs + 2_000L,
            store = store2,
        )
        assertTrue(newerRhythm is EvaluatedAction.VerifyAndUpdateRhythm)

        JoDeSessionEvaluator.reconcileVerifiedSession(
            verified = VerifiedSessionSnapshot(
                sessionId = "sess_rhythm_1",
                sessionVersion = 150L,
                status = "active",
                rhythmId = "rapid",
                intensityId = "heavy",
                senderIdentityVisible = true,
                senderDisplayName = "Alice",
                senderUidHash = earlyRhythm.senderUidHash,
                customMessage = "Hello",
                createdAtMs = baseNowMs,
                expiresAtMs = baseNowMs + 120_000L,
                remainingMs = 118_000L,
            ),
            localUid = receiverUid,
            nowMs = baseNowMs + 2_000L,
            store = store2,
            allowActivateNewSession = false,
        )

        val staleRhythm = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(type = "SESSION_RHYTHM_UPDATE", sessionId = "sess_rhythm_1", version = 120L, rhythmId = "pulse")
        )!!
        val staleRes = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = staleRhythm,
            localUid = receiverUid,
            nowMs = baseNowMs + 3_000L,
            store = store2,
        )
        assertTrue(staleRes is EvaluatedAction.Ignore)
        assertEquals("stale-rhythm-version", (staleRes as EvaluatedAction.Ignore).reason)
    }

    @Test
    fun vibrationPatterns_matchConfigAndClampDurations() {
        val steady = JoDeVibrationPatterns.stepsFor("steady", "medium")
        assertEquals(listOf(PulseStep(580L, 25L)), steady)

        val doubleBeat = JoDeVibrationPatterns.stepsFor("double-beat", "heavy")
        assertEquals(2, doubleBeat.size)
        assertEquals(113L, doubleBeat[0].vibrateMs)
        assertEquals(169L, doubleBeat[1].vibrateMs)

        // Steady heavy (580 * 1.25 = 725) clamps safely to 720 ms
        val clamped = JoDeVibrationPatterns.stepsFor("steady", "heavy")
        assertEquals(720L, clamped[0].vibrateMs)
    }

    @Test
    fun pendingDuplicateStart_andActiveDuplicateStart_doNotRestartOrExtend() {
        val store = InMemorySessionStateStore()
        val firstStart = JoDeSessionEvaluator.parsePushData(basePayloadMap(version = 100L))!!

        // 1. First START sets pending state while HTTP verification is in flight
        val d1 = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = firstStart,
            localUid = receiverUid,
            nowMs = baseNowMs + 500L,
            store = store,
        )
        assertTrue(d1 is EvaluatedAction.VerifyAndStart)
        assertEquals(firstStart.sessionId, store.getPendingSession()?.sessionId)

        // 2. Concurrent/duplicate START before HTTP verify completes must be ignored
        val d2 = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = firstStart,
            localUid = receiverUid,
            nowMs = baseNowMs + 700L,
            store = store,
        )
        assertTrue(d2 is EvaluatedAction.Ignore)
        assertEquals("duplicate-start", (d2 as EvaluatedAction.Ignore).reason)

        // 3. After verify completes (note cold start took 35s so server remainingMs = 85s <= 120s)
        val verifiedSnapshot = VerifiedSessionSnapshot(
            sessionId = firstStart.sessionId,
            sessionVersion = 100L,
            status = "active",
            rhythmId = "steady",
            intensityId = "medium",
            senderIdentityVisible = true,
            senderDisplayName = "Alice",
            senderUidHash = firstStart.senderUidHash,
            customMessage = "Hello",
            createdAtMs = baseNowMs,
            expiresAtMs = baseNowMs + 120_000L,
            remainingMs = 85_000L,
        )
        val activated = JoDeSessionEvaluator.reconcileVerifiedSession(
            verified = verifiedSnapshot,
            localUid = receiverUid,
            nowMs = baseNowMs + 35_000L,
            store = store,
            allowActivateNewSession = true,
        )
        assertTrue(activated is EvaluatedAction.VerifyAndStart)
        assertEquals(85_000L, (activated as EvaluatedAction.VerifyAndStart).remainingMs)
        assertNull(store.getPendingSession())

        // 4. Reconciling duplicate active START at same version must not restart or extend
        val duplicateReconcile = JoDeSessionEvaluator.reconcileVerifiedSession(
            verified = verifiedSnapshot.copy(remainingMs = 120_000L),
            localUid = receiverUid,
            nowMs = baseNowMs + 36_000L,
            store = store,
            allowActivateNewSession = true,
        )
        assertTrue(duplicateReconcile is EvaluatedAction.Ignore)
        assertEquals("duplicate-active-start", (duplicateReconcile as EvaluatedAction.Ignore).reason)
    }

    @Test
    fun oldStop_neverStopsNewerActiveOrPendingSession() {
        val store = InMemorySessionStateStore()

        // Session A active, then superseded by Session B (pending verification)
        store.setActiveSession(
            ActiveSessionState(
                sessionId = "sess_old_a",
                sessionVersion = 10L,
                rhythmId = "steady",
                intensityId = "medium",
                senderIdentityVisible = true,
                senderDisplayName = "Alice",
                customMessage = "A",
                expiresAtMs = baseNowMs + 120_000L,
            )
        )
        store.setPendingSession(PendingSessionState(sessionId = "sess_new_b", sessionVersion = 20L))

        // STOP arrives for old Session A
        store.markSessionEnded("sess_old_a", 15L)
        assertTrue(store.isSessionEnded("sess_old_a"))
        // Pending Session B remains intact
        assertEquals("sess_new_b", store.getPendingSession()?.sessionId)

        // Foreground service must NOT tear down Session B for Session A's delayed STOP
        assertFalse(
            JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                stopSessionId = "sess_old_a",
                activeSession = store.getActiveSession(),
                pendingSession = store.getPendingSession(),
            )
        )

        // STOP for Session B itself MUST stop the service
        store.markSessionEnded("sess_new_b", 25L)
        assertTrue(
            JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                stopSessionId = "sess_new_b",
                activeSession = store.getActiveSession(),
                pendingSession = store.getPendingSession(),
            )
        )
    }

    @Test
    fun fcmLaunchStrategy_andColdStartTimeouts_areSafeForAndroid12PlusAndRender() {
        assertEquals(
            FgsStartMode.START_FOREGROUND_SERVICE,
            JoDeSessionEvaluator.decideFcmLaunchStrategy(isHighPriorityFcm = true, isAppInForeground = false),
        )
        assertEquals(
            FgsStartMode.START_FOREGROUND_SERVICE,
            JoDeSessionEvaluator.decideFcmLaunchStrategy(isHighPriorityFcm = false, isAppInForeground = true),
        )
        assertEquals(
            FgsStartMode.FALLBACK_NOTIFICATION,
            JoDeSessionEvaluator.decideFcmLaunchStrategy(isHighPriorityFcm = false, isAppInForeground = false),
        )

        // Render cold-start tolerance: verification WakeLock strictly exceeds max connect+read HTTP budget,
        // BroadcastReceiver goAsync() STOP stays well below 10s ANR limit, and JobService retry covers cold starts.
        assertTrue(JoDeBackendClient.VERIFY_CONNECT_TIMEOUT_MS >= 25_000)
        assertTrue(JoDeBackendClient.VERIFY_READ_TIMEOUT_MS >= 25_000)
        assertTrue(JoDeVibrationForegroundService.VERIFY_WAKELOCK_MS > JoDeBackendClient.VERIFY_TOTAL_TIMEOUT_MS.toLong())
        assertTrue(JoDeBackendClient.STOP_CONNECT_TIMEOUT_MS + JoDeBackendClient.STOP_READ_TIMEOUT_MS < 10_000)
        assertTrue(JoDeBackendClient.STOP_RETRY_CONNECT_TIMEOUT_MS >= 25_000)
        assertTrue(JoDeBackendClient.STOP_RETRY_READ_TIMEOUT_MS >= 25_000)
    }

    @Test
    fun monotonic120sCeiling_stalePendingCleanup_andPendingRhythmRace_workSafely() {
        // 1. Monotonic 120s ceiling never extends past 120_000ms after cold start
        assertEquals(
            85_000L,
            JoDeSessionEvaluator.computeBoundedSessionRemainingMs(
                serverRemainingMs = 120_000L,
                firstSeenMonotonicMs = 1_000_000L,
                nowMonotonicMs = 1_035_000L,
            )
        )
        assertEquals(
            0L,
            JoDeSessionEvaluator.computeBoundedSessionRemainingMs(
                serverRemainingMs = 30_000L,
                firstSeenMonotonicMs = 1_000_000L,
                nowMonotonicMs = 1_125_000L,
            )
        )

        // 2. Stale pending marker (> PENDING_VERIFY_TTL_MS) is automatically purged so new START succeeds
        val store = InMemorySessionStateStore()
        store.setPendingSession(
            PendingSessionState(
                sessionId = "sess_alice_1001",
                sessionVersion = 100L,
                expiresAtMs = baseNowMs + 120_000L,
                pendingSetAtMs = baseNowMs,
            )
        )
        val afterTtlNowMs = baseNowMs + JoDeSessionEvaluator.PENDING_VERIFY_TTL_MS + 1_000L
        assertTrue(JoDeSessionEvaluator.isPendingSessionStale(store.getPendingSession(), afterTtlNowMs))

        val freshStart = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(version = 100L, createdAtMs = afterTtlNowMs - 1_000L, expiresAtMs = afterTtlNowMs + 119_000L)
        )!!
        val recovered = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = freshStart,
            localUid = receiverUid,
            nowMs = afterTtlNowMs,
            store = store,
        )
        assertTrue(recovered is EvaluatedAction.VerifyAndStart)

        // 3. Newer RHYTHM_UPDATE arriving while START is still pending (cold-start verify in flight)
        // advances pending version without hitting rhythm-before-start, while older versions stay rejected.
        val newerRhythm = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(
                type = "SESSION_RHYTHM_UPDATE",
                version = 150L,
                rhythmId = "rapid",
                createdAtMs = afterTtlNowMs - 1_000L,
                expiresAtMs = afterTtlNowMs + 119_000L,
            )
        )!!
        val rhythmRes = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = newerRhythm,
            localUid = receiverUid,
            nowMs = afterTtlNowMs + 500L,
            store = store,
        )
        assertTrue(rhythmRes is EvaluatedAction.VerifyAndUpdateRhythm)
        assertEquals(150L, store.getPendingSession()?.sessionVersion)

        val olderRhythm = JoDeSessionEvaluator.parsePushData(
            basePayloadMap(
                type = "SESSION_RHYTHM_UPDATE",
                version = 120L,
                rhythmId = "pulse",
                createdAtMs = afterTtlNowMs - 1_000L,
                expiresAtMs = afterTtlNowMs + 119_000L,
            )
        )!!
        val staleRhythmRes = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = olderRhythm,
            localUid = receiverUid,
            nowMs = afterTtlNowMs + 600L,
            store = store,
        )
        assertTrue(staleRhythmRes is EvaluatedAction.Ignore)
        assertEquals("stale-rhythm-version", (staleRhythmRes as EvaluatedAction.Ignore).reason)
    }

    @Test
    fun phase1_emptyStopIgnoredWithoutGlobalFlag_andRhythmNetworkErrorPreservesActiveSession() {
        val active = ActiveSessionState(
            sessionId = "sess_live_1",
            sessionVersion = 200L,
            rhythmId = "steady",
            intensityId = "medium",
            senderIdentityVisible = true,
            senderDisplayName = "Alice",
            customMessage = "Wave",
            expiresAtMs = baseNowMs + 120_000L,
        )
        val pending = PendingSessionState(
            sessionId = "sess_live_2",
            sessionVersion = 250L,
        )

        // 1. Blank sessionId from JS launch/re-render must NOT stop active or pending session unless explicit global sign-out flag
        assertFalse(
            JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                stopSessionId = "",
                activeSession = active,
                pendingSession = pending,
                allowGlobalStopWhenEmpty = false,
            )
        )
        assertFalse(
            JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                stopSessionId = "   ",
                activeSession = null,
                pendingSession = pending,
                allowGlobalStopWhenEmpty = false,
            )
        )
        assertTrue(
            JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                stopSessionId = "",
                activeSession = active,
                pendingSession = pending,
                allowGlobalStopWhenEmpty = true,
            )
        )

        // 2. Transient NetworkError during rhythm update preserves already-verified active vibration session
        assertFalse(
            JoDeSessionEvaluator.shouldAbortOnVerifyNetworkError(
                isNewStart = false,
                activeSessionId = "sess_live_1",
                targetSessionId = "sess_live_1",
            )
        )
        assertFalse(
            JoDeSessionEvaluator.shouldAbortOnVerifyNetworkError(
                isNewStart = true,
                activeSessionId = "sess_live_1",
                targetSessionId = "sess_live_1",
            )
        )
        // Initial unverified session with no active loop MUST abort on network failure
        assertTrue(
            JoDeSessionEvaluator.shouldAbortOnVerifyNetworkError(
                isNewStart = true,
                activeSessionId = null,
                targetSessionId = "sess_live_1",
            )
        )
    }
}
