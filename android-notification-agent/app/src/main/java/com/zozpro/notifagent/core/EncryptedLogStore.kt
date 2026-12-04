package com.zozpro.notifagent.core

import java.io.File
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Seals and opens a byte blob. The key itself never enters this module: it is injected. */
interface BlockCipher {
    fun seal(plain: ByteArray): ByteArray
    fun open(sealed: ByteArray): ByteArray
}

class StoreCorruptException(message: String) : Exception(message)

/**
 * AES-256-GCM blob cipher. On Android the key comes from the Keystore (com.zozpro.notifagent.KeystoreKeyProvider);
 * in JVM tests it comes from a generated key. Format: "NBD1" | version(1) | nonce(12) | ciphertext+tag.
 */
class AesGcmBlockCipher(private val key: () -> SecretKey, private val random: SecureRandom = SecureRandom()) : BlockCipher {
    override fun seal(plain: ByteArray): ByteArray {
        val nonce = ByteArray(NONCE_BYTES)
        random.nextBytes(nonce)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, nonce))
        val ct = c.doFinal(plain)
        val out = ByteArray(MAGIC.size + 1 + nonce.size + ct.size)
        System.arraycopy(MAGIC, 0, out, 0, MAGIC.size)
        out[MAGIC.size] = VERSION
        System.arraycopy(nonce, 0, out, MAGIC.size + 1, nonce.size)
        System.arraycopy(ct, 0, out, MAGIC.size + 1 + nonce.size, ct.size)
        return out
    }

    override fun open(sealed: ByteArray): ByteArray {
        if (sealed.size < MAGIC.size + 1 + NONCE_BYTES + 16) throw StoreCorruptException("short_blob")
        for (i in MAGIC.indices) if (sealed[i] != MAGIC[i]) throw StoreCorruptException("bad_magic")
        if (sealed[MAGIC.size] != VERSION) throw StoreCorruptException("bad_version")
        val off = MAGIC.size + 1
        val nonce = sealed.copyOfRange(off, off + NONCE_BYTES)
        val ct = sealed.copyOfRange(off + NONCE_BYTES, sealed.size)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, nonce))
        return try {
            c.doFinal(ct)
        } catch (_: Exception) {
            throw StoreCorruptException("tag_mismatch")
        }
    }

    companion object {
        val MAGIC = byteArrayOf(0x4E, 0x42, 0x44, 0x31) // "NBD1"
        const val VERSION: Byte = 1
        const val NONCE_BYTES = 12
        const val TAG_BITS = 128
    }
}

/**
 * Same contract as FileLogStore but the file on disk is always sealed (phase A3).
 * A legacy plaintext file is encrypted in place on first read. A blob that fails to open is quarantined
 * and the store starts empty, so a corrupt or swapped file can never be read as data (fail closed).
 */
class EncryptedFileLogStore(private val file: File, private val cipher: BlockCipher) : LogStore {
    @Volatile
    var lastErrorCode: String = "none"
        private set

    private fun isSealed(bytes: ByteArray): Boolean {
        if (bytes.size < AesGcmBlockCipher.MAGIC.size) return false
        for (i in AesGcmBlockCipher.MAGIC.indices) if (bytes[i] != AesGcmBlockCipher.MAGIC[i]) return false
        return true
    }

    private fun readMap(): LinkedHashMap<String, LogEntry> {
        val m = LinkedHashMap<String, LogEntry>()
        if (!file.exists()) return m
        val bytes = file.readBytes()
        if (bytes.isEmpty()) return m
        val text = try {
            if (isSealed(bytes)) {
                String(cipher.open(bytes), Charsets.UTF_8)
            } else {
                val legacy = String(bytes, Charsets.UTF_8)
                writeAtomically(cipher.seal(bytes))
                legacy
            }
        } catch (_: StoreCorruptException) {
            lastErrorCode = "ENC_TAG_MISMATCH"
            quarantine()
            return m
        }
        text.split('\n').forEach { l -> if (l.isNotBlank()) Codec.decode(l)?.let { m[it.id] = it } }
        return m
    }

    private fun quarantine() {
        val target = File(file.path + ".corrupt-" + System.currentTimeMillis())
        try {
            file.renameTo(target)
        } catch (_: Exception) {
            file.delete()
        }
    }

    private fun writeAtomically(bytes: ByteArray) {
        file.parentFile?.mkdirs()
        val tmp = File(file.path + ".tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(file)) {
            file.delete()
            tmp.renameTo(file)
        }
    }

    private fun save(m: Map<String, LogEntry>) {
        val plain = m.values.joinToString("\n") { Codec.encode(it) }.toByteArray(Charsets.UTF_8)
        writeAtomically(cipher.seal(plain))
    }

    @Synchronized
    override fun all(): List<LogEntry> = readMap().values.sortedByDescending { it.updatedMs }

    @Synchronized
    override fun put(e: LogEntry) {
        val m = readMap(); m[e.id] = e; save(m)
    }

    @Synchronized
    override fun delete(id: String) {
        val m = readMap(); if (m.remove(id) != null) save(m)
    }

    /** Wipe removes the sealed file itself, not just its rows, and any quarantined blob next to it. */
    @Synchronized
    override fun clear() {
        file.delete()
        File(file.path + ".tmp").delete()
        file.parentFile?.listFiles()?.forEach { f ->
            if (f.name.startsWith(file.name + ".corrupt-")) f.delete()
        }
    }

    @Synchronized
    override fun pruneOlderThan(cutoffMs: Long): Int {
        val m = readMap()
        val old = m.values.filter { it.updatedMs < cutoffMs }.map { it.id }
        if (old.isNotEmpty()) { old.forEach { m.remove(it) }; save(m) }
        return old.size
    }
}
