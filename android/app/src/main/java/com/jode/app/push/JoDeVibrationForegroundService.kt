package com.jode.app.push

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.jode.app.MainActivity
import com.jode.app.R
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min

/**
 * Foreground Service managing sustained receiver-only vibration when the app is open,
 * backgrounded, screen-locked, or swiped from Recents. Hard-capped at 120 seconds.
 */
class JoDeVibrationForegroundService : Service() {
    private lateinit var storage: JoDePushStorage
    private lateinit var handlerThread: HandlerThread
    private lateinit var vibHandler: Handler
    private val mainHandler = Handler(Looper.getMainLooper())
    private val verifyExecutor = Executors.newSingleThreadExecutor()
    private val sessionGeneration = AtomicLong(0L)
    private val wakeLockGuard = Any()

    @Volatile
    private var isDestroyed = false

    @Volatile
    private var isPromotedForeground = false

    @Volatile
    private var timeoutHandled = false

    @Volatile
    private var isVibratingConfirmed = false

    private var verifyWakeLock: PowerManager.WakeLock? = null
    private var verifyWakeLockGen: Long = 0L
    private var waveWakeLock: PowerManager.WakeLock? = null
    private var vibrator: Vibrator? = null
    private var loopGeneration: Long = 0L
    private var activeSessionId: String? = null
    private var trackedSessionId: String? = null
    private var trackedFirstSeenMonotonicMs: Long? = null
    private var activeStopRunnable: Runnable? = null
    private var userPresentReceiverRegistered = false

