package com.jode.app.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.util.concurrent.Executors

/**
 * Handles tapping the "Stop" action directly from the lock-screen / shade notification.
 * Halts native vibration immediately (never blocked on network), records a durable
 * pending remote STOP if Render is cold-starting, and schedules a bounded JobScheduler
 * retry if the fast broadcast-window network attempt fails or times out.
 */
class StopTouchReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_STOP_FROM_NOTIFICATION) return

        val sessionId = intent.getStringExtra(EXTRA_SESSION_ID) ?: return
        executeAuthorizedStop(
            context = context,
            sessionId = sessionId,
            pendingResult = goAsync(),
            detail = "notification_stop",
        )
    }

    companion object {
        const val ACTION_STOP_FROM_NOTIFICATION = "com.jode.app.ACTION_STOP_TOUCH_NOTIFICATION"
        const val EXTRA_SESSION_ID = "sessionId"
        private val networkExecutor = Executors.newSingleThreadExecutor()

        /**
         * Single authoritative local + remote receiver STOP handler shared by the
         * notification Stop action and the expanded overlay STOP button.
         */
        fun executeAuthorizedStop(
            context: Context,
            sessionId: String,
            pendingResult: PendingResult? = null,
            detail: String = "notification_stop",
        ) {
            if (sessionId.isBlank()) {
                pendingResult?.finish()
                return
            }

            val appCtx = context.applicationContext
            val storage = JoDePushStorage(appCtx)
            val nowMs = System.currentTimeMillis()
            val existingExpiresAt = storage.getActiveSession()
                ?.takeIf { it.sessionId == sessionId }
                ?.expiresAtMs
                ?: storage.getPendingSession()
                    ?.takeIf { it.sessionId == sessionId }
                    ?.expiresAtMs
                    ?.takeIf { it != Long.MAX_VALUE }
                ?: (nowMs + JoDeVibrationPatterns.MAX_SESSION_DURATION_MS)
            val boundedDeadlineMs = minOf(existingExpiresAt, nowMs + JoDeVibrationPatterns.MAX_SESSION_DURATION_MS)

            storage.markSessionEnded(sessionId, nowMs)
            storage.enqueuePendingDeviceStop(sessionId, boundedDeadlineMs)
            JoDeOverlayController.removeForStop(appCtx, sessionId, "OVERLAY_REMOVED_STOP")

            // Stop foreground vibration immediately without waiting for network
            JoDeVibrationForegroundService.stopImmediately(
                context = appCtx,
                sessionId = sessionId,
                allowGlobalStop = false,
            )
            JoDePushVibrationModule.emitNativeSessionChanged(
                sessionId = sessionId,
                status = "ended",
                vibratingConfirmed = false,
                detail = detail,
            )

            networkExecutor.execute {
                try {
                    val status = JoDeBackendClient.sendDeviceStopWithResult(
                        workerBaseUrl = storage.getWorkerBaseUrl(),
                        sessionId = sessionId,
                        uid = storage.getCurrentUid(),
                        deviceId = storage.getDeviceId(),
                        deviceSecret = storage.getDeviceAuthSecret(),
                        connectTimeoutMs = JoDeBackendClient.STOP_CONNECT_TIMEOUT_MS,
                        readTimeoutMs = JoDeBackendClient.STOP_READ_TIMEOUT_MS,
                    )
                    when (status) {
                        DeviceStopStatus.SENT,
                        DeviceStopStatus.TERMINAL_NO_RETRY -> {
                            storage.clearPendingDeviceStop(sessionId)
                        }
                        DeviceStopStatus.RETRYABLE_FAILURE -> {
                            JoDeDeviceStopRetryJobService.schedule(appCtx)
                        }
                    }
                } finally {
                    pendingResult?.finish()
                }
            }
        }
    }
}
