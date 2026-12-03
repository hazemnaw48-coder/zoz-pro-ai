package com.zozpro.nabdhub.core

import java.security.MessageDigest
import java.time.Instant
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Wire contract of mehwar-nabd-ingest (docs/NABD_INGEST_DESIGN.reference.md, sections 3, 5 and 13).
 * The endpoint does not exist yet: this client is unconnected and is tested only against the published test vector.
 */
object Payload {
    const val PATH = "/functions/v1/mehwar-nabd-ingest"
    private val UUID_RE = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
    private val PKG_RE = Regex("^[a-z][a-z0-9_]*(\\.[a-z0-9_]+)+$")

    fun isDeviceId(s: String) = UUID_RE.matches(s)
    fun isPackage(s: String) = s.length in 3..150 && PKG_RE.matches(s)

    fun jsonEscape(s: String): String {
        val sb = StringBuilder()
        for (c in s) when {
            c == '"' -> sb.append("\\\"")
            c == '\\' -> sb.append("\\\\")
            c == '\n' -> sb.append("\\n")
            c == '\r' -> sb.append("\\r")
            c == '\t' -> sb.append("\\t")
            c.code < 0x20 -> sb.append("\\u%04x".format(c.code))
            else -> sb.append(c)
        }
        return sb.toString()
    }

    fun category(pkg: String): String = when {
        pkg.startsWith("com.whatsapp") || pkg.startsWith("org.telegram") || pkg.contains("messag") || pkg.contains("sms") -> "message"
        pkg.contains("gm.mail") || pkg.contains(".mail") || pkg.contains("email") -> "email"
        pkg.contains("calendar") -> "calendar"
        else -> "other"
    }

    /**
     * Field order and spelling follow the schema v1 test vector. [masked] must already be passed through [Redact].
     * Title and text are empty strings unless [includeContent] is true. Nothing here is a secret.
     * selected_by_user is always true: only apps the user selected for forwarding reach this function.
     */
    fun build(masked: Captured, eventId: String, includeContent: Boolean): String {
        val withContent = includeContent && masked.contentAvailable
        val title = if (withContent) masked.title else ""
        val text = if (withContent) masked.text else ""
        return "{\"schema\":1" +
            ",\"event_id\":\"" + jsonEscape(eventId) + "\"" +
            ",\"posted_at\":\"" + Instant.ofEpochMilli(masked.postTime).toString().let { if (it.contains('.')) it.substringBefore('.') + "Z" else it } + "\"" +
            ",\"app_package\":\"" + jsonEscape(masked.pkg) + "\"" +
            ",\"category\":\"" + category(masked.pkg) + "\"" +
            ",\"title\":\"" + jsonEscape(title) + "\"" +
            ",\"text\":\"" + jsonEscape(text) + "\"" +
            ",\"selected_by_user\":true}"
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    fun hmacHex(key: ByteArray, message: ByteArray): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(message).joinToString("") { "%02x".format(it) }
    }

    /** Five lines joined by LF, no trailing newline: POST, path, timestamp (unix seconds), nonce, sha256 hex of the raw body. */
    fun signedString(timestampSec: String, nonce: String, body: ByteArray): String =
        listOf("POST", PATH, timestampSec, nonce, sha256Hex(body)).joinToString("\n")

    fun sign(secret: ByteArray, timestampSec: String, nonce: String, body: ByteArray): String =
        hmacHex(secret, signedString(timestampSec, nonce, body).toByteArray(Charsets.UTF_8))

    /** 16 random bytes as base64url without padding: exactly 22 characters. */
    fun newNonce(random: java.security.SecureRandom = java.security.SecureRandom()): String {
        val b = ByteArray(16)
        random.nextBytes(b)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(b)
    }

    /** The enrollment secret arrives as base64url of 32 raw bytes. Returns null when it is not exactly that. */
    fun decodeSecret(b64url: String): ByteArray? = try {
        Base64.getUrlDecoder().decode(b64url.trim()).takeIf { it.size == 32 }
    } catch (e: IllegalArgumentException) {
        null
    }
}
