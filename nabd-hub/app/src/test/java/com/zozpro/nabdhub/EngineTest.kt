package com.zozpro.nabdhub

import com.zozpro.nabdhub.core.AppPolicy
import com.zozpro.nabdhub.core.Captured
import com.zozpro.nabdhub.core.Engine
import com.zozpro.nabdhub.core.LineStore
import com.zozpro.nabdhub.core.MockForwarder
import com.zozpro.nabdhub.core.Outcome
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** All data is synthetic. */
class EngineTest {
    private val dir = File.createTempFile("nabd", "t").let { it.delete(); it.mkdirs(); it }
    private val s = MemSettings()
    private val fwd = MockForwarder()
    private val engine = Engine(s, LineStore(File(dir, "l"), 50), LineStore(File(dir, "a"), 50), fwd)
    private val EP = "https://example.invalid/functions/v1/mehwar-nabd-ingest"
    private fun configure() { s.endpoint = EP; s.deviceId = "11111111-2222-4333-8444-555555555555"; s.setSecret(ByteArray(32) { it.toByte() }) }
    private fun n(pkg: String = "com.example.chat", id: Int = 1, text: String = "hello fixture") =
        Captured(pkg, "Chat", id, 1000L, "Title", text)

    @Test fun captureOffStoresNothing() {
        s.setPolicy("com.example.chat", AppPolicy(consented = true))
        assertEquals(Outcome.CAPTURE_OFF, engine.handle(n()))
        assertTrue(engine.log.read().isEmpty())
    }

    @Test fun unselectedAppIsDropped() {
        s.captureEnabled = true
        assertEquals(Outcome.NOT_SELECTED, engine.handle(n()))
        assertTrue(engine.log.read().isEmpty())
        assertTrue(fwd.sent.isEmpty())
    }

    @Test fun consentedAppIsLoggedMaskedAndTruncated() {
        s.captureEnabled = true
        s.setPolicy("com.example.chat", AppPolicy(consented = true))
        val long = "x".repeat(400) + " mail me a@b.com"
        assertEquals(Outcome.CAPTURED, engine.handle(n(text = long)))
        val row = engine.log.read().single()
        assertTrue(row[5].length <= Engine.MAX_TEXT)
        val r2 = engine.handle(n(id = 2, text = "contact a@b.com now"))
        assertEquals(Outcome.CAPTURED, r2)
        assertFalse(engine.log.read().last()[5].contains("a@b.com"))
        assertTrue(fwd.sent.isEmpty())
    }

    @Test fun duplicateIsIgnored() {
        s.captureEnabled = true
        s.setPolicy("com.example.chat", AppPolicy(consented = true))
        assertEquals(Outcome.CAPTURED, engine.handle(n()))
        assertEquals(Outcome.DUPLICATE, engine.handle(n()))
        assertEquals(1, engine.log.read().size)
    }

    @Test fun forwardOnlyWhenSelectedAndConfigured() {
        s.captureEnabled = true
        s.setPolicy("com.example.chat", AppPolicy(consented = true, forward = true))
        engine.handle(n())
        assertTrue(fwd.sent.isEmpty())
        assertTrue(engine.audit.read().any { it[1] == "FORWARD_SKIPPED" })
        configure()
        engine.handle(n(id = 2))
        assertEquals(1, fwd.sent.size)
        assertTrue(engine.audit.read().any { it[1] == "FORWARD_OK" })
    }

    @Test fun contentOmittedUnlessForwardContentIsOn() {
        s.captureEnabled = true
        configure()
        s.setPolicy("com.example.chat", AppPolicy(consented = true, forward = true, forwardContent = false))
        engine.handle(n())
        assertFalse(String(fwd.sent.single().body).contains("hello fixture"))
        s.setPolicy("com.example.chat", AppPolicy(consented = true, forward = true, forwardContent = true))
        engine.handle(n(id = 2))
        assertTrue(String(fwd.sent.last().body).contains("hello fixture"))
    }

    @Test fun secretNeverAppearsInBodyOrAudit() {
        s.captureEnabled = true
        s.endpoint = EP
        s.setSecret("TOPSECRETKEY".toByteArray())
        s.deviceId = "11111111-2222-4333-8444-555555555555"
        s.setPolicy("com.example.chat", AppPolicy(consented = true, forward = true, forwardContent = true))
        engine.handle(n())
        assertFalse(String(fwd.sent.single().body).contains("TOPSECRETKEY"))
        assertFalse(engine.audit.read().flatten().any { it.contains("TOPSECRETKEY") })
    }

    @Test fun noContentNotificationsAreMarked() {
        s.captureEnabled = true
        s.setPolicy("com.example.chat", AppPolicy(consented = true))
        engine.handle(n(text = ""))
        assertEquals("false", engine.log.read().single()[6])
    }

    @Test fun stopAndWipe() {
        s.captureEnabled = true
        s.setPolicy("com.example.chat", AppPolicy(consented = true))
        engine.handle(n())
        engine.wipeLog()
        assertTrue(engine.log.read().isEmpty())
        engine.stopCapture()
        assertFalse(s.captureEnabled)
        assertEquals(Outcome.CAPTURE_OFF, engine.handle(n(id = 9)))
    }
}
