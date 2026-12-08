package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.NotifEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The wire body may only ever hold the five metadata fields. */
class NotifEventTest {

    private val event = NotifEvent("com.whatsapp.w4b", 42, 1_700_000_000_000L)

    @Test
    fun keyIsStableShortAndHex() {
        assertEquals(event.key(), event.key())
        assertEquals(32, event.key().length)
        assertTrue(event.key().matches(Regex("^[a-f0-9]{32}$")))
    }

    @Test
    fun differentNotificationsGetDifferentKeys() {
        assertNotEquals(event.key(), event.copy(notifId = 43).key())
        assertNotEquals(event.key(), event.copy(postTime = 1_700_000_000_001L).key())
    }

    @Test
    fun jsonCarriesExactlyFiveMetadataFields() {
        val json = event.json()
        assertEquals(5, Regex("\":").findAll(json).count())
        for (field in listOf("v", "event", "package", "postedAt", "key")) {
            assertTrue("missing $field", json.contains("\"$field\":"))
        }
        for (forbidden in listOf("text", "title", "from", "sender", "phone", "chat", "preview", "media", "body")) {
            assertFalse("leaked $forbidden", json.contains("\"$forbidden\""))
        }
    }

    @Test
    fun jsonIsByteForByteTheWorkerContractPayload() {
        // The same literal is asserted in workers/appcontrol-d1/checks/contract.check.mjs, which posts
        // it to the real Worker handler. If either side changes the wire body, one of the two fails.
        assertEquals(
            "{\"v\":1,\"event\":\"posted\",\"package\":\"com.whatsapp.w4b\",\"postedAt\":\"2023-11-14T22:13:20Z\",\"key\":\"102ff6f49e2520c75d8ca90848e42f88\"}",
            NotifEvent("com.whatsapp.w4b", 42, 1_700_000_000_000L).json(),
        )
    }

    @Test
    fun onlyWhatsAppBusinessIsAllowed() {
        assertTrue(event.allowed())
        assertFalse(event.copy(packageName = "com.whatsapp").allowed())
        assertFalse(event.copy(packageName = "com.example").allowed())
    }

    @Test
    fun endpointIsTheWorkerAndStrict() {
        assertTrue(NotifEvent.endpointAllowed(NotifEvent.ENDPOINT))
        assertFalse(NotifEvent.endpointAllowed("https://example.com/ingest/appcontrol-notify"))
        assertFalse(NotifEvent.endpointAllowed(NotifEvent.ENDPOINT + "?x=1"))
    }
}
