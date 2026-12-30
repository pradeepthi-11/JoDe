package com.jode.app.push

import android.app.ActivityManager
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Receives high-priority FCM data messages even when JoDe is backgrounded,
 * screen-locked, or swiped from Recents. Validates sender exclusion,
 * expiry, version ordering, and Android 12+ background-start exemptions
 * before delegating to the Foreground Service (or fallback notification).
 */
class JoDeFirebaseMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        val storage = JoDePushStorage(applicationContext)
        storage.savePendingFcmToken(token)
        JoDePushVibrationModule.emitTokenRefresh(token)
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        val fcmReceivedUtcMs = System.currentTimeMillis()
        val fcmReceivedMonoMs = SystemClock.elapsedRealtime()
        val data = remoteMessage.data
        if (data.isEmpty()) return

        val storage = JoDePushStorage(applicationContext)
        if (data["type"]?.trim() == "FRIEND_REQUEST") {
            handleFriendRequestMessage(data, storage)
            return
        }

        val payload = JoDeSessionEvaluator.parsePushData(data)
        if (payload == null) {
            Log.w(TAG, "FCM_IGNORED reason=malformed_payload")
            storage.recordDiagnostic("FCM_IGNORED", "", "malformed_payload")
            return
        }

        val localUid = storage.getCurrentUid()
        val nowMs = fcmReceivedUtcMs + storage.getClockOffsetMs()
        val decision = JoDeSessionEvaluator.evaluateIncomingPush(payload, localUid, nowMs, storage)
        val evalCompletedMonoMs = SystemClock.elapsedRealtime()

        when (decision) {
            is EvaluatedAction.Ignore -> {
                Log.i(TAG, "FCM_IGNORED sessionId=${payload.sessionId} type=${payload.type} reason=${decision.reason}")
                storage.recordDiagnostic("FCM_IGNORED", payload.sessionId, "${payload.type}:${decision.reason}")
                return
            }

            is EvaluatedAction.StopVibration -> {
                Log.i(TAG, "FCM_STOP sessionId=${decision.sessionId} reason=${decision.reason}")
                storage.recordDiagnostic("FCM_STOP", decision.sessionId, decision.reason)
                JoDeOverlayController.removeForStop(
                    context = applicationContext,
                    sessionId = decision.sessionId,
                    diagnosticEvent = "OVERLAY_REMOVED_STOP",
                )
                JoDeVibrationForegroundService.stopImmediately(
                    context = applicationContext,
                    sessionId = decision.sessionId,
                    allowGlobalStop = false,
                )
                JoDePushVibrationModule.emitNativeSessionChanged(decision.sessionId, "ended")
            }

            is EvaluatedAction.VerifyAndStart -> {
                storage.updateReceiverTimingTrace(payload.sessionId) { prev ->
                    prev.copy(
                        createdAtUtcMs = payload.createdAtMs,
                        workerDispatchedAtUtcMs = payload.workerDispatchedAtMs ?: prev.workerDispatchedAtUtcMs,
                        fcmReceivedUtcMs = fcmReceivedUtcMs,
                        fcmReceivedMonoMs = fcmReceivedMonoMs,
                        evalCompletedMonoMs = evalCompletedMonoMs,
                    )
                }
                Log.i(TAG, "FCM_START sessionId=${payload.sessionId} priority=${remoteMessage.priority}")
                storage.recordDiagnostic("FCM_START", payload.sessionId, "priority=${remoteMessage.priority}")
                launchForegroundOrFallback(
                    remoteMessage = remoteMessage,
                    storage = storage,
                    payload = decision.payload,
                    action = JoDeVibrationForegroundService.ACTION_VERIFY_AND_START,
                )
            }

            is EvaluatedAction.VerifyAndUpdateRhythm -> {
                Log.i(TAG, "FCM_RHYTHM_UPDATE sessionId=${payload.sessionId} rhythm=${payload.rhythmId}")
                storage.recordDiagnostic("FCM_RHYTHM_UPDATE", payload.sessionId, "rhythm=${payload.rhythmId}")
                launchForegroundOrFallback(
                    remoteMessage = remoteMessage,
                    storage = storage,
                    payload = decision.payload,
                    action = JoDeVibrationForegroundService.ACTION_VERIFY_AND_UPDATE_RHYTHM,
                )
            }
        }
    }

    private fun launchForegroundOrFallback(
        remoteMessage: RemoteMessage,
        storage: JoDePushStorage,
        payload: IncomingPushPayload,
        action: String,
    ) {
        val isHighPriority = remoteMessage.priority == RemoteMessage.PRIORITY_HIGH
        val inFg = isAppInForeground()
        val strategy = JoDeSessionEvaluator.decideFcmLaunchStrategy(
            isHighPriorityFcm = isHighPriority,
            isAppInForeground = inFg,
        )

        if (strategy == FgsStartMode.FALLBACK_NOTIFICATION) {
            Log.w(TAG, "FCM_FALLBACK sessionId=${payload.sessionId} reason=priority_${remoteMessage.priority}_bg")
            storage.recordDiagnostic("FGS_START_RESTRICTED", payload.sessionId, "priority=${remoteMessage.priority},fg=$inFg")
            storage.recordDiagnostic("FALLBACK_NOTIFICATION_USED", payload.sessionId, "priority_downgraded_bg")
            handleStartFallback(storage, payload)
            return
        }

        val svcIntent = Intent(applicationContext, JoDeVibrationForegroundService::class.java).apply {
            this.action = action
            putExtra(JoDeVibrationForegroundService.EXTRA_SESSION_ID, payload.sessionId)
        }

        try {
            ContextCompat.startForegroundService(applicationContext, svcIntent)
            val fgsRequestedMonoMs = SystemClock.elapsedRealtime()
            storage.updateReceiverTimingTrace(payload.sessionId) { prev ->
                prev.copy(fgsStartRequestedMonoMs = prev.fgsStartRequestedMonoMs ?: fgsRequestedMonoMs)
            }
            storage.recordDiagnostic("FGS_REQUESTED", payload.sessionId, action.substringAfterLast('.'))
        } catch (e: Exception) {
            val isFgsDenied = (
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    e is ForegroundServiceStartNotAllowedException
                ) || e is IllegalStateException
            if (!isFgsDenied) {
                storage.recordDiagnostic("FGS_START_ERROR", payload.sessionId, e.javaClass.simpleName)
                throw e
            }
            Log.w(TAG, "FCM_FGS_DENIED sessionId=${payload.sessionId} err=${e.javaClass.simpleName}")
            storage.recordDiagnostic("FGS_START_RESTRICTED", payload.sessionId, e.javaClass.simpleName)
            storage.recordDiagnostic("FALLBACK_NOTIFICATION_USED", payload.sessionId, "fgs_denied_${e.javaClass.simpleName}")
            handleStartFallback(storage, payload)
        }
    }

    private fun handleFriendRequestMessage(
        data: Map<String, String>,
        storage: JoDePushStorage,
    ) {
        val payload = JoDeSessionEvaluator.parseFriendRequestPushData(data)
        if (payload == null) {
            Log.w(TAG, "FR_IGNORED reason=malformed_payload")
            storage.recordDiagnostic("FR_IGNORED", "", "malformed_payload")
            return
        }

        val decision = JoDeSessionEvaluator.evaluateFriendRequestPush(
            payload = payload,
            localUid = storage.getCurrentUid(),
            isAppInForeground = isAppInForeground(),
            lastNotifiedVersion = storage.getLastFriendRequestVersion(payload.requestId),
            lastDispatchId = storage.getLastFriendRequestDispatchId(payload.requestId),
        )

        when (decision) {
            is FriendRequestPushDecision.Ignore -> {
                Log.i(TAG, "FR_IGNORED requestId=${payload.requestId} reason=${decision.reason}")
                storage.recordDiagnostic("FR_IGNORED", payload.requestId, decision.reason)
            }

            is FriendRequestPushDecision.ShowNotification -> {
                val showSenderName = decision.payload.senderIdentityVisible && storage.isPreviewEnabled()
                val lockVis = when (storage.getLockScreenVisibility()) {
                    "secret" -> Notification.VISIBILITY_SECRET
                    "private" -> Notification.VISIBILITY_PRIVATE
                    else -> Notification.VISIBILITY_PUBLIC
                }
                storage.markFriendRequestNotified(
                    requestId = decision.payload.requestId,
                    version = decision.payload.requestVersion,
                    dispatchId = decision.payload.dispatchId,
                )
                JoDeNotificationChannels.showFriendRequestNotification(
                    context = applicationContext,
                    requestId = decision.payload.requestId,
                    senderName = decision.payload.senderDisplayName,
                    senderIdentityVisible = showSenderName,
                    lockscreenVisibility = lockVis,
                )
                Log.i(TAG, "FR_NOTIFIED requestId=${decision.payload.requestId} visible=$showSenderName")
                storage.recordDiagnostic("FR_NOTIFIED", decision.payload.requestId, "visible=$showSenderName")
            }
        }
    }

    private fun handleStartFallback(storage: JoDePushStorage, payload: IncomingPushPayload) {
        if (storage.getPendingSession()?.sessionId == payload.sessionId) {
            storage.setPendingSession(null)
        }
        JoDeVibrationForegroundService.showFallbackTouchNotification(applicationContext, payload)
        JoDePushVibrationModule.emitNativeSessionChanged(payload.sessionId, "pending_open")
    }

    private fun isAppInForeground(): Boolean {
        val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        val appProcesses = am.runningAppProcesses ?: return false
        val pkg = applicationContext.packageName
        for (proc in appProcesses) {
            if (proc.processName == pkg &&
                proc.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
            ) {
                return true
            }
        }
        return false
    }

    companion object {
        private const val TAG = "JoDeVibration"
    }
}
