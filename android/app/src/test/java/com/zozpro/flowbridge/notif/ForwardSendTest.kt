package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.Captured
import com.zozpro.flowbridge.notif.core.Category
import com.zozpro.flowbridge.notif.core.ForwardPolicy
import com.zozpro.flowbridge.notif.outbox.DeliveryResult
import com.zozpro.flowbridge.notif.outbox.ForwardTransport
import com.zozpro.flowbridge.notif.outbox.HttpForwardSink
import com.zozpro.flowbridge.notif.outbox.NoopForwardSink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ForwardSendTest {

    private class FakeTransport(var result: DeliveryResult = DeliveryResult(200, "http_200")) : ForwardTransport {
        val calls = mutableListOf<Triple<String, Map<String, String>, String>>()
        override fun post(url: String, headers: Map<String, String>, body: String): DeliveryResult {
            calls.add(Triple(url, headers, body))
            return result
        }
    }

    private fun payload(
        text: String = "hello from the test number path",
        textMode: Boolean = false,
        category: Category = Category.OTHER,
        forwardEnabled: Boolean = true,
        killSwitch: Boolean = false,
    ): ForwardPolicy.Payload? = ForwardPolicy.payload(
        Captured("com.whatsapp.w4b", "WhatsApp Business", 7, 1_700_000_000_000L, "Ahmed", text),
        category,
        forwardEnabled = forwardEnabled,
        killSwitch = killSwitch,
        textMode = textMode,
    )

    @Test fun withoutADeviceCredentialNothingIsSent() {
        val t = FakeTransport()
        val sink = HttpForwardSink(t, { null })
        assertEquals(HttpForwardSink.CODE_NO_CREDENTIAL, sink.offer(payload()!!))
        assertEquals(0, t.calls.size)
        val sink2 = HttpForwardSink(t, { "   " })
        assertEquals(HttpForwardSink.CODE_NO_CREDENTIAL, sink2.offer(payload()!!))
        assertEquals(0, t.calls.size)
    }

    @Test fun aTamperedEndpointIsRefusedBeforeAnyNetworkCall() {
        val t = FakeTransport()
        for (bad in listOf(
            "http://zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify",
            "https://evil.example/ingest/appcontrol-notify",
            "https://zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify?x=1",
            "https://user@zoz-appcontrol-notify-test.elzozhazem379.workers.dev/ingest/appcontrol-notify",
        )) {
            val sink = HttpForwardSink(t, { "testkey" }, endpoint = bad)
            assertEquals(HttpForwardSink.CODE_BAD_ENDPOINT, sink.offer(payload()!!))
        }
        assertEquals(0, t.calls.size)
    }

    @Test fun aGoodPayloadGoesToTheFixedEndpointWithTheTestKeyInAHeader() {
        val t = FakeTransport()
        val sink = HttpForwardSink(t, { "testkey" })
        val p = payload()!!
        assertEquals(HttpForwardSink.CODE_SENT, sink.offer(p))
        assertEquals(1, t.calls.size)
        val (url, headers, body) = t.calls[0]
        assertEquals(ForwardPolicy.ENDPOINT, url)
        assertEquals("testkey", headers["x-zoz-device-credential"])
        assertEquals(p.json, body)
        assertTrue(headers["Content-Type"]!!.startsWith("application/json"))
    }

    @Test fun theCredentialNeverAppearsInTheBody() {
        val t = FakeTransport()
        HttpForwardSink(t, { "testkey" }).offer(payload()!!)
        assertFalse(t.calls[0].third.contains("testkey"))
    }

    @Test fun metadataModeSendsNoMessageText() {
        val t = FakeTransport()
        HttpForwardSink(t, { "testkey" }).offer(payload()!!)
        val body = t.calls[0].third
        assertFalse(body.contains("hello from the test number path"))
        assertFalse(body.contains("\"text\""))
    }

    @Test fun theSameKeyIsNotSentTwiceByThisProcess() {
        val t = FakeTransport()
        val sink = HttpForwardSink(t, { "testkey" })
        assertEquals(HttpForwardSink.CODE_SENT, sink.offer(payload()!!))
        assertEquals(HttpForwardSink.CODE_DUPLICATE, sink.offer(payload()!!))
        assertEquals(1, t.calls.size)
    }

    @Test fun aSkipFromTheReceiverIsReportedAsASkipNotASend() {
        val t = FakeTransport(DeliveryResult(200, "http_200", skipped = "otp_suspected"))
        assertEquals("skipped:otp_suspected", HttpForwardSink(t, { "testkey" }).offer(payload()!!))
    }

    @Test fun theReceiverDuplicateFlagIsReportedAsDuplicate() {
        val t = FakeTransport(DeliveryResult(200, "http_200", duplicate = true))
        assertEquals(HttpForwardSink.CODE_DUPLICATE, HttpForwardSink(t, { "testkey" }).offer(payload()!!))
    }

    @Test fun anErrorStatusBecomesAShortFailureCodeWithNoPayloadText() {
        val t = FakeTransport(DeliveryResult(503, "http_503"))
        val code = HttpForwardSink(t, { "testkey" }).offer(payload()!!)
        assertEquals("failed:http_503", code)
        assertFalse(code.contains("hello"))
        assertFalse(code.contains("testkey"))
    }

    @Test fun aTimeoutOrTlsFailureBecomesAShortFailureCode() {
        assertEquals(
            "failed:timeout",
            HttpForwardSink(FakeTransport(DeliveryResult(0, "timeout")), { "k" }).offer(payload()!!),
        )
        assertEquals(
            "failed:tls_error",
            HttpForwardSink(FakeTransport(DeliveryResult(0, "tls_error")), { "k" }).offer(payload()!!),
        )
    }

    @Test fun aRefusedCategoryNeverReachesTheTransport() {
        val t = FakeTransport()
        val sink = HttpForwardSink(t, { "testkey" })
        assertNull(payload(category = Category.SENSITIVE))
        assertNull(payload(text = "Your verification code is 123456"))
        assertNull(payload(forwardEnabled = false))
        assertNull(payload(killSwitch = true))
        assertEquals(0, t.calls.size)
        assertEquals("noop", NoopForwardSink.offer(payload()!!))
    }

    @Test fun theNoopSinkIsTheDefaultWhenNoKeyIsConfigured() {
        assertEquals("noop", NoopForwardSink.offer(payload()!!))
    }
}
