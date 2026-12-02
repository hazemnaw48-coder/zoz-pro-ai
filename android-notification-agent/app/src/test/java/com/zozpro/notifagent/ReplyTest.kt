package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

/** V2 reply gate tests. Synthetic data, fake sender, nothing leaves the JVM. */
class ReplyTest {
    private val T0 = 1_800_000_000_000L
    private fun entry(id: String = "e1", conv: String = "Test Contact", group: Boolean = false, st: Status = Status.APPROVED, reply: String = "Got your message, I will check and reply as soon as I can.") =
        LogEntry(id, WaApp.WHATSAPP, "k-$conv", conv, group, listOf(LogMessage(conv, "hi", T0, false)), Category.QUESTION, Priority.NORMAL, Lang.EN, "s", reply, null, st, T0, T0)
    private fun cfg(on: Boolean = true, cap: Boolean = true, wl: Set<String> = setOf("Test Contact"), ex: Set<String> = emptySet()) =
        AgentConfig(captureEnabled = cap, replyEnabled = on, replyWhitelist = wl, excluded = ex)
    private class Fake(var result: ReplyResult = ReplyResult.SENT) : ReplySender {
        var calls = 0
        override fun send(app: WaApp, conversationKey: String, text: String): ReplyResult { calls++; return result }
    }

    @Test fun default_config_has_reply_off_and_empty_whitelist() {
        val c = AgentConfig()
        assertFalse(c.replyEnabled); assertTrue(c.replyWhitelist.isEmpty())
    }

    @Test fun approved_whitelisted_dm_is_sent_once() {
        val g = ReplyGate(InMemoryAttemptLog()); val f = Fake()
        assertEquals(ReplyResult.SENT, g.send(entry(), cfg(), T0, f))
        assertEquals(1, f.calls)
        assertEquals(ReplyResult.BLOCKED_ALREADY_SENT, g.send(entry(), cfg(), T0 + 10 * 60_000, f))
        assertEquals(1, f.calls)
    }

    @Test fun blocked_cases_never_call_the_sender() {
        val f = Fake()
        fun r(e: LogEntry, c: AgentConfig) = ReplyGate(InMemoryAttemptLog()).send(e, c, T0, f)
        assertEquals(ReplyResult.BLOCKED_REPLY_OFF, r(entry(), cfg(on = false)))
        assertEquals(ReplyResult.BLOCKED_CAPTURE_OFF, r(entry(), cfg(cap = false)))
        assertEquals(ReplyResult.BLOCKED_NOT_APPROVED, r(entry(st = Status.DRAFT), cfg()))
        assertEquals(ReplyResult.BLOCKED_NOT_APPROVED, r(entry(st = Status.REJECTED), cfg()))
        assertEquals(ReplyResult.BLOCKED_GROUP, r(entry(group = true), cfg()))
        assertEquals(ReplyResult.BLOCKED_NOT_WHITELISTED, r(entry(), cfg(wl = emptySet())))
        assertEquals(ReplyResult.BLOCKED_NOT_WHITELISTED, r(entry(conv = "Other"), cfg()))
        assertEquals(ReplyResult.BLOCKED_EXCLUDED, r(entry(), cfg(ex = setOf("test contact"))))
        assertEquals(ReplyResult.BLOCKED_TEXT, r(entry(reply = "Pay 500 now"), cfg()))
        assertEquals(0, f.calls)
    }

    @Test fun text_rules() {
        assertNull(ReplyGate.textProblem("أهلًا بيك، أؤمرني."))
        assertNotNull(ReplyGate.textProblem(""))
        assertNotNull(ReplyGate.textProblem("x".repeat(281)))
        assertNull(ReplyGate.textProblem("x".repeat(280)))
        assertNotNull(ReplyGate.textProblem("see https://example.com"))
        assertNotNull(ReplyGate.textProblem("visit shop.com"))
        assertNotNull(ReplyGate.textProblem("call me on 0100"))
        assertNotNull(ReplyGate.textProblem("رقم ١٢٣"))
        assertNotNull(ReplyGate.textProblem("it costs ten dollars"))
        assertNotNull(ReplyGate.textProblem("السعر عشرة جنيه"))
    }

    @Test fun every_builtin_template_passes_text_rules() {
        for (c in Category.values()) for (l in Lang.values()) assertNull("$c $l", ReplyGate.textProblem(Drafts.reply(c, l)))
    }

    @Test fun rate_limits_per_conversation_per_minute_and_per_day() {
        val a = InMemoryAttemptLog(); val g = ReplyGate(a, perDayMax = 3); val f = Fake()
        assertEquals(ReplyResult.SENT, g.send(entry("a"), cfg(), T0, f))
        assertEquals(ReplyResult.BLOCKED_RATE_MINUTE, g.send(entry("b"), cfg(), T0 + 30_000, f))
        assertEquals(ReplyResult.SENT, g.send(entry("b"), cfg(), T0 + 61_000, f))
        assertEquals(ReplyResult.SENT, g.send(entry("c"), cfg(), T0 + 130_000, f))
        assertEquals(ReplyResult.BLOCKED_RATE_DAY, g.send(entry("d"), cfg(), T0 + 200_000, f))
        assertEquals(ReplyResult.SENT, g.send(entry("d"), cfg(), T0 + 86_400_000L + 1000, f))
    }

    @Test fun failed_send_is_logged_and_not_counted_as_sent() {
        val a = InMemoryAttemptLog(); val g = ReplyGate(a)
        assertEquals(ReplyResult.FAILED_NO_LIVE_ACTION, g.send(entry(), cfg(), T0, Fake(ReplyResult.FAILED_NO_LIVE_ACTION)))
        assertEquals(ReplyResult.SENT, g.send(entry(), cfg(), T0 + 1000, Fake()))
        assertEquals(2, a.all().size)
    }

    @Test fun sender_exception_becomes_failed_error() {
        val g = ReplyGate(InMemoryAttemptLog())
        val r = g.send(entry(), cfg(), T0, ReplySender { _, _, _ -> throw IllegalStateException("x") })
        assertEquals(ReplyResult.FAILED_ERROR, r)
    }

    @Test fun attempt_log_stores_no_reply_text_and_survives_file_roundtrip() {
        val f = java.io.File.createTempFile("att", ".txt"); f.delete()
        val a = FileAttemptLog(f); val g = ReplyGate(a)
        g.send(entry(), cfg(), T0, Fake())
        val raw = f.readText()
        assertFalse(raw.contains("Got your message"))
        assertEquals(1, FileAttemptLog(f).all().size)
        f.delete()
    }

    @Test fun settings_roundtrip_keeps_reply_options() {
        val f = java.io.File.createTempFile("set", ".txt")
        val s = SettingsStore(f)
        s.save(AgentConfig(replyEnabled = true, replyWhitelist = setOf("A B", "جهة")))
        val c = s.load()
        assertTrue(c.replyEnabled); assertEquals(setOf("A B", "جهة"), c.replyWhitelist)
        f.delete()
    }
}
