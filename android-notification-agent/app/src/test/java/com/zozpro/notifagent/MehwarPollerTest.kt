package com.zozpro.notifagent

import com.zozpro.notifagent.mehwarpoll.*
import org.junit.Assert.*
import org.junit.Test

/** JVM proof of the no-FCM MEHWAR polling logic (dedup, watermark, backoff) against the live-verified schema. No network, no device. */
class MehwarPollerTest {
    private fun row(id: String, t: Long, title: String = "Order status update") =
        MehwarRow(id, "company-1", title, "body of about 70-190 chars", null, t)

    @Test fun kind_is_inferred_from_verified_live_titles() {
        assertEquals("status_update", row("a", 1, "Order status update").kind)
        assertEquals("deliverable_ready", row("b", 1, "New deliverable added").kind)
        assertEquals("partial_deliverable", row("c", 1, "Partial result delivered").kind)
        assertEquals("other", row("d", 1, "Payment reminder").kind)
    }

    @Test fun new_rows_are_returned_once_and_watermark_advances() {
        val p = MehwarPoller(MehwarPollState())
        val first = p.poll { listOf(row("a", 1000), row("b", 2000)) }
        assertEquals(listOf("a", "b"), first.toNotify.map { it.id })
        assertEquals(2000L, first.newWatermarkMs)
        // Second poll with an overlapping + one new row: only the new one notifies.
        val second = p.poll { listOf(row("b", 2000), row("c", 3000)) }
        assertEquals(listOf("c"), second.toNotify.map { it.id })
        assertEquals(3000L, second.newWatermarkMs)
    }

    @Test fun refetch_after_restart_watermark_does_not_duplicate() {
        // Simulates process death: state was persisted, rows older than watermark may be re-fetched.
        val state = MehwarPollState()
        val p1 = MehwarPoller(state)
        p1.poll { listOf(row("a", 1000), row("b", 2000)) }
        val p2 = MehwarPoller(state)  // same persisted state, new worker run
        val out = p2.poll { listOf(row("a", 1000), row("b", 2000), row("c", 2500)) }
        assertEquals(listOf("c"), out.toNotify.map { it.id })
    }

    @Test fun failures_back_off_exponentially_and_reset_on_success() {
        val p = MehwarPoller(MehwarPollState(), baseDelayMs = 1000L, maxBackoffMs = 10_000L)
        val d1 = p.poll { throw RuntimeException("net down") }.nextDelayMs
        val d2 = p.poll { throw RuntimeException("net down") }.nextDelayMs
        val d3 = p.poll { throw RuntimeException("net down") }.nextDelayMs
        assertEquals(1000L, d1); assertEquals(2000L, d2); assertEquals(4000L, d3)
        assertEquals(3, p.failures())
        val ok = p.poll { listOf(row("x", 500)) }
        assertEquals(1000L, ok.nextDelayMs)
        assertEquals(0, p.failures())
    }

    @Test fun empty_poll_notifies_nothing_and_keeps_watermark() {
        val p = MehwarPoller(MehwarPollState())
        p.poll { listOf(row("a", 1000)) }
        val out = p.poll { emptyList() }
        assertTrue(out.toNotify.isEmpty())
        assertEquals(1000L, out.newWatermarkMs)
    }

    @Test fun seen_set_is_bounded() {
        val state = MehwarPollState(seenCap = 10)
        val p = MehwarPoller(state)
        p.poll { (1..30).map { row("r$it", it.toLong()) } }
        assertEquals(10, state.seenCount())
    }
}
