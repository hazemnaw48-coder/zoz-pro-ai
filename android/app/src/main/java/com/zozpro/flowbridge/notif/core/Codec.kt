package com.zozpro.flowbridge.notif.core

import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Seals one line of text. [open] returns null when the data is damaged, tampered with, or sealed under another key. */
interface Codec {
    fun seal(plain: String): String
    fun open(sealed: String): String?
}

/** AES-256-GCM, random 12-byte IV per line, output is IV + ciphertext + tag in Base64 (no line breaks). */
class AesGcmCodec(private val key: () -> SecretKey) : Codec {
    private val rnd = SecureRandom()

    override fun seal(plain: String): String {
        val iv = ByteArray(IV_LEN).also { rnd.nextBytes(it) }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
        return Base64.getEncoder().encodeToString(iv + c.doFinal(plain.toByteArray(Charsets.UTF_8)))
    }

    override fun open(sealed: String): String? = try {
        val all = Base64.getDecoder().decode(sealed)
        if (all.size <= IV_LEN) null else {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, all.copyOfRange(0, IV_LEN)))
            String(c.doFinal(all.copyOfRange(IV_LEN, all.size)), Charsets.UTF_8)
        }
    } catch (e: Exception) {
        null
    }

    private companion object {
        const val IV_LEN = 12
        const val TAG_BITS = 128
    }
}
