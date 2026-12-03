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
    val notes: List<String>
)

object Health {
    fun snapshot(entries: List<LogEntry>, attempts: List<ReplyAttempt>, cfg: AgentConfig, lastError: String?, nowMs: Long): HealthSnapshot {
        val day = attempts.filter { nowMs - it.timeMs in 0..86_400_000L }
        val blocked = day.count { it.result.name.startsWith("BLOCKED") }
        val failed = day.count { it.result.name.startsWith("FAILED") }
        val sent = day.count { it.result == ReplyResult.SENT }
        val notes = ArrayList<String>()
        if (!cfg.captureEnabled) notes += "capture_off"
        if (lastError != null) notes += "listener_error:$lastError"
        // ok means: capturing, the listener is not in an error state, and nothing failed in the last 24h.
        val ok = cfg.captureEnabled && lastError == null && failed == 0
        return HealthSnapshot(cfg.captureEnabled, cfg.replyEnabled, cfg.businessAutoEnabled, entries.size, attempts.size,
            sent, blocked, failed, lastError, ok, notes)
    }
}
