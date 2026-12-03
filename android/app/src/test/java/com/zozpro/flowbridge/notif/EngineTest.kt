package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.Captured
import com.zozpro.flowbridge.notif.core.Category
import com.zozpro.flowbridge.notif.core.Engine
import com.zozpro.flowbridge.notif.core.LineStore
import com.zozpro.flowbridge.notif.core.Outcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class EngineTest {
    @get:Rule val tmp = TemporaryFolder()
    private var now = 1_000_000_000L
    private val s = MemSettings()
    private fun engine(): Engine = Engine(
        s, LineStore(tmp.newFile(), 100), LineStore(tmp.newFile(), 100), clock = { now },
    )
    private fun n(pkg: String = "com.whatsapp", id: Int = 1, t: Long = 5, title: String = "Sara", text: String = "hello there") =
        Captured(pkg, "WhatsApp", id, t, title, text)

    @Test fun offByDefaultDropsEverythingAndRemembersNothing() {
        val e = engine()
        assertEquals(Outcome.CAPTURE_OFF, e.handle(n()))
        assertTrue(s.seen().isEmpty())
        assertTrue(e.entries().isEmpty())
    }

    @Test fun unselectedAppIsNotStored() {
        val e = engine(); s.captureEnabled = true
        assertEquals(Outcome.NOT_SELECTED, e.handle(n()))
        assertTrue(e.entries().isEmpty())
        assertEquals("WhatsApp", s.seen()["com.whatsapp"])
    }

    @Test fun selectedAppIsStoredMaskedAndTruncated() {
        val e = engine(); s.captureEnabled = true; s.setSelected("com.whatsapp", true)
        val long = "x".repeat(500)
        assertEquals(Outcome.CAPTURED, e.handle(n(text = "write me at a@b.com $long")))
        val en = e.entries().single()
        assertFalse(en.text.contains("a@b.com"))
        assertTrue(en.text.length <= Engine.MAX_TEXT)
    }

    @Test fun duplicateIsHandledOnce() {
        val e = engine(); s.captureEnabled = true; s.setSelected("com.whatsapp", true)
        assertEquals(Outcome.CAPTURED, e.handle(n()))
        assertEquals(Outcome.DUPLICATE, e.handle(n()))
        assertEquals(1, e.entries().size)
    }

    @Test fun otpAndCardAreNeverStored() {
        val e = engine(); s.captureEnabled = true; s.setSelected("com.whatsapp", true)
        e.handle(n(id = 1, title = "Bank", text = "Your verification code is 482913"))
        e.handle(n(id = 2, title = "Shop", text = "card 4111 1111 1111 1111 expires soon"))
        e.handle(n(id = 3, title = "Bank", text = "رمز التحقق 9921"))
        val all = e.entries()
        assertEquals(3, all.size)
        all.forEach {
            assertEquals(Category.SENSITIVE, it.category)
            assertEquals("", it.text); assertEquals("", it.title); assertFalse(it.contentAvailable)
        }
        val raw = tmp.root.listFiles()!!.joinToString { it.readText() }
        assertFalse(raw.contains("482913")); assertFalse(raw.contains("4111")); assertFalse(raw.contains("9921"))
    }

    @Test fun retentionDeletesOldEntries() {
        val e = engine(); s.captureEnabled = true; s.setSelected("com.whatsapp", true); s.retentionHours = 1
        e.handle(n(id = 1, text = "first"))
        now += 2 * 3_600_000L
        e.handle(n(id = 2, text = "second"))
        val en = e.entries()
        assertEquals(1, en.size); assertEquals("second", en.single().text)
    }

    @Test fun stopHaltsCaptureImmediately() {
        val e = engine(); s.captureEnabled = true; s.setSelected("com.whatsapp", true)
        e.stopCapture()
        assertEquals(Outcome.CAPTURE_OFF, e.handle(n()))
    }

    @Test fun wipeClearsEntriesAndAllowsSameNotificationAgain() {
        val e = engine(); s.captureEnabled = true; s.setSelected("com.whatsapp", true)
        e.handle(n()); e.wipeLog()
        assertTrue(e.entries().isEmpty())
        assertEquals(Outcome.CAPTURED, e.handle(n()))
    }

    @Test fun deselectingAppStopsCapture() {
        val e = engine(); s.captureEnabled = true; s.setSelected("com.whatsapp", true)
        s.setSelected("com.whatsapp", false)
        assertEquals(Outcome.NOT_SELECTED, e.handle(n()))
    }
}
