package com.jode.app.push

import kotlin.math.max
import kotlin.math.min

enum class OverlayCapabilityState(val wireValue: String) {
    ENABLED("enabled"),
    NOT_ENABLED("not_enabled"),
    UNAVAILABLE("unavailable"),
}

data class OverlayCapabilitySnapshot(
    val supported: Boolean,
    val canDrawOverlays: Boolean,
    val featureEnabled: Boolean,
    val isLowRamDevice: Boolean,
    val settingsIntentAvailable: Boolean,
    val androidApiLevel: Int,
    val state: OverlayCapabilityState,
    val reason: String,
)

enum class IncomingPresentationMode {
    IN_APP_EXPANDED,
    FLOATING_OVERLAY,
    NOTIFICATION_ONLY,
}

enum class OverlayWindowMode {
    COMPACT,
    EXPANDED,
}

data class OverlaySessionUiData(
    val sessionId: String,
    val sessionVersion: Long,
    val senderDisplayName: String,
    val senderIdentityVisible: Boolean,
    val customMessage: String,
    val rhythmId: String,
    val intensityId: String,
    val previewEnabled: Boolean,
    val isVibratingConfirmed: Boolean,
    val statusDetail: String,
    val createdAtMs: Long,
    val expiresAtMs: Long,
) {
    val rhythmDisplayLabel: String
        get() = when (rhythmId) {
            "pulse" -> "Pulse"
            "double-beat" -> "Double Beat"
            "rapid" -> "Rapid"
            else -> "Steady"
        }

    val intensityDisplayLabel: String
        get() = when (intensityId) {
            "light" -> "Light"
            "soft" -> "Soft"
            "rigid" -> "Rigid"
            "heavy" -> "Heavy"
            else -> "Medium"
        }

    val resolvedSenderTitle: String
        get() = if (senderIdentityVisible) {
            senderDisplayName.ifBlank { "JoDe Friend" }
        } else {
            "Private Touch"
        }

    val resolvedBodyText: String
        get() = if (previewEnabled) {
            customMessage.ifBlank { "You received a touch!" }
        } else {
            "Incoming wave active"
        }
}

data class OverlayRenderState(
    val data: OverlaySessionUiData,
    val mode: OverlayWindowMode,
    val firstSeenMonoMs: Long,
    val boundedDeadlineMonoMs: Long,
)

interface OverlaySurfacePort {
    fun showOverlayWindow(renderState: OverlayRenderState): Boolean
    fun updateOverlayWindow(renderState: OverlayRenderState): Boolean
    fun removeOverlayWindow()
}

data class OverlayPresentOutcome(
    val presentationMode: IncomingPresentationMode,
    val overlayVisible: Boolean,
    val usedFallbackNotification: Boolean,
    val diagnosticEvent: String,
    val diagnosticDetail: String,
)

/**
 * Pure Kotlin state machine & evaluator governing JoDe's optional floating incoming-touch
 * overlay permission model, presentation routing, expand/collapse window reuse,
 * session-ID safety guards, expiry, and fallback to notifications.
 */
object JoDeOverlayEvaluator {
    fun evaluateCapability(
        androidApiLevel: Int,
        isLowRamDevice: Boolean,
        canDrawOverlays: Boolean,
        featureEnabled: Boolean,
        settingsIntentAvailable: Boolean,
    ): OverlayCapabilitySnapshot {
        if (androidApiLevel < 26) {
            return OverlayCapabilitySnapshot(
                supported = false,
                canDrawOverlays = false,
                featureEnabled = featureEnabled,
                isLowRamDevice = isLowRamDevice,
                settingsIntentAvailable = settingsIntentAvailable,
                androidApiLevel = androidApiLevel,
                state = OverlayCapabilityState.UNAVAILABLE,
                reason = "android-version-unsupported",
            )
        }
        if (isLowRamDevice) {
            return OverlayCapabilitySnapshot(
                supported = false,
                canDrawOverlays = canDrawOverlays,
                featureEnabled = featureEnabled,
                isLowRamDevice = true,
                settingsIntentAvailable = settingsIntentAvailable,
                androidApiLevel = androidApiLevel,
                state = OverlayCapabilityState.UNAVAILABLE,
                reason = "low-ram-device-unsupported",
            )
        }
        if (!settingsIntentAvailable && !canDrawOverlays) {
            return OverlayCapabilitySnapshot(
                supported = false,
                canDrawOverlays = false,
                featureEnabled = featureEnabled,
                isLowRamDevice = false,
                settingsIntentAvailable = false,
                androidApiLevel = androidApiLevel,
                state = OverlayCapabilityState.UNAVAILABLE,
                reason = "overlay-settings-unavailable",
            )
        }
        if (!canDrawOverlays) {
            return OverlayCapabilitySnapshot(
                supported = true,
                canDrawOverlays = false,
                featureEnabled = featureEnabled,
                isLowRamDevice = false,
                settingsIntentAvailable = settingsIntentAvailable,
                androidApiLevel = androidApiLevel,
                state = OverlayCapabilityState.NOT_ENABLED,
                reason = "os-permission-denied",
            )
        }
        if (!featureEnabled) {
            return OverlayCapabilitySnapshot(
                supported = true,
                canDrawOverlays = true,
                featureEnabled = false,
                isLowRamDevice = false,
                settingsIntentAvailable = settingsIntentAvailable,
                androidApiLevel = androidApiLevel,
                state = OverlayCapabilityState.NOT_ENABLED,
                reason = "disabled-in-app",
            )
        }
        return OverlayCapabilitySnapshot(
            supported = true,
            canDrawOverlays = true,
            featureEnabled = true,
            isLowRamDevice = false,
            settingsIntentAvailable = settingsIntentAvailable,
            androidApiLevel = androidApiLevel,
            state = OverlayCapabilityState.ENABLED,
            reason = "ready",
        )
    }

