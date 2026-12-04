package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/** Phase A1: upload is closed by default and opening it needs the exact acknowledgement. */
class UploadConsentTest {
    @Test fun default_is_off_and_inactive() {
        val s = UploadConsentState()
        assertEquals(UploadScope.OFF, s.scope)
        assertFalse(s.active)
        assertFalse(AgentConfig().uploadScope != UploadScope.OFF)
    }

    @Test fun enable_without_ack_stays_off() {
        val s = UploadConsent.enable(UploadConsentState(), UploadScope.HEARTBEAT_AND_COUNTS, "", 5_000L)
        assertEquals(UploadScope.OFF, s.scope)
        assertEquals("ack_missing", s.reason)
        assertFalse(s.active)
    }

    @Test fun enable_with_wrong_ack_stays_off() {
        val s = UploadConsent.enable(UploadConsentState(), UploadScope.HEARTBEAT_ONLY, "ok", 5_000L)
        assertEquals(UploadScope.OFF, s.scope)
        assertFalse(s.active)
    }

    @Test fun enable_with_exact_ack_turns_on_the_chosen_scope() {
        val s = UploadConsent.enable(UploadConsentState(), UploadScope.HEARTBEAT_ONLY, UploadConsent.ACK_AR, 5_000L)
        assertEquals(UploadScope.HEARTBEAT_ONLY, s.scope)
        assertEquals(5_000L, s.ackMs)
        assertTrue(s.active)
    }

    @Test fun disable_from_any_state_clears_the_ack() {
        val on = UploadConsent.enable(UploadConsentState(), UploadScope.HEARTBEAT_AND_COUNTS, UploadConsent.ACK_AR, 1L)
        val off = UploadConsent.disable(on, 9_000L)
        assertEquals(UploadScope.OFF, off.scope)
        assertEquals(0L, off.ackMs)
        assertEquals(9_000L, off.changedMs)
        assertFalse(off.active)
    }

    @Test fun bad_ack_on_an_active_state_fails_closed() {
        val on = UploadConsent.enable(UploadConsentState(), UploadScope.HEARTBEAT_AND_COUNTS, UploadConsent.ACK_AR, 1L)
        val after = UploadConsent.enable(on, UploadScope.HEARTBEAT_AND_COUNTS, "نعم", 2L)
        assertEquals(UploadScope.OFF, after.scope)
    }

    @Test fun scope_and_ack_survive_a_settings_round_trip() {
        val f = File.createTempFile("nabd-settings", ".txt")
        f.deleteOnExit()
        val store = SettingsStore(f)
        val cfg = store.load()
        assertEquals(UploadScope.OFF, cfg.uploadScope)
        store.save(cfg.copy(uploadScope = UploadScope.HEARTBEAT_AND_COUNTS, uploadAckMs = 1_234L, captureEnabled = true))
        val back = store.load()
        assertEquals(UploadScope.HEARTBEAT_AND_COUNTS, back.uploadScope)
        assertEquals(1_234L, back.uploadAckMs)
        assertTrue(back.captureEnabled)
        store.save(back.copy(uploadScope = UploadScope.OFF, uploadAckMs = 0L))
        assertEquals(UploadScope.OFF, store.load().uploadScope)
    }
}
