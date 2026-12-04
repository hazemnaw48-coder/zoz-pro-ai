package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

/** Phase A4: the local heartbeat carries a machine code and data age, never free text. */
class HealthMetaTest {
    private fun entry(id: String, updatedMs: Long) = LogEntry(
        id = id, app = WaApp.WHATSAPP, conversationKey = "k", conversation = "Ahmed", isGroup = false,
        messages = listOf(LogMessage("Ahmed", "نص", updatedMs, false)), category = Category.OTHER,
        priority = Priority.NORMAL, lang = Lang.AR, summary = "s", replyDraft = "r", taskDraft = null,
        status = Status.DRAFT, createdMs = updatedMs, updatedMs = updatedMs
    )

    @Test fun error_code_is_a_machine_code() {
        val cfg = AgentConfig(captureEnabled = true)
        assertEquals("none", Health.snapshot(emptyList(), emptyList(), cfg, null, 10_000L).errorCode)
        assertEquals("listener_error", Health.snapshot(emptyList(), emptyList(), cfg, "java.io.IOException", 10_000L).errorCode)
        val failed = listOf(ReplyAttempt(9_000L, "a", "Ahmed", ReplyResult.FAILED_ERROR))
        assertEquals("reply_failed", Health.snapshot(emptyList(), failed, cfg, null, 10_000L).errorCode)
    }

    @Test fun data_age_and_last_capture_come_from_the_store() {
        val cfg = AgentConfig(captureEnabled = true)
        val entries = listOf(entry("a", 1_000L), entry("b", 3_600_000L))
        val h = Health.snapshot(entries, emptyList(), cfg, null, 3_600_000L + 7_200_000L)
        assertEquals(3_600_000L, h.lastCaptureMs)
        assertEquals(2, h.dataAgeHours)
    }

    @Test fun ok_logic_is_unchanged() {
        assertTrue(Health.snapshot(emptyList(), emptyList(), AgentConfig(captureEnabled = true), null, 1L).ok)
        assertFalse(Health.snapshot(emptyList(), emptyList(), AgentConfig(captureEnabled = false), null, 1L).ok)
        assertFalse(Health.snapshot(emptyList(), emptyList(), AgentConfig(captureEnabled = true), "boom", 1L).ok)
    }
}
