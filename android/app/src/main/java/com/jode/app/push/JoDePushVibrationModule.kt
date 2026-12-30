package com.jode.app.push

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener
import com.google.firebase.messaging.FirebaseMessaging
import java.lang.ref.WeakReference

/**
 * React Native bridge for FCM token retrieval, Android 13+ notification permissions,
 * per-device background auth state sync, and foreground-service lifecycle control.
 */
class JoDePushVibrationModule(
    reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext), PermissionListener {

    private val storage = JoDePushStorage(reactContext)
    private var permissionPromise: Promise? = null

    init {
        moduleRef = WeakReference(this)
        JoDeNotificationChannels.ensureAllChannels(reactContext)
    }

    override fun getName(): String = "JoDePushVibration"

    override fun invalidate() {
        moduleRef = null
        super.invalidate()
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for React Native NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for React Native NativeEventEmitter
    }

    @ReactMethod
    fun getFcmToken(promise: Promise) {
        try {
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { token ->
                    if (!token.isNullOrBlank()) {
                        storage.savePendingFcmToken(token)
                        promise.resolve(token)
                    } else {
                        promise.resolve(storage.getPendingFcmToken())
                    }
                }
                .addOnFailureListener {
                    promise.resolve(storage.getPendingFcmToken())
                }
        } catch (e: Exception) {
            promise.reject("FCM_TOKEN_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun getPendingRefreshToken(promise: Promise) {
        promise.resolve(storage.getPendingFcmToken())
    }

    @ReactMethod
    fun getNotificationPermissionStatus(promise: Promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            promise.resolve("granted")
            return
        }
        val granted = ContextCompat.checkSelfPermission(
            reactApplicationContext,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        promise.resolve(if (granted) "granted" else "denied")
    }

    @ReactMethod
    fun requestNotificationPermission(promise: Promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            promise.resolve("granted")
            return
        }
        val alreadyGranted = ContextCompat.checkSelfPermission(
            reactApplicationContext,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (alreadyGranted) {
            promise.resolve("granted")
            return
        }

        val activity = reactApplicationContext.currentActivity as? PermissionAwareActivity
        if (activity == null) {
            promise.resolve("denied")
            return
        }

        permissionPromise?.resolve("denied")
        permissionPromise = promise
        activity.requestPermissions(
            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
            REQ_POST_NOTIFICATIONS,
            this
        )
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray,
    ): Boolean {
        if (requestCode != REQ_POST_NOTIFICATIONS) {
            return false
        }
        val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        permissionPromise?.resolve(if (granted) "granted" else "denied")
        permissionPromise = null
        return true
    }

    @ReactMethod
    fun syncAuthSessionConfig(
        uid: String,
        deviceId: String,
        deviceAuthSecret: String,
        workerBaseUrl: String,
        promise: Promise,
    ) {
        storage.saveAuthConfig(uid, deviceId, deviceAuthSecret, workerBaseUrl)
        promise.resolve(true)
    }

    @ReactMethod
    fun clearAuthSessionConfig(promise: Promise) {
        val active = storage.getActiveSession()
        storage.clearAuthConfig()
        JoDeOverlayController.removeAll(reactApplicationContext, "sign_out")
        JoDeVibrationForegroundService.stopImmediately(
            context = reactApplicationContext,
            sessionId = active?.sessionId.orEmpty(),
            allowGlobalStop = true,
        )
        promise.resolve(true)
    }

    @ReactMethod
    fun checkOverlayPermission(promise: Promise) {
        promise.resolve(JoDeOverlayController.canDrawOverlaysSafe(reactApplicationContext))
    }

    @ReactMethod
    fun getOverlayCapability(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            JoDeOverlayController.handleCapabilityChanged(ctx)
            val cap = JoDeOverlayController.inspectCapability(ctx)
            val map = Arguments.createMap().apply {
                putBoolean("supported", cap.supported)
                putBoolean("canDrawOverlays", cap.canDrawOverlays)
                putBoolean("featureEnabled", cap.featureEnabled)
                putString("state", cap.state.wireValue)
                putString("reason", cap.reason)
                putInt("androidApiLevel", cap.androidApiLevel)
                putBoolean("isLowRamDevice", cap.isLowRamDevice)
                putBoolean("settingsIntentAvailable", cap.settingsIntentAvailable)
            }
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("OVERLAY_CAPABILITY_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun setFloatingOverlayEnabled(enabled: Boolean, promise: Promise) {
        try {
            storage.setOverlayFeatureEnabled(enabled)
            JoDeOverlayController.handleCapabilityChanged(reactApplicationContext)
            if (enabled) {
                JoDeOverlayController.refreshPresentationFromActiveSession(reactApplicationContext)
            }
            val cap = JoDeOverlayController.inspectCapability(reactApplicationContext)
            promise.resolve(cap.state.wireValue)
        } catch (e: Exception) {
            promise.reject("OVERLAY_TOGGLE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun openOverlayPermissionSettings(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val intent = JoDeOverlayController.buildOverlaySettingsIntent(ctx)
                ?: Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", ctx.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            val activity = ctx.currentActivity
            val launched = try {
                if (activity != null) {
                    intent.removeFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    activity.startActivity(intent)
                } else {
                    ctx.startActivity(intent)
                }
                true
            } catch (_: Exception) {
                false
            }
            if (!launched) {
                val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", ctx.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                ctx.startActivity(fallback)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("OPEN_OVERLAY_SETTINGS_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun startRemoteNativeVibration(sessionId: String?, promise: Promise) {
        val sid = sessionId?.trim().orEmpty()
        if (sid.isEmpty()) {
            val map = Arguments.createMap().apply {
                putBoolean("started", false)
                putString("reason", "empty_session_id")
            }
            promise.resolve(map)
            return
        }
        val (started, reason) = JoDeVibrationForegroundService.startFromAppForeground(
            context = reactApplicationContext,
            sessionId = sid,
        )
        val map = Arguments.createMap().apply {
            putBoolean("started", started)
            putString("reason", reason)
        }
        promise.resolve(map)
    }

    @ReactMethod
    fun getVibrationDiagnostics(promise: Promise) {
        val array = Arguments.createArray()
        for (line in storage.getDiagnosticLines()) {
            array.pushString(line)
        }
        promise.resolve(array)
    }

    @ReactMethod
    fun getReceiverTimingSummary(sessionId: String?, promise: Promise) {
        try {
            val sid = sessionId?.trim().orEmpty()
            val trace = if (sid.isNotEmpty()) {
                storage.getReceiverTimingTrace(sid)
            } else {
                null
            }
            if (trace == null) {
                promise.resolve(null)
                return
            }
            val summary = JoDeSessionEvaluator.buildReceiverDiagnosticSummary(
                trace = trace,
                clockOffsetMs = storage.getClockOffsetMs(),
            )
            promise.resolve(summary)
        } catch (e: Exception) {
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun getNotificationChannelSettings(promise: Promise) {
        try {
            val ctx = reactApplicationContext
            val permGranted = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                true
            } else {
                ContextCompat.checkSelfPermission(
                    ctx,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
            }
            val notificationsEnabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled()
            val snapshots = JoDeNotificationChannels.inspectChannelStates(ctx)

            val channelsArr = Arguments.createArray()
            for (snap in snapshots) {
                val item = Arguments.createMap().apply {
                    putString("id", snap.id)
                    putString("name", snap.name)
                    putString("description", snap.description)
                    putBoolean("enabled", snap.enabled)
                    putInt("importance", snap.importance)
                    putString("importanceLabel", snap.importanceLabel)
                    putBoolean("vibrationEnabled", snap.vibrationEnabled)
                    putBoolean("soundEnabled", snap.soundEnabled)
                    putInt("lockscreenVisibility", snap.lockscreenVisibility)
                    putString("lockscreenVisibilityLabel", snap.lockscreenVisibilityLabel)
                }
                channelsArr.pushMap(item)
            }

            val result = Arguments.createMap().apply {
                putString("permissionStatus", if (permGranted) "granted" else "denied")
                putBoolean("notificationsEnabled", notificationsEnabled)
                putInt("androidApiLevel", Build.VERSION.SDK_INT)
                putString("deviceManufacturer", Build.MANUFACTURER ?: "")
                putBoolean("supportsChannels", Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                putArray("channels", channelsArr)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("NOTIFICATION_SETTINGS_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun openNotificationSettings(channelId: String?, promise: Promise) {
        try {
            val ctx = reactApplicationContext
            JoDeNotificationChannels.ensureAllChannels(ctx)
            val pkg = ctx.packageName
            val cleanChannel = channelId?.trim().orEmpty()

            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && cleanChannel.isNotEmpty()) {
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
                    putExtra(Settings.EXTRA_CHANNEL_ID, cleanChannel)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", pkg, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            }

            val activity = ctx.currentActivity
            val launched = try {
                if (activity != null) {
                    intent.removeFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    activity.startActivity(intent)
                } else {
                    ctx.startActivity(intent)
                }
                true
            } catch (_: Exception) {
                false
            }

            if (!launched) {
                val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", pkg, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                ctx.startActivity(fallback)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("OPEN_SETTINGS_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun getInitialNotificationLaunch(promise: Promise) {
        val pending = pendingLaunchIntentPayload
        pendingLaunchIntentPayload = null
        if (pending == null) {
            promise.resolve(null)
            return
        }
        val map = Arguments.createMap().apply {
            pending["navTarget"]?.let { putString("navTarget", it) }
            pending["sessionId"]?.let { putString("sessionId", it) }
            pending["requestId"]?.let { putString("requestId", it) }
        }
        promise.resolve(map)
    }

    @ReactMethod
    fun syncNotificationPrefs(
        vibrationEnabled: Boolean,
        soundEnabled: Boolean,
        previewEnabled: Boolean,
        lockScreenVisibility: String,
        clockOffsetMs: Double,
        promise: Promise,
    ) {
        storage.saveNotificationPrefs(
            vibrationEnabled = vibrationEnabled,
            soundEnabled = soundEnabled,
            previewEnabled = previewEnabled,
            lockScreenVisibility = lockScreenVisibility,
        )
        storage.saveClockOffsetMs(clockOffsetMs.toLong())
        promise.resolve(true)
    }

    @ReactMethod
    fun stopRemoteNativeVibration(sessionId: String?, promise: Promise) {
        JoDeVibrationForegroundService.stopImmediately(
            context = reactApplicationContext,
            sessionId = sessionId.orEmpty(),
            allowGlobalStop = false,
        )
        promise.resolve(true)
    }

    @ReactMethod
    fun getActiveNativeSession(promise: Promise) {
        val active = storage.getActiveSession()
        if (active == null) {
            promise.resolve(null)
            return
        }
        val confirmed = JoDeVibrationForegroundService.isActivelyVibratingFor(active.sessionId) ||
            storage.getConfirmedVibrationSessionId() == active.sessionId
        val map = Arguments.createMap().apply {
            putString("sessionId", active.sessionId)
            putString("sessionVersion", active.sessionVersion.toString())
            putString("rhythmId", active.rhythmId)
            putString("intensityId", active.intensityId)
            putBoolean("senderIdentityVisible", active.senderIdentityVisible)
            putString("senderDisplayName", active.senderDisplayName)
            putString("customMessage", active.customMessage)
            putDouble("expiresAtMs", active.expiresAtMs.toDouble())
            putBoolean("vibratingConfirmed", confirmed)
        }
        promise.resolve(map)
    }

    private fun sendEvent(eventName: String, params: Any?) {
        if (!reactApplicationContext.hasActiveReactInstance()) return
        reactApplicationContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, params)
    }

    companion object {
        private const val REQ_POST_NOTIFICATIONS = 4409
        @Volatile
        private var moduleRef: WeakReference<JoDePushVibrationModule>? = null

        @Volatile
        private var pendingLaunchIntentPayload: Map<String, String>? = null

        fun recordNotificationLaunchIntent(intent: Intent?) {
            if (intent == null) return
            val navTarget = intent.getStringExtra(JoDeNotificationChannels.EXTRA_NAV_TARGET)?.trim().orEmpty()
            val sessionId = intent.getStringExtra(JoDeNotificationChannels.EXTRA_SESSION_ID)?.trim().orEmpty()
            val requestId = intent.getStringExtra(JoDeNotificationChannels.EXTRA_REQUEST_ID)?.trim().orEmpty()
            if (navTarget.isEmpty() && sessionId.isEmpty() && requestId.isEmpty()) {
                return
            }
            val payloadMap = buildMap {
                if (navTarget.isNotEmpty()) put("navTarget", navTarget)
                if (sessionId.isNotEmpty()) put("sessionId", sessionId)
                if (requestId.isNotEmpty()) put("requestId", requestId)
            }
            pendingLaunchIntentPayload = payloadMap

            val mod = moduleRef?.get()
            if (mod != null) {
                val rnMap = Arguments.createMap().apply {
                    if (navTarget.isNotEmpty()) putString("navTarget", navTarget)
                    if (sessionId.isNotEmpty()) putString("sessionId", sessionId)
                    if (requestId.isNotEmpty()) putString("requestId", requestId)
                }
                mod.sendEvent("joDeNotificationOpened", rnMap)
            }
        }

        fun emitTokenRefresh(token: String) {
            moduleRef?.get()?.sendEvent("joDeFcmTokenRefreshed", token)
        }

        fun emitNativeSessionChanged(
            sessionId: String,
            status: String,
            vibratingConfirmed: Boolean = false,
            detail: String = "",
        ) {
            val payload = Arguments.createMap().apply {
                putString("sessionId", sessionId)
                putString("status", status)
                putBoolean("vibratingConfirmed", vibratingConfirmed)
                if (detail.isNotEmpty()) {
                    putString("detail", detail)
                }
            }
            moduleRef?.get()?.sendEvent("joDeNativeSessionChanged", payload)
        }
    }
}
