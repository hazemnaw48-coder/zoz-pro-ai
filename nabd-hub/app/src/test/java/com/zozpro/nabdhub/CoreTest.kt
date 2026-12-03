package com.zozpro.nabdhub

import com.zozpro.nabdhub.core.Captured
import com.zozpro.nabdhub.core.HttpsForwarder
import com.zozpro.nabdhub.core.LineStore
import com.zozpro.nabdhub.core.Payload
import com.zozpro.nabdhub.core.Redact
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreTest {
    private fun vec(key: String): String {
        val txt = javaClass.getResourceAsStream("/nabd-ingest-test-vector.json")!!.readBytes().toString(Charsets.UTF_8)
        val m = Regex("\"" + key + "\": \"((?:[^\"\\\\]|\\\\.)*)\"").find(txt)!!
        return m.groupValues[1].replace("\\\"", "\"").replace("\\\\", "\\")
    }

    @Test fun hmacMatchesRfc4231Case2() {
        val h = Payload.hmacHex("Jefe".toByteArray(), "what do ya want for nothing?".toByteArray())
        assertEquals("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843", h)
    }

    @Test fun signatureMatchesPublishedVector() {
        val secret = Payload.decodeSecret(vec("secret_base64url"))!!
        assertEquals(vec("secret_hex"), secret.joinToString("") { "%02x".format(it) })
        val body = vec("body_utf8").toByteArray(Charsets.UTF_8)
        assertEquals(vec("body_sha256_hex"), Payload.sha256Hex(body))
        val signed = Payload.signedString(vec("timestamp"), vec("nonce"), body)
        assertEquals("POST\n/functions/v1/mehwar-nabd-ingest\n" + vec("timestamp") + "\n" + vec("nonce") + "\n" + vec("body_sha256_hex"), signed)
        assertEquals(vec("signature_hex"), Payload.sign(secret, vec("timestamp"), vec("nonce"), body))
    }

    @Test fun signatureChangesWithTimestampNonceBody() {
        val k = ByteArray(32) { it.toByte() }
        val base = Payload.sign(k, "1", "n", "{}".toByteArray())
        assertTrue(base != Payload.sign(k, "2", "n", "{}".toByteArray()))
        assertTrue(base != Payload.sign(k, "1", "m", "{}".toByteArray()))
        assertTrue(base != Payload.sign(k, "1", "n", "{ }".toByteArray()))
    }

    @Test fun bodyFollowsSchemaV1AndVectorShape() {
        val c = Captured("com.example.chat", "Chat", 1, 1796292000000L, "Test", "hello")
        val body = Payload.build(c, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", includeContent = true)
        assertEquals(
            "{\"schema\":1,\"event_id\":\"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee\",\"posted_at\":\"2026-12-03T10:00:00Z\"," +
                "\"app_package\":\"com.example.chat\",\"category\":\"other\",\"title\":\"Test\",\"text\":\"hello\",\"selected_by_user\":true}",
            body,
        )
        assertFalse(body.contains("company_id") || body.contains("user_id"))
    }

    @Test fun nonceIs22UrlSafeChars() {
        val n = Payload.newNonce()
        assertEquals(22, n.length)
        assertTrue(Regex("^[A-Za-z0-9_-]{22}$").matches(n))
    }

    @Test fun secretMustBe32Bytes() {
        assertTrue(Payload.decodeSecret("AAEC") == null)
        assertTrue(Payload.decodeSecret("!!!") == null)
    }

    @Test fun deviceIdMustBeUuidV4() {
        assertTrue(Payload.isDeviceId("11111111-2222-4333-8444-555555555555"))
        assertFalse(Payload.isDeviceId("11111111-2222-1333-8444-555555555555"))
        assertFalse(Payload.isDeviceId("X"))
    }

    @Test fun jsonEscapes() {
        assertEquals("a\\\"b\\\\c\\n", Payload.jsonEscape("a\"b\\c\n"))
    }

    @Test fun payloadHasEmptyContentWhenUnavailableOrNotSelected() {
        val c = Captured("com.example.chat", "L", 1, 5000L, "t", "")
        assertTrue(Payload.build(c, "e", true).contains("\"text\":\"\""))
        val d = Captured("com.example.chat", "L", 1, 5000L, "t", "secret words")
        assertFalse(Payload.build(d, "e", false).contains("secret words"))
    }

    @Test fun ingestUrlRules() {
        val ok = "https://h.example/functions/v1/mehwar-nabd-ingest"
        assertTrue(HttpsForwarder.isIngestUrl(ok))
        assertFalse(HttpsForwarder.isIngestUrl("http://h.example/functions/v1/mehwar-nabd-ingest"))
        assertFalse(HttpsForwarder.isIngestUrl("$ok?x=1"))
        assertFalse(HttpsForwarder.isIngestUrl("https://u@h.example/functions/v1/mehwar-nabd-ingest"))
        assertFalse(HttpsForwarder.isIngestUrl("https://h.example/other"))
    }

    @Test fun redactMasksEmailUrlToken() {
        val m = Redact.mask("a@b.com https://x.y/z Ab12Cd34Ef56Gh78Ij90")
        assertFalse(m.contains("a@b.com"))
        assertFalse(m.contains("https://"))
        assertFalse(m.contains("Ab12Cd34"))
    }

    @Test fun lineStoreRoundTripAndCap() {
        val f = File.createTempFile("lsx", "t")
        val s = LineStore(f, 3)
        for (i in 1..5) s.append(listOf("a\tb$i", "line\nbreak", "back\\slash"))
        val rows = s.read()
        assertEquals(3, rows.size)
        assertEquals("a\tb5", rows.last()[0])
        assertEquals("line\nbreak", rows.last()[1])
        assertEquals("back\\slash", rows.last()[2])
    }
}
