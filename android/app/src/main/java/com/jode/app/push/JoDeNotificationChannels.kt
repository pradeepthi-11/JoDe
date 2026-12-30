package com.jode.app.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.jode.app.MainActivity
import com.jode.app.R

data class NotificationCategorySpec(
    val id: String,
    val name: String,
    val description: String,
    val defaultImportance: Int,
    val defaultSoundEnabled: Boolean,
    val defaultVibrationEnabled: Boolean,
    val defaultLockscreenVisibility: Int,
)

data class ChannelInspectionSnapshot(
    val id: String,
    val name: String,
    val description: String,
    val enabled: Boolean,
    val importance: Int,
    val importanceLabel: String,
    val vibrationEnabled: Boolean,
    val soundEnabled: Boolean,
    val lockscreenVisibility: Int,
    val lockscreenVisibilityLabel: String,
)

/**
 * Central manager for JoDe's Android NotificationChannels.
 *
 * Compatibility guarantees (Android 8–15+):
 * - Registers user-facing Incoming Touches + Friend Requests channels plus the internal
 *   Background Service channel required by Android for the vibration foreground service.
 * - Never deletes or recreates existing channels on installed devices so user customizations stay intact.
 * - Preserves the legacy `jode_touch_wave` channel untouched for backward compatibility.
 * - Keeps notification-channel vibration completely independent of JoDe's remote wave engine.
 */
object JoDeNotificationChannels {
    const val CHANNEL_INCOMING_TOUCHES = "incoming_touches"
    const val CHANNEL_FRIEND_REQUESTS = "friend_requests"
    const val CHANNEL_BACKGROUND_SERVICE = "background_service"
    const val LEGACY_CHANNEL_WAVE = "jode_touch_wave"

    const val EXTRA_NAV_TARGET = "jode_nav_target"
    const val EXTRA_SESSION_ID = "sessionId"
    const val EXTRA_REQUEST_ID = "requestId"

    private const val TAG_FRIEND_REQUEST = "jode_friend_req_"

    val VISIBLE_CHANNEL_IDS: Set<String> = setOf(
        CHANNEL_INCOMING_TOUCHES,
        CHANNEL_FRIEND_REQUESTS,
    )

    val ALL_SPECS: List<NotificationCategorySpec> = listOf(
        NotificationCategorySpec(
            id = CHANNEL_INCOMING_TOUCHES,
            name = "Incoming Touches",
            description = "Alerts when a friend sends an incoming touch wave",
            defaultImportance = NotificationManager.IMPORTANCE_HIGH,
            defaultSoundEnabled = true,
            defaultVibrationEnabled = true,
            defaultLockscreenVisibility = Notification.VISIBILITY_PRIVATE,
        ),
        NotificationCategorySpec(
            id = CHANNEL_FRIEND_REQUESTS,
            name = "Friend Requests",
            description = "Notifications for new friend requests and responses",
            defaultImportance = NotificationManager.IMPORTANCE_DEFAULT,
            defaultSoundEnabled = true,
            defaultVibrationEnabled = true,
            defaultLockscreenVisibility = Notification.VISIBILITY_PRIVATE,
        ),
        NotificationCategorySpec(
            id = CHANNEL_BACKGROUND_SERVICE,
            name = "Background Service",
            description = "Ongoing status notification while JoDe receives an active wave",
            defaultImportance = NotificationManager.IMPORTANCE_LOW,
            defaultSoundEnabled = false,
            defaultVibrationEnabled = false,
            defaultLockscreenVisibility = Notification.VISIBILITY_PRIVATE,
        ),
    )

