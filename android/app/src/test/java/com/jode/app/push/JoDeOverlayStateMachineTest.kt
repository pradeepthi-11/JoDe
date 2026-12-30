package com.jode.app.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeOverlaySurface : OverlaySurfacePort {
    var failNextShow: Boolean = false
    var failNextUpdate: Boolean = false
    var showCalls: Int = 0
    var updateCalls: Int = 0
    var removeCalls: Int = 0
    var attached: Boolean = false
    var lastState: OverlayRenderState? = null

    override fun showOverlayWindow(renderState: OverlayRenderState): Boolean {
        showCalls += 1
        if (failNextShow) {
            failNextShow = false
            return false
        }
        attached = true
        lastState = renderState
        return true
    }

    override fun updateOverlayWindow(renderState: OverlayRenderState): Boolean {
        updateCalls += 1
        if (failNextUpdate) {
            failNextUpdate = false
            return false
        }
        lastState = renderState
        return true
    }

    override fun removeOverlayWindow() {
        removeCalls += 1
        attached = false
        lastState = null
    }
}

class JoDeOverlayStateMachineTest {
    private val enabledCap = JoDeOverlayEvaluator.evaluateCapability(
        androidApiLevel = 34,
        isLowRamDevice = false,
        canDrawOverlays = true,
        featureEnabled = true,
        settingsIntentAvailable = true,
    )

    private val deniedCap = JoDeOverlayEvaluator.evaluateCapability(
        androidApiLevel = 34,
        isLowRamDevice = false,
        canDrawOverlays = false,
        featureEnabled = true,
        settingsIntentAvailable = true,
    )

    private fun sampleSession(
        sessionId: String = "sess_overlay_1",
        version: Long = 100L,
        rhythmId: String = "pulse",
        senderVisible: Boolean = true,
        vibratingConfirmed: Boolean = true,
    ) = OverlaySessionUiData(
        sessionId = sessionId,
        sessionVersion = version,
        senderDisplayName = if (senderVisible) "Maya" else "Private Touch",
        senderIdentityVisible = senderVisible,
        customMessage = "Thinking of you!",
        rhythmId = rhythmId,
        intensityId = "medium",
        previewEnabled = true,
        isVibratingConfirmed = vibratingConfirmed,
        statusDetail = if (vibratingConfirmed) "vibrating" else "vibration_disabled",
        createdAtMs = 1_765_900_000_000L,
        expiresAtMs = 1_765_900_120_000L,
    )

    @Test
    fun scenario1_to_3_overlayPermissionGrantedDeniedAndRevoked() {
        assertEquals(OverlayCapabilityState.ENABLED, enabledCap.state)
        assertTrue(enabledCap.supported)
        assertTrue(enabledCap.canDrawOverlays)

        assertEquals(OverlayCapabilityState.NOT_ENABLED, deniedCap.state)
        assertTrue(deniedCap.supported)
        assertFalse(deniedCap.canDrawOverlays)

        val lowRamUnavailable = JoDeOverlayEvaluator.evaluateCapability(
            androidApiLevel = 34,
            isLowRamDevice = true,
            canDrawOverlays = false,
            featureEnabled = true,
            settingsIntentAvailable = true,
        )
        assertEquals(OverlayCapabilityState.UNAVAILABLE, lowRamUnavailable.state)
        assertFalse(lowRamUnavailable.supported)

        val preOreoUnavailable = JoDeOverlayEvaluator.evaluateCapability(
            androidApiLevel = 25,
            isLowRamDevice = false,
            canDrawOverlays = false,
            featureEnabled = true,
            settingsIntentAvailable = true,
        )
        assertEquals(OverlayCapabilityState.UNAVAILABLE, preOreoUnavailable.state)

        // Revoked after grant
        val surface = FakeOverlaySurface()
        val sm = JoDeOverlayStateMachine(surface)
        val outcome = sm.presentSession(
            data = sampleSession(),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 1_000L,
            remainingMs = 120_000L,
        )
        assertTrue(outcome.overlayVisible)
        assertEquals(1, surface.showCalls)

        val revokedSid = sm.enforceCapability(deniedCap)
        assertEquals("sess_overlay_1", revokedSid)
        assertFalse(sm.isOverlayShowing())
        assertFalse(surface.attached)
    }

