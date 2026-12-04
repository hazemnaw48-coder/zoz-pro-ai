package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** Phase A3: the local log is sealed at rest, a legacy plaintext file is migrated, and a bad blob fails closed. */
class EncryptedStoreTest {
    private fun key(): SecretKey {
        val g = KeyGenerator.getInstance("AES")
        g.init(256)
        return g.generateKey()
    }

    private fun entry(id: String, text: String = "سعر المنتج 250 جنيه") = LogEntry(
        id = id, app = WaApp.WHATSAPP, conversationKey = "+201000000000", conversation = "Ahmed",
        isGroup = false, messages = listOf(LogMessage("Ahmed", text, 1000L, false)),
        category = Category.PRICE, priority = Priority.NORMAL, lang = Lang.AR, summary = "ملخص",
        replyDraft = "رد", taskDraft = null, status = Status.DRAFT, createdMs = 1000L, updatedMs = 1000L
    )

    private fun tempFile(): File = File.createTempFile("nabd-log", ".bin").also { it.deleteOnExit() }

    @Test fun round_trip_put_read_delete() {
        val f = tempFile()
        val k = key()
        val s = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        s.put(entry("a"))
        s.put(entry("b"))
        assertEquals(2, s.all().size)
        assertEquals(setOf("a", "b"), s.all().map { it.id }.toSet())
        s.delete("a")
        assertEquals(listOf("b"), s.all().map { it.id })
    }

    @Test fun file_on_disk_is_sealed_and_holds_no_plaintext() {
        val f = tempFile()
        val k = key()
        val s = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        s.put(entry("a"))
        val bytes = f.readBytes()
        assertTrue(bytes.size > 5)
        assertEquals("NBD1", String(bytes.copyOfRange(0, 4), Charsets.US_ASCII))
        val asText = String(bytes, Charsets.ISO_8859_1)
        assertFalse(asText.contains("سعر"))
        assertFalse(asText.contains("Ahmed"))
    }

    @Test fun a_tampered_blob_is_quarantined_and_reads_empty() {
        val f = tempFile()
        val k = key()
        val s = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        s.put(entry("a"))
        val bytes = f.readBytes()
        bytes[bytes.size - 1] = (bytes[bytes.size - 1].toInt() xor 0x01).toByte()
        f.writeBytes(bytes)
        val s2 = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        assertEquals(0, s2.all().size)
        assertEquals("ENC_TAG_MISMATCH", s2.lastErrorCode)
        assertFalse(f.exists())
        assertTrue(f.parentFile.listFiles()!!.any { it.name.startsWith(f.name + ".corrupt-") })
    }

    @Test fun a_wrong_key_cannot_open_the_file() {
        val f = tempFile()
        val k1 = key()
        EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k1 })).put(entry("a"))
        val other = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { key() }))
        assertEquals(0, other.all().size)
        assertEquals("ENC_TAG_MISMATCH", other.lastErrorCode)
    }

    @Test fun legacy_plaintext_file_is_migrated_in_place() {
        val f = tempFile()
        f.writeText(Codec.encode(entry("legacy")), Charsets.UTF_8)
        val k = key()
        val s = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        assertEquals(listOf("legacy"), s.all().map { it.id })
        val bytes = f.readBytes()
        assertEquals("NBD1", String(bytes.copyOfRange(0, 4), Charsets.US_ASCII))
        assertFalse(String(bytes, Charsets.ISO_8859_1).contains("سعر"))
    }

    @Test fun wipe_also_removes_quarantined_blobs() {
        val f = tempFile()
        val k = key()
        val s = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        s.put(entry("a"))
        val bytes = f.readBytes()
        bytes[bytes.size - 1] = (bytes[bytes.size - 1].toInt() xor 0x01).toByte()
        f.writeBytes(bytes)
        val s2 = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        s2.all()
        assertTrue(f.parentFile.listFiles()!!.any { it.name.startsWith(f.name + ".corrupt-") })
        s2.clear()
        assertFalse(f.parentFile.listFiles()!!.any { it.name.startsWith(f.name + ".corrupt-") })
    }

    @Test fun prune_and_clear_still_work_on_the_sealed_file() {
        val f = tempFile()
        val k = key()
        val s = EncryptedFileLogStore(f, AesGcmBlockCipher(key = { k }))
        s.put(entry("old").copy(updatedMs = 1_000L))
        s.put(entry("new").copy(updatedMs = 9_000_000L))
        assertEquals(1, s.pruneOlderThan(5_000_000L))
        assertEquals(listOf("new"), s.all().map { it.id })
        s.clear()
        assertFalse(f.exists())
        assertEquals(0, s.all().size)
    }
}
