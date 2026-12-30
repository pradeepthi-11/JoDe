package com.jode.app.push

import android.os.SystemClock
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

sealed class BackendVerifyResult {
    data class Verified(
        val snapshot: VerifiedSessionSnapshot,
        val verifyRoundTripMs: Long? = null,
    ) : BackendVerifyResult()
    data class DeniedOrEnded(
        val reason: String,
        val httpStatus: Int,
        val verifyRoundTripMs: Long? = null,
    ) : BackendVerifyResult()
    data class NetworkError(
        val reason: String,
        val verifyRoundTripMs: Long? = null,
    ) : BackendVerifyResult()
}

enum class DeviceStopStatus {
    SENT,
    TERMINAL_NO_RETRY,
    RETRYABLE_FAILURE,
}

/**
 * Communicates with the authenticated backend using per-device
 * credentials. Never holds Firebase Admin or FCM service-account keys.
 */
object JoDeBackendClient {
    const val VERIFY_CONNECT_TIMEOUT_MS = 25_000
    const val VERIFY_READ_TIMEOUT_MS = 25_000
    const val VERIFY_TOTAL_TIMEOUT_MS = VERIFY_CONNECT_TIMEOUT_MS + VERIFY_READ_TIMEOUT_MS

    // Fast timeouts for BroadcastReceiver goAsync() (< 10s Android ANR budget)
    const val STOP_CONNECT_TIMEOUT_MS = 3_500
    const val STOP_READ_TIMEOUT_MS = 4_000

    // Longer timeouts for background JobService retries against Render Free cold starts
    const val STOP_RETRY_CONNECT_TIMEOUT_MS = 25_000
    const val STOP_RETRY_READ_TIMEOUT_MS = 25_000

    fun verifySession(
        workerBaseUrl: String?,
        sessionId: String,
        uid: String?,
        deviceId: String?,
        deviceSecret: String?,
    ): BackendVerifyResult {
        if (workerBaseUrl.isNullOrBlank() || uid.isNullOrBlank() || deviceId.isNullOrBlank() || deviceSecret.isNullOrBlank()) {
            return BackendVerifyResult.DeniedOrEnded("missing-device-auth", 401)
        }

        val cleanBase = workerBaseUrl.trimEnd('/')
        val verifyStartMono = SystemClock.elapsedRealtime()
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("$cleanBase/v1/sessions/$sessionId/verify-device")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = VERIFY_CONNECT_TIMEOUT_MS
                readTimeout = VERIFY_READ_TIMEOUT_MS
                setRequestProperty("Accept", "application/json")
                setRequestProperty("X-JoDe-Uid", uid)
                setRequestProperty("X-JoDe-Device-Id", deviceId)
                setRequestProperty("X-JoDe-Device-Secret", deviceSecret)
            }

            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val bodyText = stream?.use {
                BufferedReader(InputStreamReader(it, Charsets.UTF_8)).readText()
            }.orEmpty()
            val roundTripMs = kotlin.math.max(0L, SystemClock.elapsedRealtime() - verifyStartMono)

            if (code !in 200..299) {
                return if (code in 400..499) {
                    BackendVerifyResult.DeniedOrEnded("http-$code", code, roundTripMs)
                } else {
                    BackendVerifyResult.NetworkError("http-$code", roundTripMs)
                }
            }

            val json = JSONObject(bodyText)
            if (!json.optBoolean("verified", false)) {
                return BackendVerifyResult.DeniedOrEnded("not-verified", code, roundTripMs)
            }

            val diag = json.optJSONObject("diagnostics")?.optJSONObject("durationsMs")
            val verifyAuthMs = if (diag != null && !diag.isNull("authMs")) diag.optLong("authMs") else null
            val verifyDbMs = if (diag != null && !diag.isNull("verifyDbMs")) diag.optLong("verifyDbMs") else null
            val verifyWorkerTotalMs = if (diag != null && !diag.isNull("workerTotalMs")) diag.optLong("workerTotalMs") else null

            val s = json.getJSONObject("session")
            val snapshot = VerifiedSessionSnapshot(
                sessionId = s.getString("sessionId"),
                sessionVersion = s.optString("sessionVersion", "1").toLongOrNull() ?: 1L,
                status = s.optString("status", "waiting"),
                rhythmId = s.optString("rhythmId", "steady"),
                intensityId = s.optString("intensityId", "medium"),
                senderIdentityVisible = s.optBoolean("senderIdentityVisible", false),
                senderDisplayName = s.optString("senderDisplayName", "Private Touch"),
                senderUidHash = s.optString("senderUidHash", ""),
                customMessage = s.optString("customMessage", "You received a touch!"),
                createdAtMs = s.optLong("createdAtMs", System.currentTimeMillis()),
                expiresAtMs = s.optLong("expiresAtMs", System.currentTimeMillis() + 120_000L),
                remainingMs = s.optLong("remainingMs", 0L),
                verifyAuthMs = verifyAuthMs,
                verifyDbMs = verifyDbMs,
                verifyWorkerTotalMs = verifyWorkerTotalMs,
            )
            BackendVerifyResult.Verified(snapshot, roundTripMs)
        } catch (e: Exception) {
            val roundTripMs = kotlin.math.max(0L, SystemClock.elapsedRealtime() - verifyStartMono)
            BackendVerifyResult.NetworkError(e.javaClass.simpleName, roundTripMs)
        } finally {
            conn?.disconnect()
        }
    }

    fun sendDeviceStopWithResult(
        workerBaseUrl: String?,
        sessionId: String,
        uid: String?,
        deviceId: String?,
        deviceSecret: String?,
        connectTimeoutMs: Int = STOP_CONNECT_TIMEOUT_MS,
        readTimeoutMs: Int = STOP_READ_TIMEOUT_MS,
    ): DeviceStopStatus {
        if (workerBaseUrl.isNullOrBlank() || uid.isNullOrBlank() || deviceId.isNullOrBlank() || deviceSecret.isNullOrBlank()) {
            return DeviceStopStatus.TERMINAL_NO_RETRY
        }

        val cleanBase = workerBaseUrl.trimEnd('/')
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("$cleanBase/v1/sessions/$sessionId/device-stop")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("X-JoDe-Uid", uid)
                setRequestProperty("X-JoDe-Device-Id", deviceId)
                setRequestProperty("X-JoDe-Device-Secret", deviceSecret)
            }

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write("""{"stoppedByRole":"receiver"}""")
                writer.flush()
            }

            val code = conn.responseCode
            when {
                code in 200..299 -> DeviceStopStatus.SENT
                code in 400..499 -> DeviceStopStatus.TERMINAL_NO_RETRY
                else -> DeviceStopStatus.RETRYABLE_FAILURE
            }
        } catch (_: Exception) {
            DeviceStopStatus.RETRYABLE_FAILURE
        } finally {
            conn?.disconnect()
        }
    }

    fun sendDeviceStop(
        workerBaseUrl: String?,
        sessionId: String,
        uid: String?,
        deviceId: String?,
        deviceSecret: String?,
    ): Boolean {
        return sendDeviceStopWithResult(
            workerBaseUrl = workerBaseUrl,
            sessionId = sessionId,
            uid = uid,
            deviceId = deviceId,
            deviceSecret = deviceSecret,
        ) == DeviceStopStatus.SENT
    }
}
