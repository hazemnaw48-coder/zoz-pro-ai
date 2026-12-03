package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.AesGcmCodec
import com.zozpro.flowbridge.notif.core.Captured
import com.zozpro.flowbridge.notif.core.Engine
import com.zozpro.flowbridge.notif.core.LineStore
import com.zozpro.flowbridge.notif.core.Outcome
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CodecTest {
    @get:Rule val tmp = TemporaryFolder()
    private fun newKey(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    @Test fun roundTripAndFreshIvEachTime() {
        val k = newKey(); val c = AesGcmCodec { k }
        val a = c.seal("مرحبا hello"); val b = c.seal("مرحبا hello")
        assertNotEquals(a, b)
        assertEquals("مرحبا hello", c.open(a))
    }

    @Test fun tamperedOrWrongKeyOrGarbageIsRejected() {
        val c = AesGcmCodec { newKey() }
        val s = c.seal("secret text")
        val flipped = s.dropLast(2) + (if (s.takeLast(2) == "AA") "BB" else "AA")
        assertNull(c.open(flipped))
        val k1 = newKey(); val k2 = newKey()
        assertNull(AesGcmCodec { k2 }.open(AesGcmCodec { k1 }.seal("x")))
        assertNull(c.open("not base64 !!"))
        assertNull(c.open(""))
    }

    @Test fun engineFilesHoldNoPlaintextAndSurviveReopen() {
        val k = newKey(); val codec = AesGcmCodec { k }
        val entries = tmp.newFile(); val audit = tmp.newFile()
        val s = MemSettings().apply { captureEnabled = true; setSelected("com.whatsapp", true) }
        val e = Engine(s, LineStore(entries, 50, codec), LineStore(audit, 50, codec))
        assertEquals(Outcome.CAPTURED, e.handle(Captured("com.whatsapp", "WhatsApp", 1, 5, "Sara Ahmed", "متى تفتحون؟ hello world")))
        val disk = entries.readText() + audit.readText()
        assertFalse(disk.contains("Sara")); assertFalse(disk.contains("hello")); assertFalse(disk.contains("متى"))
        assertFalse(disk.contains("com.whatsapp")); assertFalse(disk.contains("CAPTURED"))
        // reopen with the same key: readable
        val e2 = Engine(s, LineStore(entries, 50, codec), LineStore(audit, 50, codec))
        assertEquals("Sara Ahmed", e2.entries().single().title)
        // reopen with another key (e.g. reinstall): unreadable, no crash
        val e3 = Engine(s, LineStore(entries, 50, AesGcmCodec { newKey() }), LineStore(audit, 50, AesGcmCodec { newKey() }))
        assertTrue(e3.entries().isEmpty())
    }

    @Test fun wipeDeletesTheEncryptedFile() {
        val k = newKey(); val codec = AesGcmCodec { k }
        val entries = tmp.newFile()
        val s = MemSettings().apply { captureEnabled = true; setSelected("com.whatsapp", true) }
        val e = Engine(s, LineStore(entries, 50, codec), LineStore(tmp.newFile(), 50, codec))
        e.handle(Captured("com.whatsapp", "WhatsApp", 1, 5, "t", "hello"))
        e.wipeLog()
        assertFalse(entries.exists())
    }
}