    private val userPresentReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_USER_PRESENT) {
                JoDeOverlayController.refreshPresentationFromActiveSession(applicationContext)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        isDestroyed = false
        isPromotedForeground = false
        timeoutHandled = false
        activeInstance = this
        storage = JoDePushStorage(applicationContext)
        handlerThread = HandlerThread("JoDeVibThread").apply { start() }
        vibHandler = Handler(handlerThread.looper)
        vibrator = resolveVibratorStatic(applicationContext)
        JoDeNotificationChannels.ensureAllChannels(applicationContext)
        JoDeOverlayController.initApplicationContext(applicationContext)
        try {
            ContextCompat.registerReceiver(
                this,
                userPresentReceiver,
                IntentFilter(Intent.ACTION_USER_PRESENT),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            userPresentReceiverRegistered = true
        } catch (_: Exception) {
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        val sessionId = intent?.getStringExtra(EXTRA_SESSION_ID).orEmpty()

        when (action) {
            ACTION_STOP -> {
                val allowGlobal = intent?.getBooleanExtra(EXTRA_ALLOW_GLOBAL_STOP, false) == true
                if (sessionId.isNotEmpty()) {
                    storage.markSessionEnded(sessionId, System.currentTimeMillis())
                }
                if (
                    JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                        stopSessionId = sessionId,
                        activeSession = storage.getActiveSession(),
                        pendingSession = storage.getPendingSession(),
                        allowGlobalStopWhenEmpty = allowGlobal,
                    )
                ) {
                    storage.recordDiagnostic("SVC_STOP_CMD", sessionId, "startId=$startId,global=$allowGlobal")
                    sessionGeneration.incrementAndGet()
                    teardownAndStop(sessionId, stopStartId = startId)
                } else {
                    storage.recordDiagnostic("SVC_STOP_IGNORED", sessionId, "active=${activeSessionId.orEmpty()}")
                }
                return START_NOT_STICKY
            }

            ACTION_VERIFY_AND_START,
            ACTION_VERIFY_AND_UPDATE_RHYTHM -> {
                val serviceOnStartMonoMs = SystemClock.elapsedRealtime()
                val isNewStart = action == ACTION_VERIFY_AND_START
                timeoutHandled = false
                if (isNewStart && sessionId.isNotEmpty()) {
                    storage.updateReceiverTimingTrace(sessionId) { prev ->
                        prev.copy(serviceOnStartMonoMs = prev.serviceOnStartMonoMs ?: serviceOnStartMonoMs)
                    }
                }

                // Preserve existing active notification details if updating an already-active session
                val currentActive = storage.getActiveSession()
                val alreadyActiveSame = sessionId.isNotEmpty() && activeSessionId == sessionId && currentActive?.sessionId == sessionId
                val promoTitle = if (alreadyActiveSame) {
                    if (currentActive!!.senderIdentityVisible) "${currentActive.senderDisplayName} sent a touch" else "JoDe • Private Touch"
                } else {
                    "JoDe"
                }
                val promoBody = if (alreadyActiveSame && storage.isPreviewEnabled()) {
                    currentActive!!.customMessage
                } else if (alreadyActiveSame) {
                    "Continuous wave active"
                } else {
                    "Syncing incoming touch..."
                }

                promoteToForeground(
                    sessionId = sessionId,
                    title = promoTitle,
                    body = promoBody,
                    visibility = NotificationCompat.VISIBILITY_PRIVATE
                )
                isPromotedForeground = true

                // Duplicate START for an already active session must not restart/extend vibration
                if (isNewStart && sessionId.isNotEmpty() && activeSessionId == sessionId) {
                    storage.recordDiagnostic("SVC_DUP_START_IGNORED", sessionId, "startId=$startId")
                    return START_NOT_STICKY
                }

                if (sessionId.isEmpty() || storage.isSessionEnded(sessionId)) {
                    if (activeSessionId == null || (sessionId.isNotEmpty() && activeSessionId == sessionId)) {
                        storage.recordDiagnostic("SVC_INVALID_OR_ENDED", sessionId, "empty_or_ended")
                        sessionGeneration.incrementAndGet()
                        teardownAndStop(sessionId, stopStartId = startId)
                    } else {
                        storage.recordDiagnostic("SVC_STALE_CMD_IGNORED", sessionId, "active=${activeSessionId.orEmpty()}")
                    }
                    return START_NOT_STICKY
                }

                storage.recordDiagnostic(
                    if (isNewStart) "SVC_VERIFY_START" else "SVC_VERIFY_RHYTHM",
                    sessionId,
                    "startId=$startId"
                )

                val gen = if (trackedSessionId != sessionId) {
                    trackedSessionId = sessionId
                    trackedFirstSeenMonotonicMs = SystemClock.elapsedRealtime()
                    sessionGeneration.incrementAndGet()
                } else {
                    if (trackedFirstSeenMonotonicMs == null) {
                        trackedFirstSeenMonotonicMs = SystemClock.elapsedRealtime()
                    }
                    sessionGeneration.get()
                }

                // Dedicated verification WakeLock exceeds VERIFY_TOTAL_TIMEOUT_MS so Render Free
                // cold starts never lose CPU wake mid-HTTP and always release in finally().
                val wlGen = acquireVerifyWakeLock(VERIFY_WAKELOCK_MS)
                verifyExecutor.execute {
                    handleVerifyAndRun(
                        sessionId = sessionId,
                        isNewStart = isNewStart,
                        generation = gen,
                        verifyWakeLockToken = wlGen,
                        startId = startId,
                    )
                }
                return START_NOT_STICKY
            }

            else -> {
                storage.recordDiagnostic("SVC_UNKNOWN_ACTION", sessionId, action.orEmpty())
                if (activeSessionId == null) {
                    teardownAndStop("", stopStartId = startId)
                }
                return START_NOT_STICKY
            }
        }
    }

    // Android 14 (API 34) shortService timeout callback
    override fun onTimeout(startId: Int) {
        handleServiceTimeout(startId)
        super.onTimeout(startId)
    }

    // Android 15+ (API 35+) foreground service timeout callback
    override fun onTimeout(startId: Int, fgsType: Int) {
        handleServiceTimeout(startId)
        super.onTimeout(startId, fgsType)
    }

    @Synchronized
    private fun handleServiceTimeout(startId: Int) {
        if (timeoutHandled || isDestroyed) return
        timeoutHandled = true
        val sid = activeSessionId
            ?: trackedSessionId
            ?: storage.getActiveSession()?.sessionId
            ?: storage.getPendingSession()?.sessionId
            ?: ""
        Log.w(TAG, "SERVICE_TIMEOUT sessionId=$sid startId=$startId")
        storage.recordDiagnostic("SERVICE_TIMEOUT", sid, "startId=$startId")
        if (sid.isNotEmpty()) {
            storage.markSessionEnded(sid, System.currentTimeMillis())
        }
        sessionGeneration.incrementAndGet()
        teardownAndStop(sid, stopStartId = startId)
    }

    override fun onDestroy() {
        val lastSid = activeSessionId ?: trackedSessionId.orEmpty()
        Log.i(TAG, "SERVICE_DESTROYED sessionId=$lastSid timeoutHandled=$timeoutHandled")
        if (::storage.isInitialized) {
            storage.recordDiagnostic("SERVICE_DESTROYED", lastSid, "timeout=$timeoutHandled")
            storage.setConfirmedVibrationSessionId(null)
        }
        if (lastSid.isNotEmpty() && activeInstance === this) {
            JoDeOverlayController.removeForStop(
                context = applicationContext,
                sessionId = lastSid,
                diagnosticEvent = if (timeoutHandled) "OVERLAY_REMOVED_EXPIRY" else "OVERLAY_REMOVED_STOP",
            )
        }
        if (userPresentReceiverRegistered) {
            try {
                unregisterReceiver(userPresentReceiver)
            } catch (_: Exception) {
            }
            userPresentReceiverRegistered = false
        }
        isDestroyed = true
        isPromotedForeground = false
        isVibratingConfirmed = false
        if (activeInstance === this) {
            activeInstance = null
        }
        sessionGeneration.incrementAndGet()
        cancelVibrationLoop()
        releaseAllWakeLocks()
        verifyExecutor.shutdownNow()
        handlerThread.quitSafely()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun handleVerifyAndRun(
        sessionId: String,
        isNewStart: Boolean,
        generation: Long,
        verifyWakeLockToken: Long,
        startId: Int,
    ) {
        try {
            if (isDestroyed || generation != sessionGeneration.get() || storage.isSessionEnded(sessionId)) {
                if (isNewStart && storage.getPendingSession()?.sessionId == sessionId) {
                    storage.setPendingSession(null)
                }
                mainHandler.post {
                    if (!isDestroyed && generation == sessionGeneration.get() && (activeSessionId == null || activeSessionId == sessionId)) {
                        teardownAndStop(sessionId, stopStartId = startId)
                    }
                }
                return
            }

            val uid = storage.getCurrentUid()
            if (uid.isNullOrBlank()) {
                if (isNewStart && storage.getPendingSession()?.sessionId == sessionId) {
                    storage.setPendingSession(null)
                }
                mainHandler.post {
                    if (!isDestroyed && generation == sessionGeneration.get()) {
                        teardownAndStop(sessionId, stopStartId = startId)
                    }
                }
                return
            }

            val verifyStartMonoMs = SystemClock.elapsedRealtime()
            storage.updateReceiverTimingTrace(sessionId) { prev ->
                prev.copy(verifyStartMonoMs = prev.verifyStartMonoMs ?: verifyStartMonoMs)
            }
            val verifyResult = JoDeBackendClient.verifySession(
                workerBaseUrl = storage.getWorkerBaseUrl(),
                sessionId = sessionId,
                uid = uid,
                deviceId = storage.getDeviceId(),
                deviceSecret = storage.getDeviceAuthSecret(),
            )
            val verifyEndMonoMs = SystemClock.elapsedRealtime()

            if (isDestroyed || generation != sessionGeneration.get()) {
                if (isNewStart && storage.getPendingSession()?.sessionId == sessionId) {
                    storage.setPendingSession(null)
                }
                return
            }

            when (verifyResult) {
                is BackendVerifyResult.DeniedOrEnded -> {
                    Log.w(TAG, "VERIFY_DENIED sessionId=$sessionId http=${verifyResult.httpStatus} reason=${verifyResult.reason}")
                    storage.recordDiagnostic("VERIFY_DENIED", sessionId, "http=${verifyResult.httpStatus}:${verifyResult.reason}")
                    if (isNewStart && storage.getPendingSession()?.sessionId == sessionId) {
                        storage.setPendingSession(null)
                    }
                    if (verifyResult.httpStatus == 409 || verifyResult.httpStatus == 410 || verifyResult.httpStatus == 403) {
                        storage.markSessionEnded(sessionId, System.currentTimeMillis())
                    }
                    JoDePushVibrationModule.emitNativeSessionChanged(
                        sessionId = sessionId,
                        status = "verify_denied",
                        vibratingConfirmed = false,
                        detail = verifyResult.reason,
                    )
                    mainHandler.post {
                        if (!isDestroyed && generation == sessionGeneration.get() && (activeSessionId == null || activeSessionId == sessionId)) {
                            teardownAndStop(sessionId, stopStartId = startId)
                        }
                    }
                }

                is BackendVerifyResult.NetworkError -> {
                    val abortService = JoDeSessionEvaluator.shouldAbortOnVerifyNetworkError(
                        isNewStart = isNewStart,
                        activeSessionId = activeSessionId,
                        targetSessionId = sessionId,
                    )
                    if (!abortService) {
                        // Never kill an already-verified active session because a rhythm update had a transient network error
                        Log.w(TAG, "VERIFY_NET_ERR_PRESERVED sessionId=$sessionId reason=${verifyResult.reason}")
                        storage.recordDiagnostic("VERIFY_NET_ERR_PRESERVED", sessionId, verifyResult.reason)
                        return
                    }

                    Log.w(TAG, "VERIFY_NET_ERR_STOP sessionId=$sessionId reason=${verifyResult.reason}")
                    storage.recordDiagnostic("VERIFY_NET_ERR_STOP", sessionId, verifyResult.reason)
                    if (isNewStart && storage.getPendingSession()?.sessionId == sessionId) {
                        storage.setPendingSession(null)
                    }
                    JoDePushVibrationModule.emitNativeSessionChanged(
                        sessionId = sessionId,
                        status = "verify_failed",
                        vibratingConfirmed = false,
                        detail = verifyResult.reason,
                    )
                    mainHandler.post {
                        if (!isDestroyed && generation == sessionGeneration.get() && (activeSessionId == null || activeSessionId == sessionId)) {
                            teardownAndStop(sessionId, stopStartId = startId)
                        }
                    }
                }

                is BackendVerifyResult.Verified -> {
                    storage.updateReceiverTimingTrace(sessionId) { prev ->
                        prev.copy(
                            createdAtUtcMs = prev.createdAtUtcMs ?: verifyResult.snapshot.createdAtMs,
                            verifyEndMonoMs = prev.verifyEndMonoMs ?: verifyEndMonoMs,
                            verifyHttpRoundTripMs = prev.verifyHttpRoundTripMs ?: verifyResult.verifyRoundTripMs,
                            verifyWorkerTotalMs = prev.verifyWorkerTotalMs ?: verifyResult.snapshot.verifyWorkerTotalMs,
                            verifyWorkerDbMs = prev.verifyWorkerDbMs ?: verifyResult.snapshot.verifyDbMs,
                        )
                    }
                    val action = JoDeSessionEvaluator.reconcileVerifiedSession(
                        verified = verifyResult.snapshot,
                        localUid = uid,
                        nowMs = System.currentTimeMillis(),
                        store = storage,
                        allowActivateNewSession = isNewStart,
                    )

                    mainHandler.post {
                        if (isDestroyed || generation != sessionGeneration.get()) {
                            return@post
                        }
                        when (action) {
                            is EvaluatedAction.VerifyAndStart -> {
                                if (storage.isSessionEnded(action.payload.sessionId)) {
                                    if (activeSessionId == null || activeSessionId == action.payload.sessionId) {
                                        teardownAndStop(action.payload.sessionId, stopStartId = startId)
                                    }
                                } else {
                                    startVerifiedLoop(action.payload, action.remainingMs)
                                }
                            }
                            is EvaluatedAction.VerifyAndUpdateRhythm -> {
                                if (storage.isSessionEnded(action.payload.sessionId)) {
                                    if (activeSessionId == null || activeSessionId == action.payload.sessionId) {
                                        teardownAndStop(action.payload.sessionId, stopStartId = startId)
                                    }
                                } else {
                                    startVerifiedLoop(action.payload, action.remainingMs)
                                }
                            }
                            is EvaluatedAction.StopVibration -> {
                                if (JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                                        stopSessionId = action.sessionId,
                                        activeSession = storage.getActiveSession(),
                                        pendingSession = storage.getPendingSession(),
                                    )
                                ) {
                                    teardownAndStop(action.sessionId, stopStartId = startId)
                                }
                            }
                            is EvaluatedAction.Ignore -> {
                                if (activeSessionId == null) {
                                    teardownAndStop(sessionId, stopStartId = startId)
                                }
                            }
                        }
                    }
                }
            }
        } finally {
            releaseVerifyWakeLock(verifyWakeLockToken)
        }
    }

    private fun startVerifiedLoop(payload: IncomingPushPayload, remainingMs: Long) {
        val firstSeen = if (trackedSessionId == payload.sessionId) trackedFirstSeenMonotonicMs else null
        val boundedMs = JoDeSessionEvaluator.computeBoundedSessionRemainingMs(
            serverRemainingMs = remainingMs,
            firstSeenMonotonicMs = firstSeen,
            nowMonotonicMs = SystemClock.elapsedRealtime(),
        )
        if (boundedMs <= 0L) {
            storage.markSessionEnded(payload.sessionId, payload.sessionVersion)
            teardownAndStop(payload.sessionId)
            return
        }

        activeSessionId = payload.sessionId

        val title = if (payload.senderIdentityVisible) {
            "${payload.senderDisplayName} sent a touch"
        } else {
            "JoDe • Private Touch"
        }
        val body = if (storage.isPreviewEnabled()) {
            payload.customMessage
        } else {
            "Continuous wave active"
        }
        val lockVis = when (storage.getLockScreenVisibility()) {
            "secret" -> NotificationCompat.VISIBILITY_SECRET
            "private" -> NotificationCompat.VISIBILITY_PRIVATE
            else -> NotificationCompat.VISIBILITY_PUBLIC
        }

        try {
            NotificationManagerCompat.from(this).cancel(FALLBACK_NOTIFICATION_ID)
        } catch (_: Exception) {
        }

        promoteToForeground(
            sessionId = payload.sessionId,
            title = title,
            body = body,
            visibility = lockVis
        )

        scheduleSafetyStop(payload.sessionId, boundedMs)

        if (!storage.isVibrationEnabled()) {
            isVibratingConfirmed = false
            storage.setConfirmedVibrationSessionId(null)
            cancelVibrationLoop()
            releaseWaveWakeLock()
            Log.i(TAG, "VIB_MUTED sessionId=${payload.sessionId} reason=vibration_disabled")
            storage.recordDiagnostic("VIB_MUTED", payload.sessionId, "vibration_disabled")
            JoDePushVibrationModule.emitNativeSessionChanged(
                sessionId = payload.sessionId,
                status = "active_muted",
                vibratingConfirmed = false,
                detail = "vibration_disabled",
            )
            presentOverlayForVerifiedSession(
                payload = payload,
                remainingMs = boundedMs,
                isVibratingConfirmed = false,
                statusDetail = "vibration_disabled",
            )
            return
        }

        val vib = vibrator
        if (vib == null || !vib.hasVibrator()) {
            isVibratingConfirmed = false
            storage.setConfirmedVibrationSessionId(null)
            cancelVibrationLoop()
            releaseWaveWakeLock()
            Log.w(TAG, "VIB_UNAVAILABLE sessionId=${payload.sessionId} reason=no_vibrator")
            storage.recordDiagnostic("VIB_UNAVAILABLE", payload.sessionId, "no_vibrator")
            JoDePushVibrationModule.emitNativeSessionChanged(
                sessionId = payload.sessionId,
                status = "no_vibrator",
                vibratingConfirmed = false,
                detail = "no_vibrator",
            )
            presentOverlayForVerifiedSession(
                payload = payload,
                remainingMs = boundedMs,
                isVibratingConfirmed = false,
                statusDetail = "no_vibrator",
            )
            return
        }

        acquireWaveWakeLock(boundedMs + 2000L)
        beginPatternLoop(
            rhythmId = payload.rhythmId,
            intensityId = payload.intensityId
        )
        val vibrationStartedUtcMs = System.currentTimeMillis()
        val vibrationStartedMonoMs = SystemClock.elapsedRealtime()
        isVibratingConfirmed = true
        storage.setConfirmedVibrationSessionId(payload.sessionId)
        Log.i(TAG, "VIB_STARTED sessionId=${payload.sessionId} rhythm=${payload.rhythmId} intensity=${payload.intensityId} remainingMs=$boundedMs")
        storage.recordDiagnostic("VIB_STARTED", payload.sessionId, "${payload.rhythmId}:${payload.intensityId}:${boundedMs}ms")
        runCatching {
            val completedTrace = storage.updateReceiverTimingTrace(payload.sessionId) { prev ->
                prev.copy(
                    createdAtUtcMs = prev.createdAtUtcMs ?: payload.createdAtMs,
                    workerDispatchedAtUtcMs = prev.workerDispatchedAtUtcMs ?: payload.workerDispatchedAtMs,
                    vibrationStartedUtcMs = prev.vibrationStartedUtcMs ?: vibrationStartedUtcMs,
                    vibrationStartedMonoMs = prev.vibrationStartedMonoMs ?: vibrationStartedMonoMs,
                )
            }
            if (completedTrace != null) {
                val summary = JoDeSessionEvaluator.buildReceiverDiagnosticSummary(
                    trace = completedTrace,
                    clockOffsetMs = storage.getClockOffsetMs(),
                )
                Log.i(TAG, summary)
                val receiverTotal = JoDeSessionEvaluator.monotonicDurationMs(
                    completedTrace.fcmReceivedMonoMs,
                    completedTrace.vibrationStartedMonoMs,
                )
                val verifyMs = completedTrace.verifyHttpRoundTripMs
                    ?: JoDeSessionEvaluator.monotonicDurationMs(
                        completedTrace.verifyStartMonoMs,
                        completedTrace.verifyEndMonoMs,
                    )
                storage.recordDiagnostic(
                    "RECEIVER_TIMING",
                    payload.sessionId,
                    "recvToVib=${receiverTotal ?: -1}ms,verifyHttp=${verifyMs ?: -1}ms,verifySrv=${completedTrace.verifyWorkerTotalMs ?: -1}ms"
                )
            }
        }
        JoDePushVibrationModule.emitNativeSessionChanged(
            sessionId = payload.sessionId,
            status = "active",
            vibratingConfirmed = true,
            detail = "${payload.rhythmId}:${payload.intensityId}",
        )
        presentOverlayForVerifiedSession(
            payload = payload,
            remainingMs = boundedMs,
            isVibratingConfirmed = true,
            statusDetail = "vibrating",
        )
    }

    private fun presentOverlayForVerifiedSession(
        payload: IncomingPushPayload,
        remainingMs: Long,
        isVibratingConfirmed: Boolean,
        statusDetail: String,
    ) {
        val uiData = OverlaySessionUiData(
            sessionId = payload.sessionId,
            sessionVersion = payload.sessionVersion,
            senderDisplayName = payload.senderDisplayName,
            senderIdentityVisible = payload.senderIdentityVisible,
            customMessage = payload.customMessage,
            rhythmId = payload.rhythmId,
            intensityId = payload.intensityId,
            previewEnabled = storage.isPreviewEnabled(),
            isVibratingConfirmed = isVibratingConfirmed,
            statusDetail = statusDetail,
            createdAtMs = payload.createdAtMs,
            expiresAtMs = payload.expiresAtMs,
        )
        JoDeOverlayController.presentIncomingSession(
            context = applicationContext,
            data = uiData,
            remainingMs = remainingMs,
        )
    }

    private fun beginPatternLoop(rhythmId: String, intensityId: String) {
        cancelVibrationLoop()
        val generation = ++loopGeneration
        val steps = JoDeVibrationPatterns.stepsFor(rhythmId, intensityId)
        if (steps.isEmpty()) return

        fun runStep(stepIndex: Int) {
            if (generation != loopGeneration) return
            val step = steps[stepIndex]
            triggerOneShotPulse(step.vibrateMs)

            val nextIndex = (stepIndex + 1) % steps.size
            val delayMs = max(40L, step.vibrateMs + step.pauseMs)
            vibHandler.postDelayed({ runStep(nextIndex) }, delayMs)
        }

        vibHandler.post { runStep(0) }
    }

    private fun triggerOneShotPulse(vibrateMs: Long) {
        triggerNotificationPulse(vibrator, vibrateMs)
    }

    private fun cancelVibrationLoop() {
        loopGeneration += 1L
        if (::vibHandler.isInitialized) {
            vibHandler.removeCallbacksAndMessages(null)
        }
        try {
            vibrator?.cancel()
        } catch (_: Exception) {
        }
    }

    private fun scheduleSafetyStop(sessionId: String, delayMs: Long) {
        activeStopRunnable?.let { mainHandler.removeCallbacks(it) }
        val stopTask = Runnable {
            storage.markSessionEnded(sessionId, System.currentTimeMillis())
            teardownAndStop(sessionId)
        }
        activeStopRunnable = stopTask
        mainHandler.postDelayed(stopTask, delayMs)
    }

    private fun acquireVerifyWakeLock(durationMs: Long): Long {
        synchronized(wakeLockGuard) {
            releaseWakeLockInstance(verifyWakeLock)
            verifyWakeLock = null
            val token = ++verifyWakeLockGen
            try {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return token
                verifyWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JoDe:VerifyWakeLock")
                    .apply {
                        setReferenceCounted(false)
                        acquire(durationMs)
                    }
            } catch (_: Exception) {
            }
            return token
        }
    }

    private fun releaseVerifyWakeLock(expectedToken: Long? = null) {
        synchronized(wakeLockGuard) {
            if (expectedToken != null && expectedToken != verifyWakeLockGen) {
                return
            }
            releaseWakeLockInstance(verifyWakeLock)
            verifyWakeLock = null
        }
    }

    private fun acquireWaveWakeLock(durationMs: Long) {
        synchronized(wakeLockGuard) {
            releaseWakeLockInstance(waveWakeLock)
            waveWakeLock = null
            try {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
                waveWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JoDe:RemoteWaveWakeLock")
                    .apply {
                        setReferenceCounted(false)
                        acquire(durationMs)
                    }
            } catch (_: Exception) {
            }
        }
    }

    private fun releaseWaveWakeLock() {
        synchronized(wakeLockGuard) {
            releaseWakeLockInstance(waveWakeLock)
            waveWakeLock = null
        }
    }

    private fun releaseAllWakeLocks() {
        synchronized(wakeLockGuard) {
            verifyWakeLockGen += 1L
            releaseWakeLockInstance(verifyWakeLock)
            verifyWakeLock = null
            releaseWakeLockInstance(waveWakeLock)
            waveWakeLock = null
        }
    }

    private fun releaseWakeLockInstance(wl: PowerManager.WakeLock?) {
        try {
            if (wl != null && wl.isHeld) {
                wl.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun teardownAndStop(sessionId: String, stopStartId: Int? = null) {
        activeStopRunnable?.let { mainHandler.removeCallbacks(it) }
        activeStopRunnable = null
        cancelVibrationLoop()
        releaseAllWakeLocks()
        isVibratingConfirmed = false

        val closedId = sessionId.ifEmpty { activeSessionId.orEmpty() }
        storage.recordDiagnostic("SVC_TEARDOWN", closedId, "startId=${stopStartId ?: -1}")
        if (closedId.isNotEmpty()) {
            JoDeOverlayController.removeForStop(
                context = applicationContext,
                sessionId = closedId,
                diagnosticEvent = if (timeoutHandled) "OVERLAY_REMOVED_EXPIRY" else "OVERLAY_REMOVED_STOP",
            )
        }
        if (closedId.isNotEmpty() && storage.getActiveSession()?.sessionId == closedId) {
            storage.setActiveSession(null)
        }
        if (closedId.isNotEmpty() && storage.getPendingSession()?.sessionId == closedId) {
            storage.setPendingSession(null)
        }
        if (closedId.isEmpty() || storage.getConfirmedVibrationSessionId() == closedId) {
            storage.setConfirmedVibrationSessionId(null)
        }
        if (sessionId.isEmpty() || activeSessionId == closedId) {
            activeSessionId = null
        }
        if (sessionId.isEmpty() || trackedSessionId == closedId) {
            trackedSessionId = null
            trackedFirstSeenMonotonicMs = null
        }

        if (closedId.isNotEmpty()) {
            JoDePushVibrationModule.emitNativeSessionChanged(
                sessionId = closedId,
                status = "ended",
                vibratingConfirmed = false,
                detail = "teardown",
            )
        }

        isPromotedForeground = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        if (stopStartId != null && stopStartId > 0) {
            stopSelf(stopStartId)
        } else {
            stopSelf()
        }
    }

    private fun requestStopFromOutside(sessionId: String) {
        cancelVibrationLoop()
        releaseAllWakeLocks()
        sessionGeneration.incrementAndGet()
        mainHandler.post {
            if (!isDestroyed) {
                teardownAndStop(sessionId)
            }
        }
    }

    private fun promoteToForeground(
        sessionId: String,
        title: String,
        body: String,
        visibility: Int,
    ) {
        val notification = buildNotification(sessionId, title, body, visibility)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun buildNotification(
        sessionId: String,
        title: String,
        body: String,
        visibility: Int,
    ): Notification {
        // Route ongoing Foreground Service status notification to silent `background_service` channel
        return createWaveNotification(
            context = this,
            channelId = JoDeNotificationChannels.CHANNEL_BACKGROUND_SERVICE,
            sessionId = sessionId,
            title = title,
            body = body,
            visibility = visibility,
            ongoing = true,
            silent = true,
        )
    }

    companion object {
        private const val TAG = "JoDeVibration"
        const val CHANNEL_ID_WAVE = "jode_touch_wave"
        const val NOTIFICATION_ID = 4401
        const val FALLBACK_NOTIFICATION_ID = 4402
        const val VERIFY_WAKELOCK_MS = JoDeBackendClient.VERIFY_TOTAL_TIMEOUT_MS.toLong() + 5_000L

        const val ACTION_VERIFY_AND_START = "com.jode.app.push.VERIFY_AND_START"
        const val ACTION_VERIFY_AND_UPDATE_RHYTHM = "com.jode.app.push.VERIFY_AND_UPDATE_RHYTHM"
        const val ACTION_STOP = "com.jode.app.push.STOP"
        const val EXTRA_SESSION_ID = "sessionId"
        const val EXTRA_ALLOW_GLOBAL_STOP = "allowGlobalStop"

        @Volatile
        private var activeInstance: JoDeVibrationForegroundService? = null

        fun isActivelyVibratingFor(sessionId: String): Boolean {
            val inst = activeInstance ?: return false
            return !inst.isDestroyed && inst.activeSessionId == sessionId && inst.isVibratingConfirmed
        }

        /**
         * Triggers verification & native vibration from the foreground React Native app
         * (e.g., when a touch arrives while JoDe is open or after tapping a fallback notification).
         */
        fun startFromAppForeground(context: Context, sessionId: String): Pair<Boolean, String> {
            if (sessionId.isBlank()) {
                return Pair(false, "empty_session_id")
            }
            val storage = JoDePushStorage(context)
            if (storage.isSessionEnded(sessionId)) {
                storage.recordDiagnostic("FG_START_SKIPPED", sessionId, "session_ended")
                return Pair(false, "session_ended")
            }

            val inst = activeInstance
            val action = if (inst != null && !inst.isDestroyed && inst.activeSessionId == sessionId) {
                ACTION_VERIFY_AND_UPDATE_RHYTHM
            } else {
                ACTION_VERIFY_AND_START
            }

            val svcIntent = Intent(context.applicationContext, JoDeVibrationForegroundService::class.java).apply {
                this.action = action
                putExtra(EXTRA_SESSION_ID, sessionId)
            }

            return try {
                ContextCompat.startForegroundService(context.applicationContext, svcIntent)
                val reqMonoMs = SystemClock.elapsedRealtime()
                storage.updateReceiverTimingTrace(sessionId) { prev ->
                    prev.copy(fgsStartRequestedMonoMs = prev.fgsStartRequestedMonoMs ?: reqMonoMs)
                }
                Log.i(TAG, "FG_START_REQUESTED sessionId=$sessionId action=${action.substringAfterLast('.')}")
                storage.recordDiagnostic("FG_START_REQUESTED", sessionId, action.substringAfterLast('.'))
                Pair(true, action.substringAfterLast('.'))
            } catch (e: Exception) {
                val isFgsDenied = (
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                        e is ForegroundServiceStartNotAllowedException
                    ) || e is IllegalStateException
                if (!isFgsDenied) {
                    storage.recordDiagnostic("FG_START_ERROR", sessionId, e.javaClass.simpleName)
                    throw e
                }
                Log.w(TAG, "FG_START_DENIED sessionId=$sessionId err=${e.javaClass.simpleName}")
                storage.recordDiagnostic("FG_START_DENIED", sessionId, e.javaClass.simpleName)
                Pair(false, e.javaClass.simpleName)
            }
        }

        fun stopImmediately(
            context: Context,
            sessionId: String,
            allowGlobalStop: Boolean = false,
        ) {
            val storage = JoDePushStorage(context)
            if (sessionId.isEmpty() && !allowGlobalStop) {
                Log.w(TAG, "STOP_IGNORED_EMPTY reason=blank_session_id_without_global_flag")
                storage.recordDiagnostic("STOP_IGNORED_EMPTY", "", "prevented_blind_stop")
                return
            }

            if (sessionId.isNotEmpty()) {
                storage.markSessionEnded(sessionId, System.currentTimeMillis())
            } else if (allowGlobalStop) {
                storage.setActiveSession(null)
                storage.setPendingSession(null)
                storage.setConfirmedVibrationSessionId(null)
            }

            val shouldStopService = JoDeSessionEvaluator.shouldStopForegroundServiceForSession(
                stopSessionId = sessionId,
                activeSession = storage.getActiveSession(),
                pendingSession = storage.getPendingSession(),
                allowGlobalStopWhenEmpty = allowGlobalStop,
            )
            if (!shouldStopService) {
                storage.recordDiagnostic("STOP_IGNORED_STALE", sessionId, "newer_session_active")
                return
            }

            storage.recordDiagnostic("STOP_EXECUTED", sessionId, "global=$allowGlobalStop")
            try {
                NotificationManagerCompat.from(context).cancel(FALLBACK_NOTIFICATION_ID)
            } catch (_: Exception) {
            }

            val instance = activeInstance
            if (instance != null && instance.isPromotedForeground) {
                instance.requestStopFromOutside(sessionId)
                return
            }

            if (instance != null) {
                instance.cancelVibrationLoop()
                return
            }

            if (allowGlobalStop) {
                try {
                    context.stopService(Intent(context, JoDeVibrationForegroundService::class.java))
                } catch (_: Exception) {
                }
            }
        }

        fun showFallbackTouchNotification(context: Context, payload: IncomingPushPayload) {
            val storage = JoDePushStorage(context)
            if (storage.isSessionEnded(payload.sessionId)) return

            JoDeNotificationChannels.ensureAllChannels(context)

            val title = if (payload.senderIdentityVisible) {
                "${payload.senderDisplayName} sent a touch"
            } else {
                "JoDe • Private Touch"
            }
            val body = if (storage.isPreviewEnabled()) {
                "${payload.customMessage} • Tap to open"
            } else {
                "Tap to open JoDe to respond"
            }
            val lockVis = when (storage.getLockScreenVisibility()) {
                "secret" -> NotificationCompat.VISIBILITY_SECRET
                "private" -> NotificationCompat.VISIBILITY_PRIVATE
                else -> NotificationCompat.VISIBILITY_PUBLIC
            }

            // Route fallback user alerts to `incoming_touches` so user sound/vibration settings apply
            val notification = createWaveNotification(
                context = context,
                channelId = JoDeNotificationChannels.CHANNEL_INCOMING_TOUCHES,
                sessionId = payload.sessionId,
                title = title,
                body = body,
                visibility = lockVis,
                ongoing = false,
                silent = false,
            )

            try {
                NotificationManagerCompat.from(context).notify(
                    FALLBACK_NOTIFICATION_ID,
                    notification
                )
            } catch (_: SecurityException) {
            } catch (_: Exception) {
            }
        }

        private fun triggerNotificationPulse(vib: Vibrator?, vibrateMs: Long) {
            if (vib == null || !vib.hasVibrator()) return
            val safeMs = max(1L, vibrateMs)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    val attrs = VibrationAttributes.createForUsage(VibrationAttributes.USAGE_NOTIFICATION)
                    vib.vibrate(
                        VibrationEffect.createOneShot(safeMs, VibrationEffect.DEFAULT_AMPLITUDE),
                        attrs
                    )
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val audioAttrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                    @Suppress("DEPRECATION")
                    vib.vibrate(
                        VibrationEffect.createOneShot(safeMs, VibrationEffect.DEFAULT_AMPLITUDE),
                        audioAttrs
                    )
                } else {
                    val audioAttrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                    @Suppress("DEPRECATION")
                    vib.vibrate(safeMs, audioAttrs)
                }
            } catch (_: Exception) {
            }
        }

        private fun createWaveNotification(
            context: Context,
            channelId: String,
            sessionId: String,
            title: String,
            body: String,
            visibility: Int,
            ongoing: Boolean,
            silent: Boolean,
        ): Notification {
            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(JoDeNotificationChannels.EXTRA_NAV_TARGET, "touch")
                if (sessionId.isNotEmpty()) {
                    putExtra(EXTRA_SESSION_ID, sessionId)
                }
            }
            val openPending = PendingIntent.getActivity(
                context,
                if (sessionId.isNotEmpty()) ("open:$sessionId").hashCode() else 0,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val builder = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setOngoing(ongoing)
                .setAutoCancel(!ongoing)
                .setSilent(silent)
                .setOnlyAlertOnce(true)
                .setPriority(
                    if (channelId == JoDeNotificationChannels.CHANNEL_INCOMING_TOUCHES) {
                        NotificationCompat.PRIORITY_HIGH
                    } else {
                        NotificationCompat.PRIORITY_LOW
                    }
                )
                .setCategory(
                    if (channelId == JoDeNotificationChannels.CHANNEL_INCOMING_TOUCHES) {
                        NotificationCompat.CATEGORY_MESSAGE
                    } else {
                        NotificationCompat.CATEGORY_SERVICE
                    }
                )
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setVisibility(visibility)
                .setContentIntent(openPending)

            if (sessionId.isNotEmpty()) {
                val stopIntent = Intent(context, StopTouchReceiver::class.java).apply {
                    action = StopTouchReceiver.ACTION_STOP_FROM_NOTIFICATION
                    putExtra(StopTouchReceiver.EXTRA_SESSION_ID, sessionId)
                }
                val stopPending = PendingIntent.getBroadcast(
                    context,
                    ("stop:$sessionId").hashCode(),
                    stopIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                builder.addAction(0, "Stop", stopPending)
            }

            return builder.build()
        }

        private fun ensureNotificationChannel(context: Context) {
            JoDeNotificationChannels.ensureAllChannels(context)
        }

        private fun resolveVibratorStatic(context: Context): Vibrator? {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
        }
    }
}
