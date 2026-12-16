package com.jode.app.push

import java.security.MessageDigest
import kotlin.math.max
import kotlin.math.min

enum class PushMessageType {
    SESSION_START,
    SESSION_RHYTHM_UPDATE,
    SESSION_STOP,
}

data class IncomingPushPayload(
    val type: PushMessageType,
    val sessionId: String,
    val sessionVersion: Long,
    val senderUidHash: String,
    val senderIdentityVisible: Boolean,
    val senderDisplayName: String,
    val customMessage: String,
    val rhythmId: String,
    val intensityId: String,
    val createdAtMs: Long,
    val expiresAtMs: Long,
    val dispatchId: String,
)

data class VerifiedSessionSnapshot(
    val sessionId: String,
    val sessionVersion: Long,
    val status: String,
    val rhythmId: String,
    val intensityId: String,
    val senderIdentityVisible: Boolean,
    val senderDisplayName: String,
    val senderUidHash: String,
    val customMessage: String,
    val createdAtMs: Long,
    val expiresAtMs: Long,
    val remainingMs: Long,
)

data class ActiveSessionState(
    val sessionId: String,
    val sessionVersion: Long,
    val rhythmId: String,
    val intensityId: String,
    val senderIdentityVisible: Boolean,
    val senderDisplayName: String,
    val customMessage: String,
    val expiresAtMs: Long,
)

data class PendingSessionState(
    val sessionId: String,
    val sessionVersion: Long,
    val expiresAtMs: Long = Long.MAX_VALUE,
    val pendingSetAtMs: Long = 0L,
)

data class PendingDeviceStop(
    val sessionId: String,
    val expiresAtMs: Long,
)

enum class FgsStartMode {
    START_FOREGROUND_SERVICE,
    FALLBACK_NOTIFICATION,
}

interface SessionStateStore {
    fun getActiveSession(): ActiveSessionState?
    fun setActiveSession(state: ActiveSessionState?)
    fun getPendingSession(): PendingSessionState?
    fun setPendingSession(state: PendingSessionState?)
    fun isSessionEnded(sessionId: String): Boolean
    fun getEndedVersion(sessionId: String): Long?
    fun markSessionEnded(sessionId: String, version: Long)
}

class InMemorySessionStateStore : SessionStateStore {
    private var active: ActiveSessionState? = null
    private var pending: PendingSessionState? = null
    private val ended = mutableMapOf<String, Long>()

    override fun getActiveSession(): ActiveSessionState? = active
    override fun setActiveSession(state: ActiveSessionState?) {
        active = state
    }

    override fun getPendingSession(): PendingSessionState? = pending
    override fun setPendingSession(state: PendingSessionState?) {
        pending = state
    }

    override fun isSessionEnded(sessionId: String): Boolean = ended.containsKey(sessionId)
    override fun getEndedVersion(sessionId: String): Long? = ended[sessionId]
    override fun markSessionEnded(sessionId: String, version: Long) {
        val prev = ended[sessionId] ?: 0L
        ended[sessionId] = max(prev, version)
        if (active?.sessionId == sessionId) {
            active = null
        }
        if (pending?.sessionId == sessionId) {
            pending = null
        }
    }
}

sealed class EvaluatedAction {
    data class Ignore(val reason: String) : EvaluatedAction()
    data class VerifyAndStart(val payload: IncomingPushPayload, val remainingMs: Long) : EvaluatedAction()
    data class VerifyAndUpdateRhythm(val payload: IncomingPushPayload, val remainingMs: Long) : EvaluatedAction()
    data class StopVibration(val sessionId: String, val reason: String) : EvaluatedAction()
}

object JoDeSessionEvaluator {
    private val SESSION_ID_REGEX = Regex("^[a-zA-Z0-9_-]{8,128}$")
    private val VALID_RHYTHMS = setOf("steady", "pulse", "double-beat", "rapid")
    private val VALID_INTENSITIES = setOf("light", "medium", "heavy", "soft", "rigid")
    const val PENDING_VERIFY_TTL_MS = 65_000L

    fun isPendingSessionStale(pending: PendingSessionState?, nowMs: Long): Boolean {
        if (pending == null) return true
        if (nowMs > pending.expiresAtMs) return true
        if (pending.pendingSetAtMs > 0L && (nowMs - pending.pendingSetAtMs) > PENDING_VERIFY_TTL_MS) {
            return true
        }
        return false
    }

