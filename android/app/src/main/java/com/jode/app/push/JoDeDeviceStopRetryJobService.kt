package com.jode.app.push

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Safely retries remote receiver STOP notifications if the immediate BroadcastReceiver
 * attempt failed or timed out during a Render Free cold start. Retries strictly until
 * backend acknowledgement, terminal 4xx rejection, or the session's original 120s expiry.
 * Never affects any newer local vibration session.
 */
class JoDeDeviceStopRetryJobService : JobService() {
    private val cancelled = AtomicBoolean(false)

    override fun onStartJob(params: JobParameters): Boolean {
        cancelled.set(false)
        retryExecutor.execute {
            val storage = JoDePushStorage(applicationContext)
            val nowMs = System.currentTimeMillis()
            val pending = storage.getPendingDeviceStops(nowMs)
            if (pending.isEmpty()) {
                jobFinished(params, false)
                return@execute
            }

            var needsReschedule = false
            val workerUrl = storage.getWorkerBaseUrl()
            val uid = storage.getCurrentUid()
            val deviceId = storage.getDeviceId()
            val deviceSecret = storage.getDeviceAuthSecret()

            for (item in pending) {
                if (cancelled.get()) {
                    needsReschedule = true
                    break
                }
                if (System.currentTimeMillis() > item.expiresAtMs) {
                    storage.clearPendingDeviceStop(item.sessionId)
                    continue
                }

                val status = JoDeBackendClient.sendDeviceStopWithResult(
                    workerBaseUrl = workerUrl,
                    sessionId = item.sessionId,
                    uid = uid,
                    deviceId = deviceId,
                    deviceSecret = deviceSecret,
                    connectTimeoutMs = JoDeBackendClient.STOP_RETRY_CONNECT_TIMEOUT_MS,
                    readTimeoutMs = JoDeBackendClient.STOP_RETRY_READ_TIMEOUT_MS,
                )

                when (status) {
                    DeviceStopStatus.SENT,
                    DeviceStopStatus.TERMINAL_NO_RETRY -> {
                        storage.clearPendingDeviceStop(item.sessionId)
                    }
                    DeviceStopStatus.RETRYABLE_FAILURE -> {
                        if (System.currentTimeMillis() <= item.expiresAtMs) {
                            needsReschedule = true
                        } else {
                            storage.clearPendingDeviceStop(item.sessionId)
                        }
                    }
                }
            }

            val remaining = storage.getPendingDeviceStops(System.currentTimeMillis())
            jobFinished(params, needsReschedule && remaining.isNotEmpty())
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        cancelled.set(true)
        return true
    }

    companion object {
        private const val JOB_ID = 4412
        private val retryExecutor = Executors.newSingleThreadExecutor()

        fun schedule(context: Context) {
            try {
                val scheduler =
                    context.applicationContext.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
                        ?: return
                val component = ComponentName(context.applicationContext, JoDeDeviceStopRetryJobService::class.java)
                val info = JobInfo.Builder(JOB_ID, component)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setBackoffCriteria(5_000L, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                    .setPersisted(false)
                    .build()
                scheduler.schedule(info)
            } catch (_: Exception) {
            }
        }
    }
}