    @Test
    fun scenario4_to_6_incomingSessionEnabledDisabledAndFallbackNotification() {
        val surface = FakeOverlaySurface()
        val sm = JoDeOverlayStateMachine(surface)

        // Disabled -> uses existing notification path cleanly without showing overlay
        val disabledOutcome = sm.presentSession(
            data = sampleSession(),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = deniedCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 1_000L,
            remainingMs = 120_000L,
        )
        assertEquals(IncomingPresentationMode.NOTIFICATION_ONLY, disabledOutcome.presentationMode)
        assertFalse(disabledOutcome.overlayVisible)
        assertTrue(disabledOutcome.usedFallbackNotification)
        assertEquals("FALLBACK_NOTIFICATION_USED", disabledOutcome.diagnosticEvent)
        assertEquals(0, surface.showCalls)

        // Enabled -> shows compact floating overlay
        val enabledOutcome = sm.presentSession(
            data = sampleSession(),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 2_000L,
            remainingMs = 119_000L,
        )
        assertEquals(IncomingPresentationMode.FLOATING_OVERLAY, enabledOutcome.presentationMode)
        assertTrue(enabledOutcome.overlayVisible)
        assertFalse(enabledOutcome.usedFallbackNotification)
        assertEquals(OverlayWindowMode.COMPACT, sm.getActiveState()?.mode)
        assertEquals(1, surface.showCalls)
    }

    @Test
    fun scenario7_expandAndCollapseReuseSingleWindowAndPreserveSession() {
        val surface = FakeOverlaySurface()
        val sm = JoDeOverlayStateMachine(surface)

        sm.presentSession(
            data = sampleSession(rhythmId = "steady"),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 5_000L,
            remainingMs = 120_000L,
        )
        assertEquals(1, surface.showCalls)
        assertEquals(OverlayWindowMode.COMPACT, sm.getActiveState()?.mode)

        // Expand resizes SAME window (updateOverlayWindow, never a second showOverlayWindow)
        val expanded = sm.toggleExpanded(true)
        assertNotNull(expanded)
        assertEquals(OverlayWindowMode.EXPANDED, expanded?.mode)
        assertEquals("sess_overlay_1", expanded?.data?.sessionId)
        assertEquals(1, surface.showCalls)
        assertEquals(1, surface.updateCalls)

        // Rhythm update preserves expanded state and updates in place
        val rhythmOutcome = sm.presentSession(
            data = sampleSession(version = 101L, rhythmId = "rapid"),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 8_000L,
            remainingMs = 117_000L,
        )
        assertTrue(rhythmOutcome.overlayVisible)
        assertEquals("OVERLAY_UPDATED", rhythmOutcome.diagnosticEvent)
        assertEquals(OverlayWindowMode.EXPANDED, sm.getActiveState()?.mode)
        assertEquals("rapid", sm.getActiveState()?.data?.rhythmId)
        assertEquals(1, surface.showCalls)
        assertEquals(2, surface.updateCalls)

        // Collapse returns to compact using same window
        val collapsed = sm.toggleExpanded(false)
        assertEquals(OverlayWindowMode.COMPACT, collapsed?.mode)
        assertEquals(1, surface.showCalls)
        assertEquals(3, surface.updateCalls)
    }

    @Test
    fun scenario8_to_11_duplicateStart_staleStop_validStop_andExpiry() {
        val surface = FakeOverlaySurface()
        val sm = JoDeOverlayStateMachine(surface)

        sm.presentSession(
            data = sampleSession(sessionId = "sess_new_2", version = 200L),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 10_000L,
            remainingMs = 120_000L,
        )
        assertEquals(1, surface.showCalls)

        // Duplicate / stale version START does not create a second window or downgrade version
        val dupOutcome = sm.presentSession(
            data = sampleSession(sessionId = "sess_new_2", version = 199L),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 11_000L,
            remainingMs = 119_000L,
        )
        assertEquals("OVERLAY_STALE_UPDATE_IGNORED", dupOutcome.diagnosticEvent)
        assertEquals(1, surface.showCalls)
        assertTrue(sm.isOverlayShowing())

        // Stale STOP for older session must NEVER remove newer session's overlay
        assertFalse(sm.removeForStop("sess_old_1"))
        assertFalse(sm.removeForStop(""))
        assertTrue(sm.isOverlayShowing())

        // Valid STOP for active session removes immediately
        assertTrue(sm.removeForStop("sess_new_2"))
        assertFalse(sm.isOverlayShowing())
        assertFalse(surface.attached)

        // Expiry at 120-second ceiling removes overlay
        sm.presentSession(
            data = sampleSession(sessionId = "sess_exp_3", version = 300L),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 50_000L,
            remainingMs = 60_000L,
        )
        assertTrue(sm.isOverlayShowing())
        assertNull(sm.removeIfExpired(109_999L))
        assertEquals("sess_exp_3", sm.removeIfExpired(110_000L))
        assertFalse(sm.isOverlayShowing())
    }

