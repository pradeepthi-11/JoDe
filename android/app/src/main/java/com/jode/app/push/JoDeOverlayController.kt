package com.jode.app.push

import android.app.ActivityManager
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.TextUtils
import android.transition.AutoTransition
import android.transition.TransitionManager
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.jode.app.MainActivity
import com.jode.app.R
import kotlin.math.max
import kotlin.math.min

/**
 * Manages the optional Android SYSTEM_ALERT_WINDOW floating incoming-touch card
 * (compact + expanded modes inside a single WindowManager window) styled in JoDe's
 * Coastal Neutral visual system. Never owns session authorization or stops vibration
 * unless the user explicitly taps STOP via the existing authorized STOP flow.
 */
object JoDeOverlayController {
    private const val TAG = "JoDeOverlay"

    // Exact JoDe Coastal Neutral palette tokens (matching src/constants/themes.js)
    private const val COLOR_SURFACE = 0xFFFFFFFF.toInt()
    private const val COLOR_SURFACE_TINTED = 0xFFEDF7F8.toInt()
    private const val COLOR_SURFACE_MUTED = 0xFFEFF2EE.toInt()
    private const val COLOR_BORDER = 0xFFE5ECE8.toInt()
    private const val COLOR_BORDER_STRONG = 0xFFCED9D3.toInt()
    private const val COLOR_PRIMARY = 0xFF176B60.toInt()
    private const val COLOR_BRAND_CYAN = 0xFF0AB8D8.toInt()
    private const val COLOR_PRIMARY_SOFT = 0x1A176B60
    private const val COLOR_ACCENT_SOFT = 0x22E98963
    private const val COLOR_TEXT_PRIMARY = 0xFF243B3A.toInt()
    private const val COLOR_TEXT_SECONDARY = 0xFF718581.toInt()
    private const val COLOR_TEXT_ON_PRIMARY = 0xFFFFFFFF.toInt()
    private const val COLOR_DANGER = 0xFFBD4444.toInt()

    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var appContext: Context? = null

    @Volatile
    private var startedActivityCount: Int = 0

    @Volatile
    private var lastOverlayCapabilityState: OverlayCapabilityState? = null

    private var windowManager: WindowManager? = null
    private var windowParams: WindowManager.LayoutParams? = null
    private var viewRefs: OverlayViewRefs? = null
    private var activeTickerRunning = false

    private val stateMachine = JoDeOverlayStateMachine(
        surface = object : OverlaySurfacePort {
            override fun showOverlayWindow(renderState: OverlayRenderState): Boolean {
                val ctx = appContext ?: return false
                return attachWindowOnMain(ctx, renderState)
            }

            override fun updateOverlayWindow(renderState: OverlayRenderState): Boolean {
                val ctx = appContext ?: return false
                return updateWindowOnMain(ctx, renderState)
            }

            override fun removeOverlayWindow() {
                detachWindowOnMain()
            }
        }
    )

    private val tickerRunnable = object : Runnable {
        override fun run() {
            val ctx = appContext
            if (ctx == null || !stateMachine.isOverlayShowing()) {
                activeTickerRunning = false
                return
            }

            val cap = inspectCapability(ctx)
            val revokedSid = stateMachine.enforceCapability(cap)
            if (revokedSid != null) {
                stopTicker()
                val storage = JoDePushStorage(ctx)
                storage.recordDiagnostic("OVERLAY_PERMISSION", revokedSid, "revoked_during_session:${cap.reason}")
                storage.recordDiagnostic("FALLBACK_NOTIFICATION_USED", revokedSid, "overlay_permission_revoked")
                ensureFallbackNotificationForActive(ctx, revokedSid)
                return
            }

            val expiredSid = stateMachine.removeIfExpired(SystemClock.elapsedRealtime())
            if (expiredSid != null) {
                stopTicker()
                JoDePushStorage(ctx).recordDiagnostic("OVERLAY_REMOVED_EXPIRY", expiredSid, "120s_ceiling")
                return
            }

            stateMachine.getActiveState()?.let { current ->
                viewRefs?.updateClockOnly(current)
            }

            if (stateMachine.isOverlayShowing()) {
                mainHandler.postDelayed(this, 1000L)
            } else {
                activeTickerRunning = false
            }
        }
    }

