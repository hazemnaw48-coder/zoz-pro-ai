package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

class AnalyticsTest {
    private val T0 = 1_800_000_000_000L
    private fun entry(id: String, conv: String, msgs: Int, cat: Category = Category.QUESTION, st: Status = Status.DRAFT, t: Long = T0) =
        LogEntry(id, WaApp.WHATSAPP, "k-$conv", conv, false, (1..msgs).map { LogMessage(conv, "m$it", t, false) }, cat, Priority.NORMAL, Lang.AR, "s", "r", null, st, t, t)

    @Test fun empty_data_gives_zeros_and_no_fake_rates() {
        val s = Analytics.compute(emptyList(), emptyList(), T0)
        assertEquals(0, s.savedItems); assertEquals(0, s.messages)
        assertNull(s.avgResponseMs); assertNull(s.successRatePercent)
    }

    @Test fun counts_come_from_the_data() {
        val entries = listOf(entry("a", "Mona", 3), entry("b", "Mona", 1, Category.PRICE), entry("c", "Ali", 2, Category.GREETING, Status.APPROVED), entry("d", "Sara", 1, Category.PAYMENT))
        val at = listOf(
            ReplyAttempt(T0, "a", "Mona", ReplyResult.SENT, true, 2000L),
            ReplyAttempt(T0, "c", "Ali", ReplyResult.SENT, true, 4000L),
            ReplyAttempt(T0, "b", "Mona", ReplyResult.SENT, false, 100L),
            ReplyAttempt(T0, "x", "Mona", ReplyResult.FAILED_NO_LIVE_ACTION, true, 10L),
            ReplyAttempt(T0, "d", "Sara", ReplyResult.BLOCKED_SENSITIVE, true, 5L),
            ReplyAttempt(T0, "y", "Mona", ReplyResult.BLOCKED_RATE_MINUTE, true, 5L)
        )
        val s = Analytics.compute(entries, at, T0 + 1000)
        assertEquals(4, s.savedItems); assertEquals(7, s.messages); assertEquals(3, s.conversations)
        assertEquals(2, s.autoSent); assertEquals(1, s.manualSent); assertEquals(1, s.failed); assertEquals(2, s.blocked)
        assertEquals(1, s.needsReview)               // d: sensitive, never sent, still a draft
        assertEquals(3000L, s.avgResponseMs)          // auto sent only: (2000 + 4000) / 2
        assertEquals(75, s.successRatePercent)        // 3 sent of 4 attempts that reached send
        assertEquals(7, s.messagesLast24h); assertEquals(3, s.sentLast24h)
        assertEquals(1, s.byCategory[Category.QUESTION])
    }

    @Test fun window_excludes_old_messages() {
        val s = Analytics.compute(listOf(entry("a", "Mona", 2, t = T0 - 2 * 86_400_000L)), emptyList(), T0)
        assertEquals(0, s.messagesLast24h); assertEquals(2, s.messages)
    }

    @Test fun csv_has_no_message_text_and_escapes_names() {
        val csv = Analytics.csv(listOf(ReplyAttempt(T0, "e", "A \"B\"", ReplyResult.SENT, true, 7L)))
        assertTrue(csv.startsWith("time,conversation,mode,result,response_ms\n"))
        assertTrue(csv.contains("\"A \"\"B\"\"\",auto,SENT,7"))
    }
}