    @Test
    fun scenario12_dismissRemovesOverlayWithoutStoppingVibration() {
        val surface = FakeOverlaySurface()
        val sm = JoDeOverlayStateMachine(surface)
        val vibStore = InMemorySessionStateStore()
        vibStore.setActiveSession(
            ActiveSessionState(
                sessionId = "sess_vib_keep",
                sessionVersion = 100L,
                rhythmId = "pulse",
                intensityId = "medium",
                senderIdentityVisible = true,
                senderDisplayName = "Maya",
                customMessage = "Hello",
                expiresAtMs = 1_765_900_120_000L,
            )
        )

        sm.presentSession(
            data = sampleSession(sessionId = "sess_vib_keep"),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 1_000L,
            remainingMs = 120_000L,
        )
        assertTrue(sm.isOverlayShowing())

        // User taps Dismiss -> overlay closes, active vibration session stays intact
        val dismissedId = sm.dismissActiveOverlay()
        assertEquals("sess_vib_keep", dismissedId)
        assertFalse(sm.isOverlayShowing())
        assertNotNull(vibStore.getActiveSession())
        assertFalse(vibStore.isSessionEnded("sess_vib_keep"))

        // Subsequent rhythm update while dismissed keeps overlay hidden (respects dismissal)
        val afterDismissOutcome = sm.presentSession(
            data = sampleSession(sessionId = "sess_vib_keep", version = 101L, rhythmId = "rapid"),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = true,
            nowMonoMs = 5_000L,
            remainingMs = 115_000L,
        )
        assertFalse(afterDismissOutcome.overlayVisible)
        assertEquals(IncomingPresentationMode.NOTIFICATION_ONLY, afterDismissOutcome.presentationMode)
    }

    @Test
    fun scenario13_to_15_appForeground_overlayAttachFailure_andLockscreenRespect() {
        val surface = FakeOverlaySurface()
        val sm = JoDeOverlayStateMachine(surface)

        // Scenario 13: JoDe foregrounded -> uses in-app expanded UI instead of external overlay
        val fgOutcome = sm.presentSession(
            data = sampleSession(sessionId = "sess_fg_1"),
            isAppForeground = true,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 1_000L,
            remainingMs = 120_000L,
        )
        assertEquals(IncomingPresentationMode.IN_APP_EXPANDED, fgOutcome.presentationMode)
        assertFalse(fgOutcome.overlayVisible)
        assertEquals(0, surface.showCalls)

        // Scenario 14: WindowManager fails to attach -> graceful fallback notification, no crash
        surface.failNextShow = true
        val failOutcome = sm.presentSession(
            data = sampleSession(sessionId = "sess_fail_2"),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 2_000L,
            remainingMs = 119_000L,
        )
        assertEquals("OVERLAY_CREATE_FAILED", failOutcome.diagnosticEvent)
        assertEquals(IncomingPresentationMode.NOTIFICATION_ONLY, failOutcome.presentationMode)
        assertTrue(failOutcome.usedFallbackNotification)
        assertFalse(sm.isOverlayShowing())
        assertFalse(surface.attached)

        // Scenario 15: Device locked -> does not attempt to bypass lock screen, retains notification
        val lockedOutcome = sm.presentSession(
            data = sampleSession(sessionId = "sess_locked_3"),
            isAppForeground = false,
            isDeviceLocked = true,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 3_000L,
            remainingMs = 118_000L,
        )
        assertEquals(IncomingPresentationMode.NOTIFICATION_ONLY, lockedOutcome.presentationMode)
        assertTrue(lockedOutcome.usedFallbackNotification)
        assertEquals("device_locked", lockedOutcome.diagnosticDetail)

        // Permission disabled mid-session while overlay active
        sm.presentSession(
            data = sampleSession(sessionId = "sess_live_4"),
            isAppForeground = false,
            isDeviceLocked = false,
            capability = enabledCap,
            sessionEnded = false,
            overlayDismissed = false,
            nowMonoMs = 4_000L,
            remainingMs = 117_000L,
        )
        assertTrue(sm.isOverlayShowing())
        val featureTurnedOffCap = JoDeOverlayEvaluator.evaluateCapability(
            androidApiLevel = 34,
            isLowRamDevice = false,
            canDrawOverlays = true,
            featureEnabled = false,
            settingsIntentAvailable = true,
        )
        assertEquals(OverlayCapabilityState.NOT_ENABLED, featureTurnedOffCap.state)
        assertEquals("sess_live_4", sm.enforceCapability(featureTurnedOffCap))
        assertFalse(sm.isOverlayShowing())
    }
}