    private fun runOnMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            mainHandler.post(block)
        }
    }

    fun initApplicationContext(context: Context) {
        appContext = context.applicationContext
    }

    fun markActivityStartedCount(count: Int, context: Context) {
        appContext = context.applicationContext
        val prevFg = startedActivityCount > 0
        startedActivityCount = max(0, count)
        val nowFg = startedActivityCount > 0
        if (prevFg != nowFg) {
            onAppForegroundChanged(context.applicationContext, nowFg)
        }
    }

    fun isAppForeground(context: Context? = appContext): Boolean {
        if (startedActivityCount > 0) return true
        val ctx = context?.applicationContext ?: return false
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        val pkg = ctx.packageName
        val procs = am.runningAppProcesses ?: return false
        for (proc in procs) {
            if (proc.processName == pkg &&
                proc.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
            ) {
                return true
            }
        }
        return false
    }

    fun isDeviceLocked(context: Context): Boolean {
        val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager ?: return false
        return try {
            km.isKeyguardLocked
        } catch (_: Exception) {
            false
        }
    }

    fun canDrawOverlaysSafe(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return false
        }
        return try {
            Settings.canDrawOverlays(context)
        } catch (_: Exception) {
            false
        }
    }

    fun buildOverlaySettingsIntent(context: Context): Intent? {
        val pkg = context.packageName
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val specific = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$pkg")
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (specific.resolveActivity(context.packageManager) != null) {
                return specific
            }
            val generic = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (generic.resolveActivity(context.packageManager) != null) {
                return generic
            }
        }
        return null
    }

    fun inspectCapability(context: Context): OverlayCapabilitySnapshot {
        val ctx = context.applicationContext
        appContext = ctx
        val storage = JoDePushStorage(ctx)
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val isLowRam = try {
            am?.isLowRamDevice == true
        } catch (_: Exception) {
            false
        }
        val canDraw = canDrawOverlaysSafe(ctx)
        val settingsAvailable = buildOverlaySettingsIntent(ctx) != null
        val cap = JoDeOverlayEvaluator.evaluateCapability(
            androidApiLevel = Build.VERSION.SDK_INT,
            isLowRamDevice = isLowRam,
            canDrawOverlays = canDraw,
            featureEnabled = storage.isOverlayFeatureEnabled(),
            settingsIntentAvailable = settingsAvailable,
        )
        val prev = lastOverlayCapabilityState
        if (prev != cap.state) {
            lastOverlayCapabilityState = cap.state
            storage.recordDiagnostic("OVERLAY_PERMISSION", "", "${cap.state.wireValue}:${cap.reason}")
        }
        return cap
    }

    fun handleCapabilityChanged(context: Context) {
        val ctx = context.applicationContext
        appContext = ctx
        runOnMain {
            val cap = inspectCapability(ctx)
            val removedSid = stateMachine.enforceCapability(cap)
            if (removedSid != null) {
                stopTicker()
                val storage = JoDePushStorage(ctx)
                storage.recordDiagnostic("OVERLAY_PERMISSION", removedSid, "disabled:${cap.reason}")
                storage.recordDiagnostic("FALLBACK_NOTIFICATION_USED", removedSid, "overlay_disabled")
                ensureFallbackNotificationForActive(ctx, removedSid)
            }
        }
    }

    fun presentIncomingSession(
        context: Context,
        data: OverlaySessionUiData,
        remainingMs: Long,
    ) {
        val ctx = context.applicationContext
        appContext = ctx
        runOnMain {
            val storage = JoDePushStorage(ctx)
            val cap = inspectCapability(ctx)
            val fg = isAppForeground(ctx)
            val locked = isDeviceLocked(ctx)
            val ended = storage.isSessionEnded(data.sessionId)
            val dismissed = storage.isOverlayDismissed(data.sessionId)

            val mode = JoDeOverlayEvaluator.decidePresentationMode(
                isAppForeground = fg,
                isDeviceLocked = locked,
                capability = cap,
                sessionEnded = ended,
                overlayDismissed = dismissed,
                remainingMs = remainingMs,
            )
            if (mode == IncomingPresentationMode.FLOATING_OVERLAY && !stateMachine.isOverlayShowing()) {
                storage.recordDiagnostic("OVERLAY_CREATE_REQUESTED", data.sessionId, "fg=$fg,locked=$locked")
            }

            val outcome = stateMachine.presentSession(
                data = data,
                isAppForeground = fg,
                isDeviceLocked = locked,
                capability = cap,
                sessionEnded = ended,
                overlayDismissed = dismissed,
                nowMonoMs = SystemClock.elapsedRealtime(),
                remainingMs = remainingMs,
            )

            storage.recordDiagnostic(outcome.diagnosticEvent, data.sessionId, outcome.diagnosticDetail)
            if (outcome.overlayVisible) {
                startTickerIfNeeded()
            } else {
                stopTicker()
                if (outcome.diagnosticEvent == "OVERLAY_CREATE_FAILED") {
                    storage.recordDiagnostic("FALLBACK_NOTIFICATION_USED", data.sessionId, "create_failed")
                    ensureFallbackNotificationForActive(ctx, data.sessionId)
                }
            }
        }
    }

    fun onAppForegroundChanged(context: Context, isForeground: Boolean) {
        val ctx = context.applicationContext
        appContext = ctx
        runOnMain {
            val storage = JoDePushStorage(ctx)
            val active = storage.getActiveSession()
            if (isForeground) {
                if (stateMachine.isOverlayShowing()) {
                    val activeSid = stateMachine.getActiveState()?.data?.sessionId.orEmpty()
                    stateMachine.dismissActiveOverlay()
                    stopTicker()
                    storage.recordDiagnostic("OVERLAY_IN_APP_FOREGROUND", activeSid, "app_resumed")
                }
                return@runOnMain
            }

            if (active == null || storage.isSessionEnded(active.sessionId) || storage.isOverlayDismissed(active.sessionId)) {
                return@runOnMain
            }
            val nowMs = System.currentTimeMillis()
            val remainingMs = active.expiresAtMs - nowMs
            if (remainingMs <= 0L) {
                return@runOnMain
            }

            val uiData = OverlaySessionUiData(
                sessionId = active.sessionId,
                sessionVersion = active.sessionVersion,
                senderDisplayName = active.senderDisplayName,
                senderIdentityVisible = active.senderIdentityVisible,
                customMessage = active.customMessage,
                rhythmId = active.rhythmId,
                intensityId = active.intensityId,
                previewEnabled = storage.isPreviewEnabled(),
                isVibratingConfirmed = JoDeVibrationForegroundService.isActivelyVibratingFor(active.sessionId) ||
                    storage.getConfirmedVibrationSessionId() == active.sessionId,
                statusDetail = "",
                createdAtMs = max(0L, active.expiresAtMs - JoDeVibrationPatterns.MAX_SESSION_DURATION_MS),
                expiresAtMs = active.expiresAtMs,
            )
            presentIncomingSession(ctx, uiData, remainingMs)
        }
    }

    fun refreshPresentationFromActiveSession(context: Context) {
        val ctx = context.applicationContext
        appContext = ctx
        runOnMain {
            val storage = JoDePushStorage(ctx)
            val active = storage.getActiveSession() ?: return@runOnMain
            if (storage.isSessionEnded(active.sessionId) || storage.isOverlayDismissed(active.sessionId)) {
                return@runOnMain
            }
            val remainingMs = active.expiresAtMs - System.currentTimeMillis()
            if (remainingMs <= 0L) {
                return@runOnMain
            }
            val uiData = OverlaySessionUiData(
                sessionId = active.sessionId,
                sessionVersion = active.sessionVersion,
                senderDisplayName = active.senderDisplayName,
                senderIdentityVisible = active.senderIdentityVisible,
                customMessage = active.customMessage,
                rhythmId = active.rhythmId,
                intensityId = active.intensityId,
                previewEnabled = storage.isPreviewEnabled(),
                isVibratingConfirmed = JoDeVibrationForegroundService.isActivelyVibratingFor(active.sessionId) ||
                    storage.getConfirmedVibrationSessionId() == active.sessionId,
                statusDetail = "",
                createdAtMs = max(0L, active.expiresAtMs - JoDeVibrationPatterns.MAX_SESSION_DURATION_MS),
                expiresAtMs = active.expiresAtMs,
            )
            presentIncomingSession(ctx, uiData, remainingMs)
        }
    }

    fun removeForStop(context: Context, sessionId: String, diagnosticEvent: String = "OVERLAY_REMOVED_STOP") {
        val ctx = context.applicationContext
        appContext = ctx
        runOnMain {
            val removed = if (sessionId.isBlank()) {
                val prevSid = stateMachine.dismissActiveOverlay()
                prevSid != null
            } else {
                stateMachine.removeForStop(sessionId)
            }
            if (removed) {
                stopTicker()
                JoDePushStorage(ctx).recordDiagnostic(diagnosticEvent, sessionId, "removed")
            }
        }
    }

    fun removeAll(context: Context, reason: String = "cleanup") {
        val ctx = context.applicationContext
        appContext = ctx
        runOnMain {
            val prevSid = stateMachine.dismissActiveOverlay()
            stopTicker()
            if (prevSid != null) {
                JoDePushStorage(ctx).recordDiagnostic("OVERLAY_REMOVED_STOP", prevSid, reason)
            }
        }
    }

    fun refreshLayoutForConfiguration(context: Context) {
        val ctx = context.applicationContext
        appContext = ctx
        runOnMain {
            val current = stateMachine.getActiveState() ?: return@runOnMain
            if (!stateMachine.isOverlayShowing()) return@runOnMain
            updateWindowOnMain(ctx, current)
        }
    }

    private fun startTickerIfNeeded() {
        if (activeTickerRunning) return
        activeTickerRunning = true
        mainHandler.postDelayed(tickerRunnable, 1000L)
    }

    private fun stopTicker() {
        activeTickerRunning = false
        mainHandler.removeCallbacks(tickerRunnable)
    }

    private fun ensureFallbackNotificationForActive(context: Context, sessionId: String) {
        val storage = JoDePushStorage(context)
        val active = storage.getActiveSession() ?: return
        if (active.sessionId != sessionId || storage.isSessionEnded(sessionId)) return
        val payload = IncomingPushPayload(
            type = PushMessageType.SESSION_START,
            sessionId = active.sessionId,
            sessionVersion = active.sessionVersion,
            senderUidHash = "",
            senderIdentityVisible = active.senderIdentityVisible,
            senderDisplayName = active.senderDisplayName,
            customMessage = active.customMessage,
            rhythmId = active.rhythmId,
            intensityId = active.intensityId,
            createdAtMs = max(0L, active.expiresAtMs - JoDeVibrationPatterns.MAX_SESSION_DURATION_MS),
            expiresAtMs = active.expiresAtMs,
            dispatchId = "${active.sessionId}:fallback",
        )
        JoDeVibrationForegroundService.showFallbackTouchNotification(context, payload)
    }

    private fun attachWindowOnMain(context: Context, renderState: OverlayRenderState): Boolean {
        if (!canDrawOverlaysSafe(context)) return false
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager ?: return false
        detachWindowOnMain()

        return try {
            val cardWidth = computeSafeCardWidthPx(context)
            val topY = dp(context, 10)
            val params = WindowManager.LayoutParams(
                cardWidth,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                x = 0
                y = topY
            }

            val refs = buildOverlayViews(context)
            refs.bind(renderState, animate = false)
            wm.addView(refs.rootView, params)
            windowManager = wm
            windowParams = params
            viewRefs = refs
            true
        } catch (e: Exception) {
            Log.w(TAG, "OVERLAY_ATTACH_FAILED err=${e.javaClass.simpleName}")
            detachWindowOnMain()
            false
        }
    }

    private fun updateWindowOnMain(context: Context, renderState: OverlayRenderState): Boolean {
        val wm = windowManager ?: return attachWindowOnMain(context, renderState)
        val params = windowParams ?: return attachWindowOnMain(context, renderState)
        val refs = viewRefs ?: return attachWindowOnMain(context, renderState)
        if (!canDrawOverlaysSafe(context)) return false

        return try {
            params.width = computeSafeCardWidthPx(context)
            val shouldAnimate = !isReducedMotionEnabled(context) &&
                refs.lastMode != renderState.mode
            refs.bind(renderState, animate = shouldAnimate)
            wm.updateViewLayout(refs.rootView, params)
            true
        } catch (e: Exception) {
            Log.w(TAG, "OVERLAY_UPDATE_FAILED err=${e.javaClass.simpleName}")
            detachWindowOnMain()
            false
        }
    }

    private fun detachWindowOnMain() {
        val wm = windowManager
        val root = viewRefs?.rootView
        viewRefs = null
        windowParams = null
        windowManager = null
        if (wm != null && root != null) {
            try {
                wm.removeViewImmediate(root)
            } catch (_: Exception) {
                try {
                    wm.removeView(root)
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun isReducedMotionEnabled(context: Context): Boolean {
        return try {
            val scale = Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1.0f,
            )
            scale <= 0.0f
        } catch (_: Exception) {
            false
        }
    }

    private fun computeSafeCardWidthPx(context: Context): Int {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        val widthPx = if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                wm.currentWindowMetrics.bounds.width()
            } catch (_: Exception) {
                context.resources.displayMetrics.widthPixels
            }
        } else {
            context.resources.displayMetrics.widthPixels
        }
        val horizontalMargin = dp(context, 24)
        val maxCardWidth = dp(context, 420)
        return max(dp(context, 240), min(widthPx - horizontalMargin, maxCardWidth))
    }

    private fun dp(context: Context, value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            context.resources.displayMetrics,
        ).toInt()
    }

    private fun roundedBg(
        fillColor: Int,
        cornerRadiusPx: Float,
        strokeWidthPx: Int = 0,
        strokeColor: Int = 0,
    ): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(fillColor)
            cornerRadius = cornerRadiusPx
            if (strokeWidthPx > 0) {
                setStroke(strokeWidthPx, strokeColor)
            }
        }
    }

    private fun buildOverlayViews(context: Context): OverlayViewRefs {
        val pad14 = dp(context, 14)
        val pad16 = dp(context, 16)
        val root = FrameLayout(context).apply {
            background = roundedBg(
                fillColor = COLOR_SURFACE,
                cornerRadiusPx = dp(context, 20).toFloat(),
                strokeWidthPx = max(1, dp(context, 1)),
                strokeColor = COLOR_BORDER_STRONG,
            )
            elevation = dp(context, 8).toFloat()
            clipToPadding = false
        }

        // ---- COMPACT CONTAINER ----
        val compactContainer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad14, dp(context, 12), pad14, dp(context, 12))
        }

        val compactHeaderRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val compactBrandPill = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(context, 2), dp(context, 4), dp(context, 2))
            addView(
                ImageView(context).apply {
                    setImageResource(R.drawable.jode_symbol)
                    scaleType = ImageView.ScaleType.FIT_CENTER
                    contentDescription = "JoDe symbol"
                },
                LinearLayout.LayoutParams(dp(context, 16), dp(context, 16)).apply {
                    marginEnd = dp(context, 5)
                },
            )
            addView(
                TextView(context).apply {
                    text = "JoDe"
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                    typeface = Typeface.DEFAULT_BOLD
                    setTextColor(COLOR_BRAND_CYAN)
                },
            )
        }

        val compactRhythmBadge = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_PRIMARY)
            background = roundedBg(COLOR_SURFACE_TINTED, dp(context, 999).toFloat(), 1, COLOR_BORDER)
            setPadding(dp(context, 9), dp(context, 3), dp(context, 9), dp(context, 3))
        }

        val headerSpacer = View(context).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }

        val expandBtn = TextView(context).apply {
            text = "Expand"
            contentDescription = "Expand incoming touch card"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_PRIMARY)
            background = roundedBg(COLOR_SURFACE_MUTED, dp(context, 999).toFloat(), 1, COLOR_BORDER_STRONG)
            setPadding(dp(context, 11), dp(context, 5), dp(context, 11), dp(context, 5))
        }

        compactHeaderRow.addView(compactBrandPill)
        compactHeaderRow.addView(compactRhythmBadge, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = dp(context, 6) })
        compactHeaderRow.addView(headerSpacer)
        compactHeaderRow.addView(expandBtn)

        val compactSenderName = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_TEXT_PRIMARY)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }

        val compactMessagePreview = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTextColor(COLOR_TEXT_SECONDARY)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }

        val compactActionsRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val compactOpenBtn = TextView(context).apply {
            text = "Open JoDe"
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_TEXT_ON_PRIMARY)
            background = roundedBg(COLOR_PRIMARY, dp(context, 999).toFloat())
            setPadding(dp(context, 14), dp(context, 8), dp(context, 14), dp(context, 8))
        }

        val compactDismissBtn = TextView(context).apply {
            text = "Dismiss"
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_TEXT_PRIMARY)
            background = roundedBg(COLOR_SURFACE_MUTED, dp(context, 999).toFloat(), 1, COLOR_BORDER_STRONG)
            setPadding(dp(context, 14), dp(context, 8), dp(context, 14), dp(context, 8))
        }

        compactActionsRow.addView(compactOpenBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        compactActionsRow.addView(compactDismissBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(context, 8)
        })

        compactContainer.addView(compactHeaderRow)
        compactContainer.addView(compactSenderName, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 8) })
        compactContainer.addView(compactMessagePreview, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 2) })
        compactContainer.addView(compactActionsRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 10) })

        // ---- EXPANDED CONTAINER ----
        val expandedContainer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad16, dp(context, 14), pad16, dp(context, 14))
            visibility = View.GONE
        }

        val expandedHeaderRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val expandedBrand = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(
                ImageView(context).apply {
                    setImageResource(R.drawable.jode_symbol)
                    scaleType = ImageView.ScaleType.FIT_CENTER
                    contentDescription = "JoDe symbol"
                },
                LinearLayout.LayoutParams(dp(context, 20), dp(context, 20)).apply {
                    marginEnd = dp(context, 6)
                },
            )
            addView(
                TextView(context).apply {
                    text = "JoDe"
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                    typeface = Typeface.DEFAULT_BOLD
                    setTextColor(COLOR_BRAND_CYAN)
                },
            )
        }

        val expandedTimerPill = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_PRIMARY)
            background = roundedBg(COLOR_SURFACE_TINTED, dp(context, 999).toFloat(), 1, COLOR_BORDER)
            setPadding(dp(context, 9), dp(context, 3), dp(context, 9), dp(context, 3))
        }

        val expHeaderSpacer = View(context).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }

        val collapseBtn = TextView(context).apply {
            text = "Collapse"
            contentDescription = "Collapse incoming touch card"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_PRIMARY)
            background = roundedBg(COLOR_SURFACE_MUTED, dp(context, 999).toFloat(), 1, COLOR_BORDER_STRONG)
            setPadding(dp(context, 11), dp(context, 5), dp(context, 11), dp(context, 5))
        }

        expandedHeaderRow.addView(expandedBrand)
        expandedHeaderRow.addView(expandedTimerPill, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = dp(context, 8) })
        expandedHeaderRow.addView(expHeaderSpacer)
        expandedHeaderRow.addView(collapseBtn)

        val expandedIdentityBox = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(COLOR_SURFACE_TINTED, dp(context, 14).toFloat(), 1, COLOR_BORDER)
            setPadding(dp(context, 12), dp(context, 10), dp(context, 12), dp(context, 10))
        }

        val expandedStatusOverline = TextView(context).apply {
            text = "INCOMING TOUCH"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.08f
            setTextColor(COLOR_TEXT_SECONDARY)
        }

        val expandedSenderName = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 19f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_TEXT_PRIMARY)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }

        val expandedMessageBody = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTextColor(COLOR_TEXT_SECONDARY)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }

        expandedIdentityBox.addView(expandedStatusOverline)
        expandedIdentityBox.addView(expandedSenderName, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 2) })
        expandedIdentityBox.addView(expandedMessageBody, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 4) })

        val expandedChipsRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val expandedPatternChip = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_PRIMARY)
            background = roundedBg(COLOR_PRIMARY_SOFT, dp(context, 999).toFloat())
            setPadding(dp(context, 10), dp(context, 5), dp(context, 10), dp(context, 5))
        }

        val expandedStateChip = TextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_TEXT_PRIMARY)
            background = roundedBg(COLOR_ACCENT_SOFT, dp(context, 999).toFloat())
            setPadding(dp(context, 10), dp(context, 5), dp(context, 10), dp(context, 5))
        }

        expandedChipsRow.addView(expandedPatternChip)
        expandedChipsRow.addView(expandedStateChip, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { marginStart = dp(context, 8) })

        val expandedStopBtn = TextView(context).apply {
            text = "STOP"
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.06f
            setTextColor(COLOR_TEXT_ON_PRIMARY)
            background = roundedBg(COLOR_DANGER, dp(context, 999).toFloat())
            setPadding(dp(context, 16), dp(context, 11), dp(context, 16), dp(context, 11))
        }

        val expandedSecondaryRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val expandedOpenBtn = TextView(context).apply {
            text = "Open JoDe"
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_TEXT_ON_PRIMARY)
            background = roundedBg(COLOR_PRIMARY, dp(context, 999).toFloat())
            setPadding(dp(context, 14), dp(context, 9), dp(context, 14), dp(context, 9))
        }

        val expandedDismissBtn = TextView(context).apply {
            text = "Dismiss"
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(COLOR_TEXT_PRIMARY)
            background = roundedBg(COLOR_SURFACE_MUTED, dp(context, 999).toFloat(), 1, COLOR_BORDER_STRONG)
            setPadding(dp(context, 14), dp(context, 9), dp(context, 14), dp(context, 9))
        }

        expandedSecondaryRow.addView(expandedOpenBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        expandedSecondaryRow.addView(expandedDismissBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(context, 8)
        })

        expandedContainer.addView(expandedHeaderRow)
        expandedContainer.addView(expandedIdentityBox, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 10) })
        expandedContainer.addView(expandedChipsRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 10) })
        expandedContainer.addView(expandedStopBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 12) })
        expandedContainer.addView(expandedSecondaryRow, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(context, 8) })

        root.addView(compactContainer, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(expandedContainer, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ))

        val refs = OverlayViewRefs(
            rootView = root,
            compactContainer = compactContainer,
            expandedContainer = expandedContainer,
            compactRhythmBadge = compactRhythmBadge,
            compactSenderName = compactSenderName,
            compactMessagePreview = compactMessagePreview,
            expandedTimerPill = expandedTimerPill,
            expandedSenderName = expandedSenderName,
            expandedMessageBody = expandedMessageBody,
            expandedPatternChip = expandedPatternChip,
            expandedStateChip = expandedStateChip,
        )

        val ctx = context.applicationContext
        expandBtn.setOnClickListener {
            val next = stateMachine.toggleExpanded(true) ?: return@setOnClickListener
            JoDePushStorage(ctx).recordDiagnostic("OVERLAY_EXPANDED", next.data.sessionId, "user_expand")
        }
        collapseBtn.setOnClickListener {
            val next = stateMachine.toggleExpanded(false) ?: return@setOnClickListener
            JoDePushStorage(ctx).recordDiagnostic("OVERLAY_COLLAPSED", next.data.sessionId, "user_collapse")
        }
        val onDismissClick = View.OnClickListener {
            val dismissedSid = stateMachine.dismissActiveOverlay()
            stopTicker()
            if (!dismissedSid.isNullOrBlank()) {
                val storage = JoDePushStorage(ctx)
                storage.markOverlayDismissed(dismissedSid)
                storage.recordDiagnostic("OVERLAY_DISMISSED", dismissedSid, "user_dismiss_vib_preserved")
            }
        }
        compactDismissBtn.setOnClickListener(onDismissClick)
        expandedDismissBtn.setOnClickListener(onDismissClick)

        val onOpenClick = View.OnClickListener {
            val sid = stateMachine.getActiveState()?.data?.sessionId.orEmpty()
            JoDePushStorage(ctx).recordDiagnostic("OVERLAY_OPEN_JODE", sid, "user_open_app")
            openJoDeIncomingScreen(ctx, sid)
        }
        compactOpenBtn.setOnClickListener(onOpenClick)
        expandedOpenBtn.setOnClickListener(onOpenClick)

        expandedStopBtn.setOnClickListener {
            val sid = stateMachine.getActiveState()?.data?.sessionId.orEmpty()
            if (sid.isBlank()) return@setOnClickListener
            removeForStop(ctx, sid, "OVERLAY_REMOVED_STOP")
            StopTouchReceiver.executeAuthorizedStop(
                context = ctx,
                sessionId = sid,
                pendingResult = null,
                detail = "overlay_stop",
            )
        }

        return refs
    }

    private fun openJoDeIncomingScreen(context: Context, sessionId: String) {
        try {
            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(JoDeNotificationChannels.EXTRA_NAV_TARGET, "touch")
                if (sessionId.isNotEmpty()) {
                    putExtra(JoDeVibrationForegroundService.EXTRA_SESSION_ID, sessionId)
                }
            }
            context.startActivity(intent)
        } catch (e: Exception) {
            Log.w(TAG, "OVERLAY_OPEN_FAILED err=${e.javaClass.simpleName}")
        }
    }

    private class OverlayViewRefs(
        val rootView: FrameLayout,
        val compactContainer: LinearLayout,
        val expandedContainer: LinearLayout,
        val compactRhythmBadge: TextView,
        val compactSenderName: TextView,
        val compactMessagePreview: TextView,
        val expandedTimerPill: TextView,
        val expandedSenderName: TextView,
        val expandedMessageBody: TextView,
        val expandedPatternChip: TextView,
        val expandedStateChip: TextView,
    ) {
        var lastMode: OverlayWindowMode? = null

        fun bind(renderState: OverlayRenderState, animate: Boolean) {
            if (animate) {
                try {
                    TransitionManager.beginDelayedTransition(
                        rootView,
                        AutoTransition().setDuration(180L),
                    )
                } catch (_: Exception) {
                }
            }

            val data = renderState.data
            lastMode = renderState.mode
            val isExpanded = renderState.mode == OverlayWindowMode.EXPANDED
            compactContainer.visibility = if (isExpanded) View.GONE else View.VISIBLE
            expandedContainer.visibility = if (isExpanded) View.VISIBLE else View.GONE

            compactRhythmBadge.text = data.rhythmDisplayLabel
            compactSenderName.text = data.resolvedSenderTitle
            compactMessagePreview.text = data.resolvedBodyText

            expandedSenderName.text = data.resolvedSenderTitle
            expandedMessageBody.text = data.resolvedBodyText
            expandedPatternChip.text = "Pattern: ${data.rhythmDisplayLabel}"
            expandedStateChip.text = when {
                data.isVibratingConfirmed -> "Active • Vibrating"
                data.statusDetail == "vibration_disabled" -> "Active • Muted"
                data.statusDetail == "no_vibrator" -> "Active • No vibrator"
                else -> "Active • Synced"
            }
            updateClockOnly(renderState)
        }

        fun updateClockOnly(renderState: OverlayRenderState) {
            val elapsedMs = max(0L, SystemClock.elapsedRealtime() - renderState.firstSeenMonoMs)
            val totalSec = min(120L, elapsedMs / 1000L)
            val mins = (totalSec / 60L).toString().padStart(2, '0')
            val secs = (totalSec % 60L).toString().padStart(2, '0')
            expandedTimerPill.text = "$mins:$secs / 02:00"
        }
    }
}