    fun decidePresentationMode(
        isAppForeground: Boolean,
        isDeviceLocked: Boolean,
        capability: OverlayCapabilitySnapshot,
        sessionEnded: Boolean,
        overlayDismissed: Boolean,
        remainingMs: Long,
    ): IncomingPresentationMode {
        if (sessionEnded || remainingMs <= 0L) {
            return IncomingPresentationMode.NOTIFICATION_ONLY
        }
        if (isAppForeground) {
            return IncomingPresentationMode.IN_APP_EXPANDED
        }
        val canPresentOverlay = capability.supported &&
            capability.canDrawOverlays &&
            capability.featureEnabled &&
            !overlayDismissed &&
            !isDeviceLocked
        return if (canPresentOverlay) {
            IncomingPresentationMode.FLOATING_OVERLAY
        } else {
            IncomingPresentationMode.NOTIFICATION_ONLY
        }
    }

    fun shouldRemoveOverlayForStop(
        stopSessionId: String,
        activeOverlaySessionId: String?,
    ): Boolean {
        if (stopSessionId.isBlank() || activeOverlaySessionId.isNullOrBlank()) {
            return false
        }
        return stopSessionId == activeOverlaySessionId
    }
}

class JoDeOverlayStateMachine(
    private val surface: OverlaySurfacePort,
) {
    private var activeState: OverlayRenderState? = null
    private var isWindowAttached: Boolean = false

    fun getActiveState(): OverlayRenderState? = activeState
    fun isOverlayShowing(): Boolean = isWindowAttached && activeState != null

    @Synchronized
    fun presentSession(
        data: OverlaySessionUiData,
        isAppForeground: Boolean,
        isDeviceLocked: Boolean,
        capability: OverlayCapabilitySnapshot,
        sessionEnded: Boolean,
        overlayDismissed: Boolean,
        nowMonoMs: Long,
        remainingMs: Long,
    ): OverlayPresentOutcome {
        if (sessionEnded || remainingMs <= 0L) {
            val removed = removeForStop(data.sessionId)
            return OverlayPresentOutcome(
                presentationMode = IncomingPresentationMode.NOTIFICATION_ONLY,
                overlayVisible = isOverlayShowing(),
                usedFallbackNotification = false,
                diagnosticEvent = if (removed) "OVERLAY_REMOVED_EXPIRY" else "OVERLAY_SKIPPED",
                diagnosticDetail = if (sessionEnded) "session_ended" else "session_expired",
            )
        }

        val mode = JoDeOverlayEvaluator.decidePresentationMode(
            isAppForeground = isAppForeground,
            isDeviceLocked = isDeviceLocked,
            capability = capability,
            sessionEnded = false,
            overlayDismissed = overlayDismissed,
            remainingMs = remainingMs,
        )

        if (mode == IncomingPresentationMode.IN_APP_EXPANDED) {
            if (isWindowAttached) {
                surface.removeOverlayWindow()
                isWindowAttached = false
                activeState = null
            }
            return OverlayPresentOutcome(
                presentationMode = IncomingPresentationMode.IN_APP_EXPANDED,
                overlayVisible = false,
                usedFallbackNotification = false,
                diagnosticEvent = "OVERLAY_IN_APP_FOREGROUND",
                diagnosticDetail = "in_app_expanded",
            )
        }

        if (mode == IncomingPresentationMode.NOTIFICATION_ONLY) {
            if (isWindowAttached && activeState?.data?.sessionId == data.sessionId) {
                surface.removeOverlayWindow()
                isWindowAttached = false
                activeState = null
            }
            val detail = when {
                overlayDismissed -> "dismissed_by_user"
                isDeviceLocked -> "device_locked"
                else -> capability.reason
            }
            return OverlayPresentOutcome(
                presentationMode = IncomingPresentationMode.NOTIFICATION_ONLY,
                overlayVisible = isOverlayShowing(),
                usedFallbackNotification = true,
                diagnosticEvent = "FALLBACK_NOTIFICATION_USED",
                diagnosticDetail = detail,
            )
        }

        val existing = activeState
        val boundedRemaining = min(JoDeVibrationPatterns.MAX_SESSION_DURATION_MS, max(0L, remainingMs))
        val isSameSession = existing != null && existing.data.sessionId == data.sessionId

        if (isSameSession && existing!!.data.sessionVersion > data.sessionVersion) {
            return OverlayPresentOutcome(
                presentationMode = IncomingPresentationMode.FLOATING_OVERLAY,
                overlayVisible = isWindowAttached,
                usedFallbackNotification = false,
                diagnosticEvent = "OVERLAY_STALE_UPDATE_IGNORED",
                diagnosticDetail = "v=${data.sessionVersion}",
            )
        }

        val nextRenderState = if (isSameSession && isWindowAttached) {
            val elapsed = max(0L, nowMonoMs - existing!!.firstSeenMonoMs)
            val remainingLocal = max(0L, JoDeVibrationPatterns.MAX_SESSION_DURATION_MS - elapsed)
            val effectiveRemain = min(boundedRemaining, remainingLocal)
            if (effectiveRemain <= 0L) {
                surface.removeOverlayWindow()
                isWindowAttached = false
                activeState = null
                return OverlayPresentOutcome(
                    presentationMode = IncomingPresentationMode.NOTIFICATION_ONLY,
                    overlayVisible = false,
                    usedFallbackNotification = false,
                    diagnosticEvent = "OVERLAY_REMOVED_EXPIRY",
                    diagnosticDetail = "monotonic_ceiling",
                )
            }
            OverlayRenderState(
                data = data,
                mode = existing.mode,
                firstSeenMonoMs = existing.firstSeenMonoMs,
                boundedDeadlineMonoMs = nowMonoMs + effectiveRemain,
            )
        } else {
            OverlayRenderState(
                data = data,
                mode = OverlayWindowMode.COMPACT,
                firstSeenMonoMs = nowMonoMs,
                boundedDeadlineMonoMs = nowMonoMs + boundedRemaining,
            )
        }

        val ok = if (isWindowAttached) {
            surface.updateOverlayWindow(nextRenderState)
        } else {
            surface.showOverlayWindow(nextRenderState)
        }

        if (!ok) {
            surface.removeOverlayWindow()
            isWindowAttached = false
            activeState = null
            return OverlayPresentOutcome(
                presentationMode = IncomingPresentationMode.NOTIFICATION_ONLY,
                overlayVisible = false,
                usedFallbackNotification = true,
                diagnosticEvent = "OVERLAY_CREATE_FAILED",
                diagnosticDetail = "window_attach_failed",
            )
        }

        val alreadyAttached = isWindowAttached
        isWindowAttached = true
        activeState = nextRenderState
        return OverlayPresentOutcome(
            presentationMode = IncomingPresentationMode.FLOATING_OVERLAY,
            overlayVisible = true,
            usedFallbackNotification = false,
            diagnosticEvent = if (alreadyAttached) "OVERLAY_UPDATED" else "OVERLAY_CREATE_SUCCEEDED",
            diagnosticDetail = "rhythm=${data.rhythmId},mode=${nextRenderState.mode.name.lowercase()}",
        )
    }

    @Synchronized
    fun toggleExpanded(expand: Boolean): OverlayRenderState? {
        val current = activeState ?: return null
        if (!isWindowAttached) return null
        val targetMode = if (expand) OverlayWindowMode.EXPANDED else OverlayWindowMode.COMPACT
        if (current.mode == targetMode) return current
        val next = current.copy(mode = targetMode)
        return if (surface.updateOverlayWindow(next)) {
            activeState = next
            next
        } else {
            surface.removeOverlayWindow()
            isWindowAttached = false
            activeState = null
            null
        }
    }

    @Synchronized
    fun dismissActiveOverlay(): String? {
        val sid = activeState?.data?.sessionId
        if (isWindowAttached || activeState != null) {
            surface.removeOverlayWindow()
        }
        isWindowAttached = false
        activeState = null
        return sid
    }

    @Synchronized
    fun removeForStop(stopSessionId: String): Boolean {
        val currentSid = activeState?.data?.sessionId
        if (!JoDeOverlayEvaluator.shouldRemoveOverlayForStop(stopSessionId, currentSid)) {
            return false
        }
        surface.removeOverlayWindow()
        isWindowAttached = false
        activeState = null
        return true
    }

    @Synchronized
    fun removeIfExpired(nowMonoMs: Long): String? {
        val current = activeState ?: return null
        if (nowMonoMs < current.boundedDeadlineMonoMs) {
            return null
        }
        val expiredSid = current.data.sessionId
        surface.removeOverlayWindow()
        isWindowAttached = false
        activeState = null
        return expiredSid
    }

    @Synchronized
    fun enforceCapability(capability: OverlayCapabilitySnapshot): String? {
        val current = activeState ?: return null
        if (capability.supported && capability.canDrawOverlays && capability.featureEnabled) {
            return null
        }
        val sid = current.data.sessionId
        surface.removeOverlayWindow()
        isWindowAttached = false
        activeState = null
        return sid
    }
}
