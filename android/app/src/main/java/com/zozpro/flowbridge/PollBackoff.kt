package com.zozpro.flowbridge

/**
 * Adaptive idle backoff for the poll_jobs queue poll.
 * A poll that returns no job makes the next one later: 15 s, 30 s, then 60 s at most.
 * Activity (a job found, a UI action, a retry) schedules a short delay and resets the streak.
 */
object PollBackoff {
    const val BASE_DELAY_MS = 15_000L
    const val MAX_DELAY_MS = 60_000L
    const val ACTIVITY_DELAY_MS = 3_000L

    /** [idleStreak] is the number of consecutive empty polls, 1 after the first one. */
    fun idleDelayMs(idleStreak: Int): Long {
        if (idleStreak <= 1) return BASE_DELAY_MS
        val shift = (idleStreak - 1).coerceAtMost(6)
        return (BASE_DELAY_MS shl shift).coerceAtMost(MAX_DELAY_MS)
    }
}