    fun sha256Hex(value: String): String {
        val bytes = MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            sb.append(String.format("%02x", b))
        }
        return sb.toString()
    }

    fun parsePushData(data: Map<String, String>): IncomingPushPayload? {
        val rawType = data["type"]?.trim() ?: return null
        val type = when (rawType) {
            "SESSION_START" -> PushMessageType.SESSION_START
            "SESSION_RHYTHM_UPDATE" -> PushMessageType.SESSION_RHYTHM_UPDATE
            "SESSION_STOP" -> PushMessageType.SESSION_STOP
            else -> return null
        }

        val sessionId = data["sessionId"]?.trim() ?: return null
        if (!SESSION_ID_REGEX.matches(sessionId)) return null

        val sessionVersion = data["sessionVersion"]?.trim()?.toLongOrNull() ?: return null
        if (sessionVersion <= 0L) return null

        val senderUidHash = data["senderUidHash"]?.trim() ?: return null
        if (senderUidHash.length != 64) return null

        val createdAtMs = data["createdAtMs"]?.trim()?.toLongOrNull() ?: return null
        val expiresAtMs = data["expiresAtMs"]?.trim()?.toLongOrNull() ?: return null
        if (createdAtMs <= 0L || expiresAtMs <= createdAtMs) return null

        val rhythmId = data["rhythmId"]?.trim() ?: "steady"
        val intensityId = data["intensityId"]?.trim() ?: "medium"
        if (type != PushMessageType.SESSION_STOP) {
            if (!VALID_RHYTHMS.contains(rhythmId) || !VALID_INTENSITIES.contains(intensityId)) {
                return null
            }
        }

        val visible = data["senderIdentityVisible"]?.trim() == "true"
        val senderDisplayName = if (visible) {
            data["senderDisplayName"]?.trim()?.take(80)?.ifEmpty { "JoDe Friend" } ?: "JoDe Friend"
        } else {
            "Private Touch"
        }
        val customMessage = data["customMessage"]?.trim()?.take(140)?.ifEmpty { "You received a touch!" }
            ?: "You received a touch!"

        val dispatchId = data["dispatchId"]?.trim()?.ifEmpty { "$sessionId:$rawType:$sessionVersion" }
            ?: "$sessionId:$rawType:$sessionVersion"

        return IncomingPushPayload(
            type = type,
            sessionId = sessionId,
            sessionVersion = sessionVersion,
            senderUidHash = senderUidHash,
            senderIdentityVisible = visible,
            senderDisplayName = senderDisplayName,
            customMessage = customMessage,
            rhythmId = rhythmId,
            intensityId = intensityId,
            createdAtMs = createdAtMs,
            expiresAtMs = expiresAtMs,
            dispatchId = dispatchId,
        )
    }

    fun evaluateIncomingPush(
        payload: IncomingPushPayload,
        localUid: String?,
        nowMs: Long,
        store: SessionStateStore,
    ): EvaluatedAction {
        if (localUid.isNullOrBlank()) {
            return EvaluatedAction.Ignore("not-authenticated")
        }

        if (sha256Hex(localUid) == payload.senderUidHash) {
            return EvaluatedAction.Ignore("sender-excluded")
        }

        if (payload.type == PushMessageType.SESSION_STOP) {
            store.markSessionEnded(payload.sessionId, payload.sessionVersion)
            return EvaluatedAction.StopVibration(payload.sessionId, "session-stop")
        }

        // Never allow delayed START or rhythm update after STOP arrived (even if STOP arrived first!)
        if (store.isSessionEnded(payload.sessionId)) {
            return EvaluatedAction.Ignore("session-already-ended")
        }

        val hardCeilingMs = min(
            payload.expiresAtMs,
            payload.createdAtMs + JoDeVibrationPatterns.MAX_SESSION_DURATION_MS
        )
        val remainingMs = min(
            JoDeVibrationPatterns.MAX_SESSION_DURATION_MS,
            hardCeilingMs - nowMs
        )
        if (remainingMs <= 0L) {
            store.markSessionEnded(payload.sessionId, payload.sessionVersion)
            return EvaluatedAction.Ignore("session-expired")
        }

        val active = store.getActiveSession()
        val rawPending = store.getPendingSession()
        val pending = if (isPendingSessionStale(rawPending, nowMs)) {
            if (rawPending != null) {
                store.setPendingSession(null)
            }
            null
        } else {
            rawPending
        }

        return when (payload.type) {
            PushMessageType.SESSION_START -> {
                val dupActive = active != null &&
                    active.sessionId == payload.sessionId &&
                    active.sessionVersion >= payload.sessionVersion
                val dupPending = pending != null &&
                    pending.sessionId == payload.sessionId &&
                    pending.sessionVersion >= payload.sessionVersion
                if (dupActive || dupPending) {
                    EvaluatedAction.Ignore("duplicate-start")
                } else {
                    store.setPendingSession(
                        PendingSessionState(
                            sessionId = payload.sessionId,
                            sessionVersion = payload.sessionVersion,
                            expiresAtMs = hardCeilingMs,
                            pendingSetAtMs = nowMs,
                        )
                    )
                    EvaluatedAction.VerifyAndStart(payload, remainingMs)
                }
            }
            PushMessageType.SESSION_RHYTHM_UPDATE -> {
                val matchesActive = active != null && active.sessionId == payload.sessionId
                val matchesPending = pending != null && pending.sessionId == payload.sessionId
                if (!matchesActive && !matchesPending) {
                    EvaluatedAction.Ignore("rhythm-before-start")
                } else {
                    val highestKnownVersion = max(
                        if (matchesActive) active!!.sessionVersion else 0L,
                        if (matchesPending) pending!!.sessionVersion else 0L,
                    )
                    if (payload.sessionVersion <= highestKnownVersion) {
                        EvaluatedAction.Ignore("stale-rhythm-version")
                    } else {
                        if (matchesPending && !matchesActive) {
                            store.setPendingSession(
                                pending!!.copy(
                                    sessionVersion = payload.sessionVersion,
                                    pendingSetAtMs = nowMs,
                                )
                            )
                        }
                        EvaluatedAction.VerifyAndUpdateRhythm(payload, remainingMs)
                    }
                }
            }
            PushMessageType.SESSION_STOP -> EvaluatedAction.StopVibration(payload.sessionId, "session-stop")
        }
    }

    fun reconcileVerifiedSession(
        verified: VerifiedSessionSnapshot,
        localUid: String?,
        nowMs: Long,
        store: SessionStateStore,
        allowActivateNewSession: Boolean,
    ): EvaluatedAction {
        if (localUid.isNullOrBlank()) {
            return EvaluatedAction.Ignore("not-authenticated")
        }
        if (sha256Hex(localUid) == verified.senderUidHash) {
            return EvaluatedAction.StopVibration(verified.sessionId, "sender-excluded")
        }
        if (verified.status == "ended" || store.isSessionEnded(verified.sessionId)) {
            store.markSessionEnded(verified.sessionId, verified.sessionVersion)
            return EvaluatedAction.StopVibration(verified.sessionId, "session-ended")
        }

        val ceilingMs = min(
            verified.expiresAtMs,
            verified.createdAtMs + JoDeVibrationPatterns.MAX_SESSION_DURATION_MS
        )
        // Trust server-computed remainingMs from /verify-device so device clock skew
        // never prematurely discards a valid newly verified session.
        val remainingMs = min(
            JoDeVibrationPatterns.MAX_SESSION_DURATION_MS,
            verified.remainingMs
        )
        if (remainingMs <= 0L) {
            store.markSessionEnded(verified.sessionId, verified.sessionVersion)
            return EvaluatedAction.StopVibration(verified.sessionId, "session-expired")
        }

        if (!VALID_RHYTHMS.contains(verified.rhythmId) || !VALID_INTENSITIES.contains(verified.intensityId)) {
            return EvaluatedAction.Ignore("invalid-verified-pattern")
        }

        if (store.getPendingSession()?.sessionId == verified.sessionId) {
            store.setPendingSession(null)
        }

        val active = store.getActiveSession()
        if (!allowActivateNewSession && (active == null || active.sessionId != verified.sessionId)) {
            return EvaluatedAction.Ignore("rhythm-before-start")
        }
        if (allowActivateNewSession && active != null && active.sessionId == verified.sessionId && active.sessionVersion >= verified.sessionVersion) {
            return EvaluatedAction.Ignore("duplicate-active-start")
        }
        if (active != null && active.sessionId == verified.sessionId && active.sessionVersion > verified.sessionVersion) {
            return EvaluatedAction.Ignore("older-verified-version")
        }

        val displayName = if (verified.senderIdentityVisible) {
            verified.senderDisplayName.ifBlank { "JoDe Friend" }
        } else {
            "Private Touch"
        }

        store.setActiveSession(
            ActiveSessionState(
                sessionId = verified.sessionId,
                sessionVersion = verified.sessionVersion,
                rhythmId = verified.rhythmId,
                intensityId = verified.intensityId,
                senderIdentityVisible = verified.senderIdentityVisible,
                senderDisplayName = displayName,
                customMessage = verified.customMessage.ifBlank { "You received a touch!" },
                expiresAtMs = ceilingMs,
            )
        )

        val dummyPayload = IncomingPushPayload(
            type = if (allowActivateNewSession) PushMessageType.SESSION_START else PushMessageType.SESSION_RHYTHM_UPDATE,
            sessionId = verified.sessionId,
            sessionVersion = verified.sessionVersion,
            senderUidHash = verified.senderUidHash,
            senderIdentityVisible = verified.senderIdentityVisible,
            senderDisplayName = displayName,
            customMessage = verified.customMessage.ifBlank { "You received a touch!" },
            rhythmId = verified.rhythmId,
            intensityId = verified.intensityId,
            createdAtMs = verified.createdAtMs,
            expiresAtMs = ceilingMs,
            dispatchId = "${verified.sessionId}:verified:${verified.sessionVersion}",
        )

        return if (allowActivateNewSession) {
            EvaluatedAction.VerifyAndStart(dummyPayload, remainingMs)
        } else {
            EvaluatedAction.VerifyAndUpdateRhythm(dummyPayload, remainingMs)
        }
    }

    /**
     * Prevents an out-of-order/delayed STOP for an older sessionId — or an accidental
     * blank sessionId from JS launch/re-render — from tearing down a live incoming session.
     * Global blank stops are permitted only when [allowGlobalStopWhenEmpty] is explicitly true
     * (e.g., user sign-out).
     */
    fun shouldStopForegroundServiceForSession(
        stopSessionId: String,
        activeSession: ActiveSessionState?,
        pendingSession: PendingSessionState?,
        allowGlobalStopWhenEmpty: Boolean = false,
    ): Boolean {
        if (stopSessionId.isBlank()) {
            return allowGlobalStopWhenEmpty
        }
        if (activeSession?.sessionId == stopSessionId || pendingSession?.sessionId == stopSessionId) {
            return true
        }
        return activeSession == null && pendingSession == null
    }

    /**
     * Keeps an already-verified active session vibrating when a rhythm-update or
     * duplicate verification encounters a transient network timeout/error, instead of
     * prematurely tearing down the live Foreground Service.
     */
    fun shouldAbortOnVerifyNetworkError(
        isNewStart: Boolean,
        activeSessionId: String?,
        targetSessionId: String,
    ): Boolean {
        if (targetSessionId.isNotBlank() && activeSessionId == targetSessionId) {
            return false
        }
        if (!isNewStart && !activeSessionId.isNullOrBlank()) {
            return false
        }
        return true
    }

    /**
     * Only attempt background foreground-service startup when Android grants a high-priority
     * FCM exemption (or the app is already foregrounded); otherwise fall back cleanly to a
     * user-actionable notification so valid sessions are never silently lost or crashed.
     */
    fun decideFcmLaunchStrategy(
        isHighPriorityFcm: Boolean,
        isAppInForeground: Boolean,
    ): FgsStartMode {
        return if (isHighPriorityFcm || isAppInForeground) {
            FgsStartMode.START_FOREGROUND_SERVICE
        } else {
            FgsStartMode.FALLBACK_NOTIFICATION
        }
    }

    /**
     * Bounds active session vibration duration using both server-computed remaining time
     * and the local monotonic elapsedRealtime clock from initial session receipt,
     * guaranteeing total duration never exceeds 120 seconds even after Render cold starts.
     */
    fun computeBoundedSessionRemainingMs(
        serverRemainingMs: Long,
        firstSeenMonotonicMs: Long?,
        nowMonotonicMs: Long,
    ): Long {
        val serverCapped = min(JoDeVibrationPatterns.MAX_SESSION_DURATION_MS, max(0L, serverRemainingMs))
        if (serverCapped <= 0L) return 0L
        if (firstSeenMonotonicMs == null) return serverCapped
        val elapsedMs = max(0L, nowMonotonicMs - firstSeenMonotonicMs)
        val monotonicRemaining = max(0L, JoDeVibrationPatterns.MAX_SESSION_DURATION_MS - elapsedMs)
        return min(serverCapped, monotonicRemaining)
    }
}
