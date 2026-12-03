package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

/**
 * Auto-send was permanently removed (owner directive 2026-12-03 03:18). These tests pin that removal:
 * no auto configuration exists, the gate can never send without the owner's approval, and sensitive
 * content is flagged for the owner instead of being answered.
 */
class AutoReplyTest {
    private val T0 = 1_800_000_000_000L

    private fun entry(text: String = "أهلًا، عامل إيه؟", who: String = "Ahmed", status: Status = Status.DRAFT) =
        LogEntry("e1", WaApp.WHATSAPP, "k1", who, false,
            listOf(LogMessage(who, text, T0, false)), Category.GREETING, Priority.NORMAL, Lang.AR,
            "ملخص", "أهلًا بيك، أؤمرني.", null, status, T0, T0)

    private fun fullOn() = AgentConfig(captureEnabled = true, replyEnabled = true, replyWhitelist = setOf("ahmed"))

    // No GENERAL auto switch exists (directive 03:18). The only automatic path is Business-scoped (directive 03:51)
    // and defaults to OFF with an empty allowlist.
    @Test fun config_has_no_general_auto_field_and_business_auto_defaults_off() {
        val names = AgentConfig::class.java.declaredFields.map { it.name }
        assertFalse(names.contains("autoEnabled")); assertFalse(names.contains("autoDailyMax")); assertFalse(names.contains("autoGapMinutes"))
        val d = AgentConfig()
        assertFalse(d.businessAutoEnabled)
        assertTrue(d.businessAutoAllowlist.isEmpty())
    }

    // Even fully enabled and allowlisted, an unapproved draft can never leave the phone.
    @Test fun gate_never_sends_without_owner_approval() {
        val attempts = InMemoryAttemptLog()
        val gate = ReplyGate(attempts)
        var sentCount = 0
        val sender = ReplySender { _, _, _ -> sentCount++; ReplyResult.SENT }
        val r = gate.send(entry(), fullOn(), T0 + 1000, sender)
        assertEquals(ReplyResult.BLOCKED_NOT_APPROVED, r)
        assertEquals(0, sentCount)
        assertEquals(1, attempts.all().size)
    }

    // After the owner approves, exactly one send goes through; a repeat is blocked.
    @Test fun approved_reply_sends_once_only() {
        val attempts = InMemoryAttemptLog()
        val gate = ReplyGate(attempts)
        var sentCount = 0
        val sender = ReplySender { _, _, _ -> sentCount++; ReplyResult.SENT }
        assertEquals(ReplyResult.SENT, gate.send(entry(status = Status.APPROVED), fullOn(), T0 + 1000, sender))
        assertEquals(ReplyResult.BLOCKED_ALREADY_SENT, gate.send(entry(status = Status.APPROVED), fullOn(), T0 + 70_000, sender))
        assertEquals(1, sentCount)
    }

    // A sensitive message (OTP) is flagged for the owner instead of being answered.
    @Test fun sensitive_message_is_flagged_for_owner_review() {
        val otp = entry("رمز التحقق بتاعك 123456", "Bank")
        assertNotNull(SafetyPolicy.review(otp))
        assertEquals(ReplyResult.BLOCKED_NOT_APPROVED, ReplyGate(InMemoryAttemptLog()).send(otp, fullOn(), T0 + 1000, ReplySender { _, _, _ -> ReplyResult.SENT }))
    }

    private fun bizEntry(text: String = "أهلًا، عايز أسأل عن الخدمة", who: String = "Client") =
        LogEntry("b1", WaApp.BUSINESS, "kb1", who, false,
            listOf(LogMessage(who, text, T0, false)), Category.QUESTION, Priority.NORMAL, Lang.AR,
            "ملخص", "وصلتني رسالتك، هراجع وأرد عليك في أقرب وقت.", null, Status.DRAFT, T0, T0)

    private fun bizOn() = AgentConfig(captureEnabled = true, businessAutoEnabled = true, businessAutoAllowlist = setOf("client"))

    // Business + flag on + allowlisted + safe: the auto path sends through the gate and marks the entry approved.
    @Test fun business_auto_sends_for_allowlisted_safe_business_chat() {
        val store = InMemoryLogStore(); val attempts = InMemoryAttemptLog()
        val pipeline = BusinessAutoPipeline(store, ReplyGate(attempts)) { bizOn() }
        var sentCount = 0
        store.put(bizEntry())
        val r = pipeline.handle("b1", T0 + 1000, ReplySender { _, _, _ -> sentCount++; ReplyResult.SENT })
        assertEquals(ReplyResult.SENT, r)
        assertEquals(1, sentCount)
        assertEquals(Status.APPROVED, store.all().single().status)
        assertTrue(attempts.all().single().auto)
    }

    // Ordinary WhatsApp has no auto path at all: the pipeline ignores it and the gate hard-refuses auto for it.
    @Test fun ordinary_whatsapp_can_never_take_the_auto_path() {
        val store = InMemoryLogStore(); val attempts = InMemoryAttemptLog()
        val gate = ReplyGate(attempts)
        val pipeline = BusinessAutoPipeline(store, gate) { bizOn().copy(replyEnabled = true, replyWhitelist = setOf("ahmed")) }
        var sentCount = 0
        val sender = ReplySender { _, _, _ -> sentCount++; ReplyResult.SENT }
        store.put(entry())
        assertNull(pipeline.handle("e1", T0 + 1000, sender))
        assertEquals(ReplyResult.BLOCKED_AUTO_OFF, gate.send(entry(), bizOn(), T0 + 1000, sender, auto = true))
        assertEquals(0, sentCount)
    }

    // Flag off or chat not listed: nothing is attempted and nothing is logged.
    @Test fun business_auto_off_or_unlisted_attempts_nothing() {
        val store = InMemoryLogStore(); val attempts = InMemoryAttemptLog()
        val pipeline = BusinessAutoPipeline(store, ReplyGate(attempts)) { AgentConfig(captureEnabled = true) }
        store.put(bizEntry())
        assertNull(pipeline.handle("b1", T0 + 1000, ReplySender { _, _, _ -> ReplyResult.SENT }))
        val unlisted = BusinessAutoPipeline(store, ReplyGate(attempts)) { bizOn().copy(businessAutoAllowlist = emptySet()) }
        assertNull(unlisted.handle("b1", T0 + 1000, ReplySender { _, _, _ -> ReplyResult.SENT }))
        assertTrue(attempts.all().isEmpty())
    }

    // Business auto obeys the safety policy (OTP) and never sends twice for the same message.
    @Test fun business_auto_blocks_sensitive_and_repeats() {
        val store = InMemoryLogStore(); val attempts = InMemoryAttemptLog()
        val pipeline = BusinessAutoPipeline(store, ReplyGate(attempts)) { bizOn() }
        var sentCount = 0
        val sender = ReplySender { _, _, _ -> sentCount++; ReplyResult.SENT }
        store.put(bizEntry("رمز التحقق بتاعك 123456"))
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, pipeline.handle("b1", T0 + 1000, sender))
        store.put(bizEntry())
        assertEquals(ReplyResult.SENT, pipeline.handle("b1", T0 + 2000, sender))
        store.put(bizEntry())
        assertEquals(ReplyResult.BLOCKED_ALREADY_SENT, pipeline.handle("b1", T0 + 400_000, sender))
        assertEquals(1, sentCount)
    }
}
