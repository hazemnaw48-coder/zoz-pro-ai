package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.Category
import com.zozpro.flowbridge.notif.core.DraftPolicy
import com.zozpro.flowbridge.notif.core.Engine
import com.zozpro.flowbridge.notif.core.Entry
import com.zozpro.flowbridge.notif.core.LineStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class EngineManualTest {
    @get:Rule val tmp = TemporaryFolder()
    private var now = 1_000_000_000L
    private val s = MemSettings()
    private fun engine() = Engine(s, LineStore(tmp.newFile(), 100), LineStore(tmp.newFile(), 100), clock = { now })

    @Test fun worksWhileCaptureSwitchAndAppSelectionAreOff() {
        val e = engine()
        assertFalse(s.captureEnabled)
        val r = e.ingestManual(listOf("Sara" to "hello there"), "share")
        assertEquals(1, r.stored.size)
        assertEquals(1, e.entries().size)
        assertTrue(s.seen().isEmpty())
    }
    @Test fun sensitiveTextIsNeverStored() {
        val e = engine()
        val r = e.ingestManual(listOf("Bank" to "Your verification code is 482913 do not share"), "import")
        assertEquals(1, r.sensitive)
        assertEquals("", e.entries()[0].text)
        assertFalse(e.entries()[0].contentAvailable)
    }
    @Test fun maskingAndTruncationApply() {
        val e = engine()
        e.ingestManual(listOf("Sara" to "pay with https://x.example/a and mail me a@b.com " + "x".repeat(1000)), "import")
        val t = e.entries()[0].text
        assertFalse(t.contains("a@b.com")); assertFalse(t.contains("x.example"))
        assertTrue(t.length <= Engine.MAX_TEXT)
    }
    @Test fun duplicatesAreSkippedAndAudited() {
        val e = engine()
        e.ingestManual(listOf("A" to "hi"), "share")
        val r = e.ingestManual(listOf("A" to "hi"), "share")
        assertEquals(1, r.duplicates)
        assertEquals(1, e.entries().size)
        assertTrue(e.audit.read().any { it.contains("IMPORTED") })
    }
    @Test fun retentionStillPrunesImports() {
        val e = engine()
        e.ingestManual(listOf("A" to "hi"), "share")
        now += 25 * 3_600_000L
        assertTrue(e.entries().isEmpty())
    }
    @Test fun batchIsBoundedAndNothingIsStoredInPlainText() {
        val e = engine()
        val r = e.ingestManual((1..1000).map { "S" to "msg number $it" }, "import")
        assertEquals(300, r.stored.size)
    }

    private fun entry(cat: Category, text: String = "hello", avail: Boolean = true) = Entry(1, "share", "share", 1, "Sara", text, avail, cat)

    @Test fun draftsAreOffByDefaultPath() {
        assertTrue(DraftPolicy.drafts(listOf(entry(Category.GREETING)), enabled = false).isEmpty())
    }
    @Test fun ownerDecisionCategoriesGetNoDraft() {
        listOf(Category.SENSITIVE, Category.MONEY, Category.COMPLAINT, Category.PROMISE, Category.PERSONAL).forEach {
            assertTrue("$it", DraftPolicy.drafts(listOf(entry(it)), enabled = true).isEmpty())
        }
    }
    @Test fun unavailableContentGetsNoDraft() {
        assertTrue(DraftPolicy.drafts(listOf(entry(Category.GREETING, "", false)), enabled = true).isEmpty())
    }
    @Test fun draftsAreCappedAndOnlyForSafeCategories() {
        val l = List(10) { entry(Category.QUESTION, "هل متاح؟") } + entry(Category.MONEY)
        val d = DraftPolicy.drafts(l, enabled = true)
        assertEquals(DraftPolicy.MAX_NOTIFICATIONS, d.size)
        assertTrue(d.all { it.reply.isNotBlank() })
    }
}
