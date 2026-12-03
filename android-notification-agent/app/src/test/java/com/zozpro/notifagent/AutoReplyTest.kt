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

    // The configuration has no auto switch at all: nothing can turn an automatic send back on.
    @Test fun config_has_no_auto_fields() {
        val autoFields = AgentConfig::class.java.declaredFields.map { it.name }.filter { it.startsWith("auto") }
        assertEquals(emptyList<String>(), autoFields)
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
}
