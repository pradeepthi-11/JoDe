package com.jode.app.push

import android.app.ActivityManager
import android.app.ForegroundServiceStartNotAllowedException
import android.content.Context
import android.content.Intent
import android.os.Build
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
        val data = remoteMessage.data
        if (data.isEmpty()) return

        val payload = JoDeSessionEvaluator.parsePushData(data)
        val storage = JoDePushStorage(applicationContext)
        if (payload == null) {
            Log.w(TAG, "FCM_IGNORED reason=malformed_payload")
            storage.recordDiagnostic("FCM_IGNORED", "", "malformed_payload")
            return
        }

        val localUid = storage.getCurrentUid()
        val nowMs = System.currentTimeMillis() + storage.getClockOffsetMs()

        when (val decision = JoDeSessionEvaluator.evaluateIncomingPush(payload, localUid, nowMs, storage)) {
            is EvaluatedAction.Ignore -> {
                Log.i(TAG, "FCM_IGNORED sessionId=${payload.sessionId} type=${payload.type} reason=${decision.reason}")
                storage.recordDiagnostic("FCM_IGNORED", payload.sessionId, "${payload.type}:${decision.reason}")
                return
            }

            is EvaluatedAction.StopVibration -> {
                Log.i(TAG, "FCM_STOP sessionId=${decision.sessionId} reason=${decision.reason}")
                storage.recordDiagnostic("FCM_STOP", decision.sessionId, decision.reason)
                JoDeVibrationForegroundService.stopImmediately(
                    context = applicationContext,
                    sessionId = decision.sessionId,
                    allowGlobalStop = false,
                )
                JoDePushVibrationModule.emitNativeSessionChanged(decision.sessionId, "ended")
            }

            is EvaluatedAction.VerifyAndStart -> {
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
            storage.recordDiagnostic("FCM_FALLBACK", payload.sessionId, "priority=${remoteMessage.priority},fg=$inFg")
            handleStartFallback(storage, payload)
            return
        }

        val svcIntent = Intent(applicationContext, JoDeVibrationForegroundService::class.java).apply {
            this.action = action
            putExtra(JoDeVibrationForegroundService.EXTRA_SESSION_ID, payload.sessionId)
        }

        try {
            ContextCompat.startForegroundService(applicationContext, svcIntent)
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
            storage.recordDiagnostic("FGS_DENIED_FALLBACK", payload.sessionId, e.javaClass.simpleName)
            handleStartFallback(storage, payload)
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
