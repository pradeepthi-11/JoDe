package com.jode.app.push

import android.content.Context
import android.content.SharedPreferences

/**
 * Persists authenticated device credentials (no Firebase service-account secrets),
 * notification preferences, and active/tombstoned session state in app-private storage.
 */
class JoDePushStorage(context: Context) : SessionStateStore {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun saveAuthConfig(
        uid: String,
        deviceId: String,
        deviceAuthSecret: String,
        workerBaseUrl: String,
    ) {
        prefs.edit()
            .putString(KEY_UID, uid)
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_DEVICE_SECRET, deviceAuthSecret)
            .putString(KEY_WORKER_URL, workerBaseUrl.trimEnd('/'))
            .apply()
    }

    fun clearAuthConfig() {
        val notifiedReqs = prefs.getStringSet(KEY_NOTIFIED_FR_IDS, emptySet()) ?: emptySet()
        val editor = prefs.edit()
            .remove(KEY_UID)
            .remove(KEY_DEVICE_ID)
            .remove(KEY_DEVICE_SECRET)
            .remove(KEY_ACTIVE_JSON)
            .remove(KEY_PEND_SESSION_ID)
            .remove(KEY_PEND_VERSION)
            .remove(KEY_PEND_EXPIRES_MS)
            .remove(KEY_PEND_SET_MS)
            .remove(KEY_CONFIRMED_VIB_SESSION_ID)
            .remove(KEY_PENDING_STOPS)
            .remove(KEY_DISMISSED_OVERLAY_SESSIONS)
            .remove(KEY_NOTIFIED_FR_IDS)
        for (reqId in notifiedReqs) {
            editor.remove(KEY_NOTIFIED_FR_VER_PREFIX + reqId)
            editor.remove(KEY_NOTIFIED_FR_DISP_PREFIX + reqId)
        }
        editor.apply()
    }

    fun getCurrentUid(): String? = prefs.getString(KEY_UID, null)
    fun getDeviceId(): String? = prefs.getString(KEY_DEVICE_ID, null)
    fun getDeviceAuthSecret(): String? = prefs.getString(KEY_DEVICE_SECRET, null)
    fun getWorkerBaseUrl(): String? = prefs.getString(KEY_WORKER_URL, null)

    fun savePendingFcmToken(token: String) {
        prefs.edit().putString(KEY_PENDING_FCM_TOKEN, token).apply()
    }

    fun getPendingFcmToken(): String? = prefs.getString(KEY_PENDING_FCM_TOKEN, null)

    fun saveClockOffsetMs(offsetMs: Long) {
        prefs.edit().putLong(KEY_CLOCK_OFFSET_MS, offsetMs).apply()
    }

    fun getClockOffsetMs(): Long = prefs.getLong(KEY_CLOCK_OFFSET_MS, 0L)

    @Synchronized
    fun setConfirmedVibrationSessionId(sessionId: String?) {
        val editor = prefs.edit()
        if (sessionId.isNullOrBlank()) {
            editor.remove(KEY_CONFIRMED_VIB_SESSION_ID)
        } else {
            editor.putString(KEY_CONFIRMED_VIB_SESSION_ID, sessionId)
        }
        editor.apply()
    }

    @Synchronized
    fun getConfirmedVibrationSessionId(): String? =
        prefs.getString(KEY_CONFIRMED_VIB_SESSION_ID, null)

    @Synchronized
    fun recordDiagnostic(event: String, sessionId: String = "", detail: String = "") {
        val ts = System.currentTimeMillis()
        val safeEvent = event.replace("|", "_").take(48)
        val safeSid = sessionId.replace("|", "_").take(64)
        val safeDetail = detail.replace("|", " ").replace("\n", " ").take(120)
        val entry = "$ts|$safeEvent|$safeSid|$safeDetail"
        val existing = prefs.getString(KEY_DIAGNOSTICS_LOG, "")
            .orEmpty()
            .split("\n")
            .filter { it.isNotBlank() }
            .toMutableList()
        existing.add(entry)
        val trimmed = if (existing.size > MAX_DIAGNOSTIC_ENTRIES) {
            existing.takeLast(MAX_DIAGNOSTIC_ENTRIES)
        } else {
            existing
        }
        prefs.edit().putString(KEY_DIAGNOSTICS_LOG, trimmed.joinToString("\n")).apply()
    }

    @Synchronized
    fun getDiagnosticLines(): List<String> {
        return prefs.getString(KEY_DIAGNOSTICS_LOG, "")
            .orEmpty()
            .split("\n")
            .filter { it.isNotBlank() }
    }

    @Synchronized
    fun updateReceiverTimingTrace(
        sessionId: String,
        transform: (ReceiverTimingTrace) -> ReceiverTimingTrace,
    ): ReceiverTimingTrace? {
        return try {
            if (sessionId.isBlank()) return null
            val current = receiverTimingTraces[sessionId] ?: ReceiverTimingTrace(sessionId = sessionId)
            val updated = transform(current)
            receiverTimingTraces[sessionId] = updated
            if (receiverTimingTraces.size > MAX_TRACE_SESSIONS) {
                val oldestKey = receiverTimingTraces.keys.firstOrNull()
                if (oldestKey != null) {
                    receiverTimingTraces.remove(oldestKey)
                }
            }
            updated
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    fun getReceiverTimingTrace(sessionId: String): ReceiverTimingTrace? {
        return receiverTimingTraces[sessionId]
    }

    fun saveNotificationPrefs(
        vibrationEnabled: Boolean,
        soundEnabled: Boolean,
        previewEnabled: Boolean,
        lockScreenVisibility: String,
    ) {
        prefs.edit()
            .putBoolean(KEY_VIBRATION_ENABLED, vibrationEnabled)
            .putBoolean(KEY_SOUND_ENABLED, soundEnabled)
            .putBoolean(KEY_PREVIEW_ENABLED, previewEnabled)
            .putString(KEY_LOCK_VISIBILITY, lockScreenVisibility)
            .apply()
    }

    fun isVibrationEnabled(): Boolean = prefs.getBoolean(KEY_VIBRATION_ENABLED, true)
    fun isSoundEnabled(): Boolean = prefs.getBoolean(KEY_SOUND_ENABLED, true)
    fun isPreviewEnabled(): Boolean = prefs.getBoolean(KEY_PREVIEW_ENABLED, true)
    fun getLockScreenVisibility(): String =
        prefs.getString(KEY_LOCK_VISIBILITY, "public") ?: "public"
    fun isLockScreenVisibilityPublic(): Boolean = getLockScreenVisibility() == "public"

    fun setOverlayFeatureEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_OVERLAY_FEATURE_ENABLED, enabled).apply()
    }

    fun isOverlayFeatureEnabled(): Boolean = prefs.getBoolean(KEY_OVERLAY_FEATURE_ENABLED, true)

    @Synchronized
    fun markOverlayDismissed(sessionId: String) {
        if (sessionId.isBlank()) return
        val currentSet = (prefs.getStringSet(KEY_DISMISSED_OVERLAY_SESSIONS, emptySet()) ?: emptySet()).toMutableSet()
        if (currentSet.size >= MAX_DISMISSED_OVERLAYS && !currentSet.contains(sessionId)) {
            val oldest = currentSet.firstOrNull()
            if (oldest != null) {
                currentSet.remove(oldest)
            }
        }
        currentSet.add(sessionId)
        prefs.edit().putStringSet(KEY_DISMISSED_OVERLAY_SESSIONS, currentSet).apply()
    }

    @Synchronized
    fun isOverlayDismissed(sessionId: String): Boolean {
        if (sessionId.isBlank()) return false
        val dismissed = prefs.getStringSet(KEY_DISMISSED_OVERLAY_SESSIONS, emptySet()) ?: emptySet()
        return dismissed.contains(sessionId)
    }

    @Synchronized
    fun clearOverlayDismissed(sessionId: String) {
        if (sessionId.isBlank()) return
        val currentSet = (prefs.getStringSet(KEY_DISMISSED_OVERLAY_SESSIONS, emptySet()) ?: emptySet()).toMutableSet()
        if (currentSet.remove(sessionId)) {
            prefs.edit().putStringSet(KEY_DISMISSED_OVERLAY_SESSIONS, currentSet).apply()
        }
    }

    @Synchronized
    override fun getActiveSession(): ActiveSessionState? {
        val sessionId = prefs.getString(KEY_ACT_SESSION_ID, null) ?: return null
        val version = prefs.getLong(KEY_ACT_VERSION, 0L)
        val rhythmId = prefs.getString(KEY_ACT_RHYTHM, "steady") ?: "steady"
        val intensityId = prefs.getString(KEY_ACT_INTENSITY, "medium") ?: "medium"
        val visible = prefs.getBoolean(KEY_ACT_VISIBLE, false)
        val senderName = prefs.getString(KEY_ACT_SENDER_NAME, "Private Touch") ?: "Private Touch"
        val customMessage = prefs.getString(KEY_ACT_MESSAGE, "You received a touch!") ?: "You received a touch!"
        val expiresAtMs = prefs.getLong(KEY_ACT_EXPIRES_MS, 0L)
        return ActiveSessionState(
            sessionId = sessionId,
            sessionVersion = version,
            rhythmId = rhythmId,
            intensityId = intensityId,
            senderIdentityVisible = visible,
            senderDisplayName = senderName,
            customMessage = customMessage,
            expiresAtMs = expiresAtMs,
        )
    }

    @Synchronized
    override fun setActiveSession(state: ActiveSessionState?) {
        val editor = prefs.edit()
        if (state == null) {
            editor
                .remove(KEY_ACT_SESSION_ID)
                .remove(KEY_ACT_VERSION)
                .remove(KEY_ACT_RHYTHM)
                .remove(KEY_ACT_INTENSITY)
                .remove(KEY_ACT_VISIBLE)
                .remove(KEY_ACT_SENDER_NAME)
                .remove(KEY_ACT_MESSAGE)
                .remove(KEY_ACT_EXPIRES_MS)
        } else {
            editor
                .putString(KEY_ACT_SESSION_ID, state.sessionId)
                .putLong(KEY_ACT_VERSION, state.sessionVersion)
                .putString(KEY_ACT_RHYTHM, state.rhythmId)
                .putString(KEY_ACT_INTENSITY, state.intensityId)
                .putBoolean(KEY_ACT_VISIBLE, state.senderIdentityVisible)
                .putString(KEY_ACT_SENDER_NAME, state.senderDisplayName)
                .putString(KEY_ACT_MESSAGE, state.customMessage)
                .putLong(KEY_ACT_EXPIRES_MS, state.expiresAtMs)
        }
        editor.apply()
    }

    @Synchronized
    override fun getPendingSession(): PendingSessionState? {
        val sessionId = prefs.getString(KEY_PEND_SESSION_ID, null) ?: return null
        val version = prefs.getLong(KEY_PEND_VERSION, 0L)
        val expiresAtMs = prefs.getLong(KEY_PEND_EXPIRES_MS, Long.MAX_VALUE)
        val setAtMs = prefs.getLong(KEY_PEND_SET_MS, 0L)
        return PendingSessionState(
            sessionId = sessionId,
            sessionVersion = version,
            expiresAtMs = expiresAtMs,
            pendingSetAtMs = setAtMs,
        )
    }

    @Synchronized
    override fun setPendingSession(state: PendingSessionState?) {
        val editor = prefs.edit()
        if (state == null) {
            editor
                .remove(KEY_PEND_SESSION_ID)
                .remove(KEY_PEND_VERSION)
                .remove(KEY_PEND_EXPIRES_MS)
                .remove(KEY_PEND_SET_MS)
        } else {
            editor
                .putString(KEY_PEND_SESSION_ID, state.sessionId)
                .putLong(KEY_PEND_VERSION, state.sessionVersion)
                .putLong(KEY_PEND_EXPIRES_MS, state.expiresAtMs)
                .putLong(KEY_PEND_SET_MS, state.pendingSetAtMs)
        }
        editor.apply()
    }

    @Synchronized
    fun enqueuePendingDeviceStop(sessionId: String, expiresAtMs: Long) {
        if (sessionId.isBlank()) return
        val current = (prefs.getStringSet(KEY_PENDING_STOPS, emptySet()) ?: emptySet()).toMutableSet()
        val editor = prefs.edit()
        if (current.size >= MAX_PENDING_STOPS && !current.contains(sessionId)) {
            val oldest = current.firstOrNull()
            if (oldest != null) {
                current.remove(oldest)
                editor.remove(KEY_PENDING_STOP_EXP_PREFIX + oldest)
            }
        }
        current.add(sessionId)
        val prevExp = prefs.getLong(KEY_PENDING_STOP_EXP_PREFIX + sessionId, 0L)
        editor
            .putStringSet(KEY_PENDING_STOPS, current)
            .putLong(KEY_PENDING_STOP_EXP_PREFIX + sessionId, maxOf(prevExp, expiresAtMs))
            .apply()
    }

    @Synchronized
    fun getPendingDeviceStops(nowMs: Long = System.currentTimeMillis()): List<PendingDeviceStop> {
        val current = (prefs.getStringSet(KEY_PENDING_STOPS, emptySet()) ?: emptySet()).toMutableSet()
        if (current.isEmpty()) return emptyList()
        val valid = mutableListOf<PendingDeviceStop>()
        val expiredIds = mutableListOf<String>()
        for (sid in current) {
            val exp = prefs.getLong(KEY_PENDING_STOP_EXP_PREFIX + sid, 0L)
            if (exp in 1L until nowMs) {
                expiredIds.add(sid)
            } else {
                valid.add(PendingDeviceStop(sessionId = sid, expiresAtMs = if (exp > 0L) exp else nowMs + 120_000L))
            }
        }
        if (expiredIds.isNotEmpty()) {
            val editor = prefs.edit()
            for (sid in expiredIds) {
                current.remove(sid)
                editor.remove(KEY_PENDING_STOP_EXP_PREFIX + sid)
            }
            editor.putStringSet(KEY_PENDING_STOPS, current).apply()
        }
        return valid
    }

    @Synchronized
    fun clearPendingDeviceStop(sessionId: String) {
        if (sessionId.isBlank()) return
        val current = (prefs.getStringSet(KEY_PENDING_STOPS, emptySet()) ?: emptySet()).toMutableSet()
        val editor = prefs.edit()
        if (current.remove(sessionId)) {
            editor.putStringSet(KEY_PENDING_STOPS, current)
        }
        editor.remove(KEY_PENDING_STOP_EXP_PREFIX + sessionId).apply()
    }

    @Synchronized
    override fun isSessionEnded(sessionId: String): Boolean {
        val endedSet = prefs.getStringSet(KEY_ENDED_SESSIONS, emptySet()) ?: emptySet()
        return endedSet.contains(sessionId)
    }

    @Synchronized
    override fun getEndedVersion(sessionId: String): Long? {
        if (!isSessionEnded(sessionId)) return null
        val v = prefs.getLong(KEY_ENDED_VERSION_PREFIX + sessionId, 0L)
        return if (v > 0L) v else null
    }

    @Synchronized
    override fun markSessionEnded(sessionId: String, version: Long) {
        val currentSet = (prefs.getStringSet(KEY_ENDED_SESSIONS, emptySet()) ?: emptySet()).toMutableSet()
        val editor = prefs.edit()
        if (currentSet.size >= MAX_TOMBSTONES && !currentSet.contains(sessionId)) {
            val oldest = currentSet.firstOrNull()
            if (oldest != null) {
                currentSet.remove(oldest)
                editor.remove(KEY_ENDED_VERSION_PREFIX + oldest)
            }
        }
        currentSet.add(sessionId)
        val prevVersion = prefs.getLong(KEY_ENDED_VERSION_PREFIX + sessionId, 0L)
        editor
            .putStringSet(KEY_ENDED_SESSIONS, currentSet)
            .putLong(KEY_ENDED_VERSION_PREFIX + sessionId, maxOf(prevVersion, version))
            .apply()

        if (getActiveSession()?.sessionId == sessionId) {
            setActiveSession(null)
        }
        if (getPendingSession()?.sessionId == sessionId) {
            setPendingSession(null)
        }
        if (getConfirmedVibrationSessionId() == sessionId) {
            setConfirmedVibrationSessionId(null)
        }
        clearOverlayDismissed(sessionId)
    }

    @Synchronized
    fun getLastFriendRequestVersion(requestId: String): Long? {
        if (requestId.isBlank()) return null
        val v = prefs.getLong(KEY_NOTIFIED_FR_VER_PREFIX + requestId, 0L)
        return if (v > 0L) v else null
    }

    @Synchronized
    fun getLastFriendRequestDispatchId(requestId: String): String? {
        if (requestId.isBlank()) return null
        return prefs.getString(KEY_NOTIFIED_FR_DISP_PREFIX + requestId, null)
    }

    @Synchronized
    fun markFriendRequestNotified(requestId: String, version: Long, dispatchId: String) {
        if (requestId.isBlank()) return
        val currentSet = (prefs.getStringSet(KEY_NOTIFIED_FR_IDS, emptySet()) ?: emptySet()).toMutableSet()
        val editor = prefs.edit()
        if (currentSet.size >= MAX_NOTIFIED_FR_REQUESTS && !currentSet.contains(requestId)) {
            val oldest = currentSet.firstOrNull()
            if (oldest != null) {
                currentSet.remove(oldest)
                editor.remove(KEY_NOTIFIED_FR_VER_PREFIX + oldest)
                editor.remove(KEY_NOTIFIED_FR_DISP_PREFIX + oldest)
            }
        }
        currentSet.add(requestId)
        val prevVersion = prefs.getLong(KEY_NOTIFIED_FR_VER_PREFIX + requestId, 0L)
        editor
            .putStringSet(KEY_NOTIFIED_FR_IDS, currentSet)
            .putLong(KEY_NOTIFIED_FR_VER_PREFIX + requestId, maxOf(prevVersion, version))
            .putString(KEY_NOTIFIED_FR_DISP_PREFIX + requestId, dispatchId)
            .apply()
    }

    companion object {
        private const val PREFS_NAME = "jode_push_prefs"
        private const val KEY_UID = "current_uid"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_DEVICE_SECRET = "device_auth_secret"
        private const val KEY_WORKER_URL = "worker_base_url"
        private const val KEY_PENDING_FCM_TOKEN = "pending_fcm_token"
        private const val KEY_CLOCK_OFFSET_MS = "server_clock_offset_ms"

        private const val KEY_VIBRATION_ENABLED = "pref_vibration_enabled"
        private const val KEY_SOUND_ENABLED = "pref_sound_enabled"
        private const val KEY_PREVIEW_ENABLED = "pref_preview_enabled"
        private const val KEY_LOCK_VISIBILITY = "pref_lock_visibility"

        private const val KEY_ACTIVE_JSON = "active_json_reserved"
        private const val KEY_ACT_SESSION_ID = "act_session_id"
        private const val KEY_ACT_VERSION = "act_version"
        private const val KEY_ACT_RHYTHM = "act_rhythm"
        private const val KEY_ACT_INTENSITY = "act_intensity"
        private const val KEY_ACT_VISIBLE = "act_visible"
        private const val KEY_ACT_SENDER_NAME = "act_sender_name"
        private const val KEY_ACT_MESSAGE = "act_message"
        private const val KEY_ACT_EXPIRES_MS = "act_expires_ms"

        private const val KEY_PEND_SESSION_ID = "pend_session_id"
        private const val KEY_PEND_VERSION = "pend_session_version"
        private const val KEY_PEND_EXPIRES_MS = "pend_expires_ms"
        private const val KEY_PEND_SET_MS = "pend_set_ms"

        private const val KEY_PENDING_STOPS = "pending_stop_session_ids"
        private const val KEY_PENDING_STOP_EXP_PREFIX = "pending_stop_exp_"
        private const val MAX_PENDING_STOPS = 20

        private const val KEY_ENDED_SESSIONS = "ended_session_ids"
        private const val KEY_ENDED_VERSION_PREFIX = "ended_ver_"
        private const val MAX_TOMBSTONES = 50
        private const val KEY_CONFIRMED_VIB_SESSION_ID = "confirmed_vib_session_id"
        private const val KEY_DIAGNOSTICS_LOG = "vibration_diagnostics_log"
        private const val MAX_DIAGNOSTIC_ENTRIES = 40
        private const val KEY_NOTIFIED_FR_IDS = "notified_friend_req_ids"
        private const val KEY_NOTIFIED_FR_VER_PREFIX = "notified_friend_req_ver_"
        private const val KEY_NOTIFIED_FR_DISP_PREFIX = "notified_friend_req_disp_"
        private const val MAX_NOTIFIED_FR_REQUESTS = 40
        private const val KEY_OVERLAY_FEATURE_ENABLED = "pref_overlay_feature_enabled"
        private const val KEY_DISMISSED_OVERLAY_SESSIONS = "dismissed_overlay_session_ids"
        private const val MAX_DISMISSED_OVERLAYS = 40
        private const val MAX_TRACE_SESSIONS = 15
        private val receiverTimingTraces = LinkedHashMap<String, ReceiverTimingTrace>()
    }
}
