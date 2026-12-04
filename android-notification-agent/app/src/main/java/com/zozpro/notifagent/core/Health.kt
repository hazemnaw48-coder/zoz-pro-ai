package com.zozpro.notifagent.core

/**
 * Health snapshot for the diagnostics screen and the operational flow proof. Computed from local data only:
 * the log store, the attempt log and the current settings. No network, no Android.
 */
data class HealthSnapshot(
    val captureOn: Boolean,
    val replyOn: Boolean,
    val businessAutoOn: Boolean,
    val entries: Int,
    val attempts: Int,
    val sentLast24h: Int,
    val blockedLast24h: Int,
    val failedLast24h: Int,
    val lastError: String?,
    val ok: Boolean,
    val notes: List<String>,
    /** Phase A4: a machine code (enum-like, never free text) and data age for the local heartbeat. */
    val errorCode: String = "none",
    val dataAgeHours: Int = 0,
    val lastCaptureMs: Long = 0L
)

object Health {
    fun snapshot(
        entries: List<LogEntry>,
        attempts: List<ReplyAttempt>,
        cfg: AgentConfig,
        lastError: String?,
        nowMs: Long,
        lastCaptureMs: Long = entries.maxOfOrNull { it.updatedMs } ?: 0L
    ): HealthSnapshot {
        val day = attempts.filter { nowMs - it.timeMs in 0..86_400_000L }
        val blocked = day.count { it.result.name.startsWith("BLOCKED") }
        val failed = day.count { it.result.name.startsWith("FAILED") }
        val sent = day.count { it.result == ReplyResult.SENT }
        val notes = ArrayList<String>()
        if (!cfg.captureEnabled) notes += "capture_off"
        if (lastError != null) notes += "listener_error:$lastError"
        // ok means: capturing, the listener is not in an error state, and nothing failed in the last 24h.
        val ok = cfg.captureEnabled && lastError == null && failed == 0
        val errorCode = when {
            lastError != null -> "listener_error"
            failed > 0 -> "reply_failed"
            else -> "none"
        }
        val ageHours = if (lastCaptureMs <= 0L) 0 else ((nowMs - lastCaptureMs) / 3_600_000L).toInt().coerceAtLeast(0)
        return HealthSnapshot(cfg.captureEnabled, cfg.replyEnabled, cfg.businessAutoEnabled, entries.size, attempts.size,
            sent, blocked, failed, lastError, ok, notes, errorCode, ageHours, lastCaptureMs)
    }
}