    fun ensureAllChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val defaultSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val audioAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        for (spec in ALL_SPECS) {
            // Never recreate or mutate a channel that already exists so user settings stay intact
            if (mgr.getNotificationChannel(spec.id) != null) {
                continue
            }
            val channel = NotificationChannel(spec.id, spec.name, spec.defaultImportance).apply {
                description = spec.description
                enableVibration(spec.defaultVibrationEnabled)
                if (spec.defaultSoundEnabled && defaultSoundUri != null) {
                    setSound(defaultSoundUri, audioAttrs)
                } else {
                    setSound(null, null)
                }
                lockscreenVisibility = spec.defaultLockscreenVisibility
            }
            mgr.createNotificationChannel(channel)
        }
    }

    fun inspectChannelStates(context: Context): List<ChannelInspectionSnapshot> {
        val visibleSpecs = ALL_SPECS.filter { it.id in VISIBLE_CHANNEL_IDS }
        val appEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return visibleSpecs.map { spec ->
                buildChannelSnapshot(
                    spec = spec,
                    appNotificationsEnabled = appEnabled,
                    channelImportance = spec.defaultImportance,
                    channelVibrationEnabled = spec.defaultVibrationEnabled,
                    channelSoundEnabled = spec.defaultSoundEnabled,
                    channelLockscreenVisibility = spec.defaultLockscreenVisibility,
                )
            }
        }

        ensureAllChannels(context)
        val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        return visibleSpecs.map { spec ->
            val existing = mgr?.getNotificationChannel(spec.id)
            if (existing == null) {
                buildChannelSnapshot(
                    spec = spec,
                    appNotificationsEnabled = appEnabled,
                    channelImportance = NotificationManager.IMPORTANCE_NONE,
                    channelVibrationEnabled = false,
                    channelSoundEnabled = false,
                    channelLockscreenVisibility = spec.defaultLockscreenVisibility,
                )
            } else {
                buildChannelSnapshot(
                    spec = spec,
                    appNotificationsEnabled = appEnabled,
                    channelImportance = existing.importance,
                    channelVibrationEnabled = existing.shouldVibrate(),
                    channelSoundEnabled = existing.sound != null,
                    channelLockscreenVisibility = existing.lockscreenVisibility,
                )
            }
        }
    }

    fun buildChannelSnapshot(
        spec: NotificationCategorySpec,
        appNotificationsEnabled: Boolean,
        channelImportance: Int,
        channelVibrationEnabled: Boolean,
        channelSoundEnabled: Boolean,
        channelLockscreenVisibility: Int,
    ): ChannelInspectionSnapshot {
        val isChannelEnabled = appNotificationsEnabled && channelImportance != NotificationManager.IMPORTANCE_NONE
        return ChannelInspectionSnapshot(
            id = spec.id,
            name = spec.name,
            description = spec.description,
            enabled = isChannelEnabled,
            importance = channelImportance,
            importanceLabel = importanceLabel(channelImportance),
            vibrationEnabled = isChannelEnabled && channelVibrationEnabled,
            soundEnabled = isChannelEnabled && channelSoundEnabled,
            lockscreenVisibility = channelLockscreenVisibility,
            lockscreenVisibilityLabel = visibilityLabel(channelLockscreenVisibility),
        )
    }

    fun importanceLabel(importance: Int): String = when (importance) {
        NotificationManager.IMPORTANCE_NONE -> "Blocked"
        NotificationManager.IMPORTANCE_MIN -> "Min (Silent)"
        NotificationManager.IMPORTANCE_LOW -> "Low (Silent)"
        NotificationManager.IMPORTANCE_DEFAULT -> "Default"
        NotificationManager.IMPORTANCE_HIGH,
        NotificationManager.IMPORTANCE_MAX -> "High (Pop on screen)"
        else -> "Default"
    }

    fun visibilityLabel(visibility: Int): String = when (visibility) {
        Notification.VISIBILITY_PUBLIC -> "Show content"
        Notification.VISIBILITY_PRIVATE -> "Hide sensitive"
        Notification.VISIBILITY_SECRET -> "Hidden on lock screen"
        -1000 -> "System default"
        else -> "Hide sensitive"
    }

    fun formatFriendRequestNotificationText(
        senderName: String,
        senderIdentityVisible: Boolean = true,
    ): Pair<String, String> {
        val safeName = if (senderIdentityVisible) senderName.trim() else ""
        val title = "New Friend Request"
        val body = if (safeName.isNotEmpty()) {
            "$safeName sent you a friend request."
        } else {
            "Someone sent you a friend request."
        }
        return Pair(title, body)
    }

    fun showFriendRequestNotification(
        context: Context,
        requestId: String,
        senderName: String,
        senderIdentityVisible: Boolean = true,
        lockscreenVisibility: Int = Notification.VISIBILITY_PRIVATE,
    ) {
        if (requestId.isBlank()) return
        ensureAllChannels(context)
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_NAV_TARGET, "requests")
            putExtra(EXTRA_REQUEST_ID, requestId)
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            ("req:$requestId").hashCode(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val (title, body) = formatFriendRequestNotificationText(
            senderName = senderName,
            senderIdentityVisible = senderIdentityVisible,
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_FRIEND_REQUESTS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setVisibility(lockscreenVisibility)
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(pendingIntent)
            .build()

        postSafely(context, "$TAG_FRIEND_REQUEST$requestId", ("fr:$requestId").hashCode(), notification)
    }

    private fun postSafely(context: Context, tag: String, id: Int, notification: Notification) {
        try {
            NotificationManagerCompat.from(context).notify(tag, id, notification)
        } catch (_: SecurityException) {
        } catch (_: Exception) {
        }
    }
}
