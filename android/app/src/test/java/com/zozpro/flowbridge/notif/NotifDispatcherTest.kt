package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.NotifEvent
import com.zozpro.flowbridge.notif.outbox.DeliveryResult
import com.zozpro.flowbridge.notif.outbox.ForwardTransport
import com.zozpro.flowbridge.notif.outbox.NotifDispatcher
import com.zozpro.flowbridge.notif.outbox.NotifOutbox
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NotifDispatcherTest {

    private val event = NotifEvent("com.whatsapp.w4b", 7, 1_700_000_000_000L)

    private class FakeTransport(var result: DeliveryResult = DeliveryResult(200, "http_200")) : ForwardTransport {
        val bodies = mutableListOf<String>()
        override fun post(url: String, headers: Map<String, String>, body: String): DeliveryResult {
            bodies.add(body)
            return result
        }
    }

    private class MemOutbox : NotifOutbox {
        val rows = mutableListOf<NotifOutbox.Pending>()
        private var next = 0
        override fun add(event: NotifEvent, attempts: Int) {
            rows.removeAll { it.event.key() == event.key() }
            rows.add(NotifOutbox.Pending("l" + next++, event, attempts, 0))
        }
        override fun peek(limit: Int): List<NotifOutbox.Pending> = rows.take(limit)
        override fun remove(localId: String) { rows.removeAll { it.localId == localId } }
        override fun size(): Int = rows.size
        override fun clear() { rows.clear() }
    }

    @Test
    fun sendsImmediatelyAndQueuesNothing() {
        val outbox = MemOutbox()
        val transport = FakeTransport()
        val retries = mutableListOf<Long>()
        val d = NotifDispatcher(outbox, transport, { "credential-value-1234" }, { retries.add(it) })
        assertEquals("sent", d.submit(event))
        assertEquals(1, transport.bodies.size)
        assertEquals(0, outbox.size())
        assertTrue(retries.isEmpty())
    }

    @Test
    fun failureQueuesTheEventAndAsksForOneRetry() {
        val outbox = MemOutbox()
        val transport = FakeTransport(DeliveryResult(0, "timeout"))
        val retries = mutableListOf<Long>()
        val d = NotifDispatcher(outbox, transport, { "credential-value-1234" }, { retries.add(it) })
        assertEquals("queued", d.submit(event))
        assertEquals(1, outbox.size())
        assertEquals(listOf(2_000L), retries)
    }

    @Test
    fun flushDrainsAfterRecovery() {
        val outbox = MemOutbox()
        val transport = FakeTransport(DeliveryResult(0, "io_error"))
        val d = NotifDispatcher(outbox, transport, { "credential-value-1234" })
        d.submit(event)
        d.submit(event.copy(notifId = 8))
        assertEquals(2, outbox.size())
        transport.result = DeliveryResult(200, "http_200")
        assertEquals(2, d.flush())
        assertEquals(0, outbox.size())
    }

    @Test
    fun withoutCredentialNothingIsSentOrQueued() {
        val outbox = MemOutbox()
        val transport = FakeTransport()
        val d = NotifDispatcher(outbox, transport, { null })
        assertEquals("no_credential", d.submit(event))
        assertEquals(0, transport.bodies.size)
        assertEquals(0, outbox.size())
    }

    @Test
    fun aServerDuplicateCountsAsDelivered() {
        val outbox = MemOutbox()
        val d = NotifDispatcher(outbox, FakeTransport(DeliveryResult(200, "http_200", duplicate = true)), { "credential-value-1234" })
        assertEquals("duplicate", d.submit(event))
        assertEquals(0, outbox.size())
    }

    @Test
    fun retryDelayGrowsWithAttempts() {
        val outbox = MemOutbox()
        val transport = FakeTransport(DeliveryResult(0, "timeout"))
        val retries = mutableListOf<Long>()
        val d = NotifDispatcher(outbox, transport, { "credential-value-1234" }, { retries.add(it) })
        d.submit(event)
        d.flush()
        d.flush()
        d.flush()
        assertEquals(listOf(2_000L, 8_000L, 30_000L, 120_000L), retries)
    }
}
