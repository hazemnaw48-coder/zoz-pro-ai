package com.zozpro.notifagent.mehwarpoll

/**
 * Reference core for MEHWAR order notifications WITHOUT Firebase/FCM (owner instruction 2026-12-03 03:14, item 3:
 * no new Firebase project, no new paid service). The MEHWAR app (com.zoz.mehwar, Capacitor) or a small companion
 * polls the EXISTING mehwar_notifications table over Supabase REST (PostgREST) on a WorkManager periodic schedule
 * (platform minimum 15 min) and posts a local notification per new row. This file is pure Kotlin: no Android, no
 * network. The transport is injected, so the logic is fully testable on the JVM; the Android/WorkManager glue is
 * documented in docs/MEHWAR_NO_FCM.md and is NOT implemented here.
 *
 * Least privilege: read-only select on one table, honouring server-side RLS; no writes, no chat text (this table
 * is MEHWAR order data, unrelated to the WhatsApp notification agent, which stays offline-only).
 */

/**
 * One row of mehwar_notifications, already parsed. Columns VERIFIED against the live MEHWAR database
 * (read-only audit, 2026-12-03 03:29 EET): id uuid, company_id uuid, user_id uuid, title text, body text?,
 * read_at timestamptz?, created_at timestamptz. There is NO request_id, type or channel column, so the
 * notification kind is inferred from the title. RLS: the signed-in user reads only their own rows.
 */
data class MehwarRow(
    val id: String,          // uuid
    val companyId: String,
    val title: String,
    val body: String?,
    val readAtMs: Long?,
    val createdAtMs: Long
) {
    /** Kind inference from the title (live titles seen: "Order status update", "New deliverable added", "Partial result delivered"). */
    val kind: String get() = when {
        title.contains("deliverable", ignoreCase = true) && title.contains("partial", ignoreCase = true) -> "partial_deliverable"
        title.contains("deliverable", ignoreCase = true) -> "deliverable_ready"
        title.contains("status", ignoreCase = true) -> "status_update"
        else -> "other"
    }
}

/** Injected read-only source. The real implementation is one PostgREST GET: select * where created_at > watermark, order by created_at. */
fun interface MehwarSource {
    /** Returns rows or throws. Must be read-only. */
    fun fetchSince(watermarkMs: Long): List<MehwarRow>
}

/** Durable watermark + bounded dedup set. The Android side persists this in SharedPreferences/DataStore. */
class MehwarPollState(private val seenCap: Int = 500) {
    var watermarkMs: Long = 0L
        private set
    private val seen = LinkedHashMap<String, Boolean>()
    fun isNew(id: String) = !seen.containsKey(id)
    fun mark(rows: List<MehwarRow>) {
        for (r in rows) { seen[r.id] = true; if (r.createdAtMs > watermarkMs) watermarkMs = r.createdAtMs }
        while (seen.size > seenCap) seen.remove(seen.keys.first())
    }
    fun seenCount() = seen.size
}

data class PollOutcome(
    val toNotify: List<MehwarRow>,
    val newWatermarkMs: Long,
    val nextDelayMs: Long      // suggestion for the scheduler; errors back off, success returns to base
)

class MehwarPoller(
    private val state: MehwarPollState,
    private val baseDelayMs: Long = 15 * 60_000L,   // WorkManager periodic minimum
    private val maxBackoffMs: Long = 6 * 3_600_000L
) {
    private var failures = 0

    /** One poll. Dedupes by row id, advances the watermark to the newest row, returns only rows never notified. */
    fun poll(source: MehwarSource): PollOutcome {
        val rows = try {
            source.fetchSince(state.watermarkMs)
        } catch (e: Exception) {
            failures++
            val delay = (baseDelayMs * (1L shl (failures - 1).coerceAtMost(8))).coerceAtMost(maxBackoffMs)
            return PollOutcome(emptyList(), state.watermarkMs, delay)
        }
        failures = 0
        val fresh = rows.sortedBy { it.createdAtMs }.filter { state.isNew(it.id) }
        state.mark(fresh)
        return PollOutcome(fresh, state.watermarkMs, baseDelayMs)
    }

    fun failures() = failures
}
