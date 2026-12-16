package com.jode.app.push

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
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
        JoDeVibrationForegroundService.stopImmediately(
            context = reactApplicationContext,
            sessionId = active?.sessionId.orEmpty(),
            allowGlobalStop = true,
        )
        promise.resolve(true)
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
