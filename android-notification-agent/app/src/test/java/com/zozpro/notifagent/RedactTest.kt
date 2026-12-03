package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

/**
 * Redaction tests. Every string here is synthetic and invented for these tests; nothing in this
 * file is a real credential, email, or message.
 */
class RedactTest {
    private val T0 = 1_800_000_000_000L

    // Invented stand-ins, patterned but non-functional.
    private val fakeEmail = "person123@mail-example.test"
    private val fakeToken = "Xk9Qm2Zv7Lw4Nt8Ry6Bp3Hs1"
    private val fakeUrl = "https://link-example.test/abc123"

    @Test fun masks_email() {
        val out = Redact.mask("راسلني على $fakeEmail بعد الظهر")
        assertFalse(out.contains("mail-example.test"))
        assertTrue(out.contains(Redact.PLACEHOLDER))
        assertTrue(out.contains("راسلني على"))
    }

    @Test fun masks_url_and_www() {
        assertFalse(Redact.mask("شوف $fakeUrl ضروري").contains("link-example.test"))
        assertFalse(Redact.mask("زوروا www.site-example.test الآن").contains("site-example.test"))
    }

    @Test fun masks_long_token_like_string() {
        val out = Redact.mask("تحيه ل وكلاءي الذين يعملون من أجل تشغيل نظامنا $fakeToken")
        assertFalse(out.contains(fakeToken))
        assertTrue(out.contains(Redact.PLACEHOLDER))
        assertTrue(out.contains("تشغيل نظامنا"))
    }

    @Test fun keeps_normal_words_and_short_codes() {
        val sentence = "This is a completely ordinary sentence about internationalization and cooperation"
        assertEquals(sentence, Redact.mask(sentence))
        assertEquals("Order 987654321 confirmed", Redact.mask("Order 987654321 confirmed"))
        assertEquals("السعر ١٢٣٤ جنيه", Redact.mask("السعر ١٢٣٤ جنيه"))
    }

    @Test fun arabic_with_token_still_detects_arabic() {
        val text = "تحيه ل وكلاءي الذين يعملون من أجل تشغيل نظامنا $fakeToken $fakeEmail"
        assertEquals(Lang.AR, Classifier.detectLang(text))
    }

    @Test fun english_text_still_detects_english() {
        assertEquals(Lang.EN, Classifier.detectLang("Hello team, the meeting is at five tomorrow"))
    }

    private fun engine(cfg: AgentConfig, store: InMemoryLogStore) =
        Engine(store, { cfg }, { true })

    private fun raw(text: String) = RawNotification(
        app = WaApp.BUSINESS, conversationKey = "conv-test", title = "Test Sender",
        text = text, postedAtMs = T0
    )

    @Test fun stored_entry_never_contains_raw_secret() {
        val store = InMemoryLogStore()
        val e = engine(AgentConfig(captureEnabled = true), store)
        val out = e.process(raw("الطلب اتأكد $fakeToken والبريد $fakeEmail"), T0)
        assertEquals(1, out.stored.size)
        val entry = store.all().single()
        val everything = entry.messages.joinToString(" ") { it.text } + " " + entry.summary + " " + entry.replyDraft
        assertFalse(everything.contains(fakeToken))
        assertFalse(everything.contains("mail-example.test"))
        assertTrue(entry.messages.last().text.contains(Redact.PLACEHOLDER))
        assertEquals(Lang.AR, entry.lang)
    }

    @Test fun masked_text_dedups_on_repost() {
        val store = InMemoryLogStore()
        val e = engine(AgentConfig(captureEnabled = true), store)
        val msg = "تمام $fakeToken"
        assertEquals(1, e.process(raw(msg), T0).stored.size)
        // WhatsApp re-posts the same message; the masked comparison must still catch it.
        assertEquals(SkipReason.DUPLICATE, e.process(raw(msg), T0 + 5_000).skipped)
        assertEquals(1, store.all().size)
    }
}
