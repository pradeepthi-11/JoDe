package com.jode.app.push

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class PulseStep(
    val vibrateMs: Long,
    val pauseMs: Long,
)

/**
 * Mirrors src/constants/hapticsConfig.js and src/services/vibrationService.js
 * so native Android background patterns match foreground JoDe patterns identically.
 */
object JoDeVibrationPatterns {
    const val MAX_SESSION_DURATION_MS = 120_000L

    fun scaleForIntensity(intensityId: String): Double {
        return when (intensityId) {
            "light" -> 0.72
            "soft" -> 0.85
            "rigid" -> 1.05
            "heavy" -> 1.25
            else -> 1.0
        }
    }

    fun stepsFor(rhythmId: String, intensityId: String): List<PulseStep> {
        val baseSteps = when (rhythmId) {
            "pulse" -> listOf(PulseStep(160L, 180L))
            "double-beat" -> listOf(PulseStep(90L, 95L), PulseStep(135L, 360L))
            "rapid" -> listOf(PulseStep(80L, 75L))
            else -> listOf(PulseStep(580L, 25L)) // steady
        }

        val scale = scaleForIntensity(intensityId)
        return baseSteps.map { step ->
            val scaledVibrate = min(
                720L,
                max(45L, (step.vibrateMs * scale).roundToInt().toLong())
            )
            PulseStep(vibrateMs = scaledVibrate, pauseMs = step.pauseMs)
        }
    }
}
