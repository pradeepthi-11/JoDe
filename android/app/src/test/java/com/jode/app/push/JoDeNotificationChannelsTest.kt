package com.jode.app.push

import android.app.Notification
import android.app.NotificationManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JoDeNotificationChannelsTest {

    @Test
    fun activeChannels_haveRequiredIdsNamesDefaults_andHideInternalServiceFromUi() {
        val ids = JoDeNotificationChannels.ALL_SPECS.map { it.id }
        assertEquals(
            listOf(
                "incoming_touches",
                "friend_requests",
                "background_service",
            ),
            ids,
        )
        assertEquals(
            setOf("incoming_touches", "friend_requests"),
            JoDeNotificationChannels.VISIBLE_CHANNEL_IDS,
        )
        assertEquals("jode_touch_wave", JoDeNotificationChannels.LEGACY_CHANNEL_WAVE)

        val incoming = JoDeNotificationChannels.ALL_SPECS.first { it.id == "incoming_touches" }
        assertEquals("Incoming Touches", incoming.name)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, incoming.defaultImportance)
        assertEquals(Notification.VISIBILITY_PRIVATE, incoming.defaultLockscreenVisibility)
        assertTrue(incoming.defaultSoundEnabled)
        assertTrue(incoming.defaultVibrationEnabled)

        val friends = JoDeNotificationChannels.ALL_SPECS.first { it.id == "friend_requests" }
        assertEquals("Friend Requests", friends.name)
        assertEquals(NotificationManager.IMPORTANCE_DEFAULT, friends.defaultImportance)
        assertTrue(friends.defaultSoundEnabled)
        assertTrue(friends.defaultVibrationEnabled)

        // Internal foreground service channel remains LOW importance, silent, and excluded from UI list
        val bgService = JoDeNotificationChannels.ALL_SPECS.first { it.id == "background_service" }
        assertEquals("Background Service", bgService.name)
        assertEquals(NotificationManager.IMPORTANCE_LOW, bgService.defaultImportance)
        assertFalse(bgService.defaultSoundEnabled)
        assertFalse(bgService.defaultVibrationEnabled)
        assertFalse(JoDeNotificationChannels.VISIBLE_CHANNEL_IDS.contains(bgService.id))
    }

    @Test
    fun channelSnapshots_reflectExternalChannelChanges_andAppWideDisable() {
        val incomingSpec = JoDeNotificationChannels.ALL_SPECS.first { it.id == "incoming_touches" }
        val friendsSpec = JoDeNotificationChannels.ALL_SPECS.first { it.id == "friend_requests" }

        // 1. Incoming Touches vibration disabled, sound still enabled
        val vibOff = JoDeNotificationChannels.buildChannelSnapshot(
            spec = incomingSpec,
            appNotificationsEnabled = true,
            channelImportance = NotificationManager.IMPORTANCE_HIGH,
            channelVibrationEnabled = false,
            channelSoundEnabled = true,
            channelLockscreenVisibility = Notification.VISIBILITY_PUBLIC,
        )
        assertTrue(vibOff.enabled)
        assertFalse(vibOff.vibrationEnabled)
        assertTrue(vibOff.soundEnabled)

        // 2. Incoming Touches sound disabled, vibration still enabled
        val soundOff = JoDeNotificationChannels.buildChannelSnapshot(
            spec = incomingSpec,
            appNotificationsEnabled = true,
            channelImportance = NotificationManager.IMPORTANCE_HIGH,
            channelVibrationEnabled = true,
            channelSoundEnabled = false,
            channelLockscreenVisibility = Notification.VISIBILITY_PRIVATE,
        )
        assertTrue(soundOff.enabled)
        assertTrue(soundOff.vibrationEnabled)
        assertFalse(soundOff.soundEnabled)
        assertEquals("Hide sensitive", soundOff.lockscreenVisibilityLabel)

        // 3. Friend Requests channel disabled individually (IMPORTANCE_NONE)
        val friendsBlocked = JoDeNotificationChannels.buildChannelSnapshot(
            spec = friendsSpec,
            appNotificationsEnabled = true,
            channelImportance = NotificationManager.IMPORTANCE_NONE,
            channelVibrationEnabled = true,
            channelSoundEnabled = true,
            channelLockscreenVisibility = Notification.VISIBILITY_PRIVATE,
        )
        assertFalse(friendsBlocked.enabled)
        assertFalse(friendsBlocked.vibrationEnabled)
        assertFalse(friendsBlocked.soundEnabled)
        assertEquals("Blocked", friendsBlocked.importanceLabel)

        // 4. App-wide notifications disabled completely blocks every channel cleanly
        val appBlocked = JoDeNotificationChannels.buildChannelSnapshot(
            spec = incomingSpec,
            appNotificationsEnabled = false,
            channelImportance = NotificationManager.IMPORTANCE_HIGH,
            channelVibrationEnabled = true,
            channelSoundEnabled = true,
            channelLockscreenVisibility = Notification.VISIBILITY_PUBLIC,
        )
        assertFalse(appBlocked.enabled)
        assertFalse(appBlocked.vibrationEnabled)
        assertFalse(appBlocked.soundEnabled)
    }

    @Test
    fun remoteSessionEvaluation_andStop_remainFunctionalRegardlessOfChannelState() {
        val store = InMemorySessionStateStore()
        val senderHash = JoDeSessionEvaluator.sha256Hex("uid-alice")
        val nowMs = 1_765_950_000_000L
        val startPayload = JoDeSessionEvaluator.parsePushData(
            mapOf(
                "type" to "SESSION_START",
                "sessionId" to "sess_notif_indep_1",
                "sessionVersion" to "100",
                "senderUidHash" to senderHash,
                "senderIdentityVisible" to "true",
                "senderDisplayName" to "Alice",
                "customMessage" to "Wave check",
                "rhythmId" to "pulse",
                "intensityId" to "medium",
                "createdAtMs" to nowMs.toString(),
                "expiresAtMs" to (nowMs + 120_000L).toString(),
            )
        )
        assertNotNull(startPayload)

        val action = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = startPayload!!,
            localUid = "uid-bob",
            nowMs = nowMs + 500L,
            store = store,
        )
        assertTrue(action is EvaluatedAction.VerifyAndStart)

        val stopPayload = JoDeSessionEvaluator.parsePushData(
            mapOf(
                "type" to "SESSION_STOP",
                "sessionId" to "sess_notif_indep_1",
                "sessionVersion" to "200",
                "senderUidHash" to senderHash,
                "senderIdentityVisible" to "true",
                "senderDisplayName" to "Alice",
                "customMessage" to "Wave check",
                "rhythmId" to "pulse",
                "intensityId" to "medium",
                "createdAtMs" to nowMs.toString(),
                "expiresAtMs" to (nowMs + 120_000L).toString(),
            )
        )!!
        val stopAction = JoDeSessionEvaluator.evaluateIncomingPush(
            payload = stopPayload,
            localUid = "uid-bob",
            nowMs = nowMs + 2_000L,
            store = store,
        )
        assertTrue(stopAction is EvaluatedAction.StopVibration)
        assertTrue(store.isSessionEnded("sess_notif_indep_1"))
    }

    @Test
    fun friendRequestNotificationText_respectsPrivacyVisibility() {
        val visible = JoDeNotificationChannels.formatFriendRequestNotificationText(
            senderName = "Alice",
            senderIdentityVisible = true,
        )
        assertEquals("New Friend Request", visible.first)
        assertEquals("Alice sent you a friend request.", visible.second)

        val hidden = JoDeNotificationChannels.formatFriendRequestNotificationText(
            senderName = "Alice",
            senderIdentityVisible = false,
        )
        assertEquals("New Friend Request", hidden.first)
        assertEquals("Someone sent you a friend request.", hidden.second)

        val blankName = JoDeNotificationChannels.formatFriendRequestNotificationText(
            senderName = "  ",
            senderIdentityVisible = true,
        )
        assertEquals("New Friend Request", blankName.first)
        assertEquals("Someone sent you a friend request.", blankName.second)
    }
}
