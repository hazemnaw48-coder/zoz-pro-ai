package com.zozpro.flowbridge.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CompanionCoreTest {
    private val on = CompanionConfig(captureEnabled = true)

    private fun raw(
        app: WaApp = WaApp.WHATSAPP, title: String? = "Ahmed", text: String? = null, lines: List<RawLine> = emptyList(),
        group: Boolean = false, summary: Boolean = false, ongoing: Boolean = false, call: Boolean = false, at: Long = 1000
    ) = RawNotification(app, "conv-1", title, text, lines, group, summary, ongoing, call, at)

    private fun msg(text: String, sender: String = "Ahmed", t: Long = 1000, conv: String = "c") =
        IncomingMessage(WaApp.WHATSAPP, conv, sender, sender, text, NotificationParser.isMedia(text), t)

    @Test fun captureOffSkipsEverything() {
        val r = NotificationParser.parse(raw(text = "hi"), CompanionConfig(captureEnabled = false))
        assertEquals(ParseResult.Skipped(SkipReason.CAPTURE_OFF), r)
    }

    @Test fun modeFiltersApps() {
        val bizOnly = CompanionConfig(true, CaptureMode.BUSINESS_ONLY)
        assertEquals(ParseResult.Skipped(SkipReason.APP_NOT_SELECTED), NotificationParser.parse(raw(text = "x"), bizOnly))
        assertTrue(NotificationParser.parse(raw(app = WaApp.BUSINESS, text = "x"), bizOnly) is ParseResult.Messages)
        val waOnly = CompanionConfig(true, CaptureMode.WHATSAPP_ONLY)
        assertEquals(ParseResult.Skipped(SkipReason.APP_NOT_SELECTED), NotificationParser.parse(raw(app = WaApp.BUSINESS, text = "x"), waOnly))
    }

    @Test fun skipsSummaryOngoingCallAndSystemText() {
        assertEquals(ParseResult.Skipped(SkipReason.GROUP_SUMMARY), NotificationParser.parse(raw(text = "x", summary = true), on))
        assertEquals(ParseResult.Skipped(SkipReason.ONGOING), NotificationParser.parse(raw(text = "x", ongoing = true), on))
        assertEquals(ParseResult.Skipped(SkipReason.CALL), NotificationParser.parse(raw(text = "x", call = true), on))
        assertEquals(ParseResult.Skipped(SkipReason.SYSTEM_TEXT), NotificationParser.parse(raw(text = "Checking for new messages"), on))
    }

    @Test fun hiddenContentCountersAreNotTreatedAsMessages() {
        assertEquals(ParseResult.Skipped(SkipReason.HIDDEN_CONTENT), NotificationParser.parse(raw(text = "3 new messages"), on))
        assertEquals(ParseResult.Skipped(SkipReason.HIDDEN_CONTENT), NotificationParser.parse(raw(text = "5 messages from 2 chats"), on))
        assertEquals(ParseResult.Skipped(SkipReason.HIDDEN_CONTENT), NotificationParser.parse(raw(text = "3 رسائل جديدة"), on))
        assertTrue(NotificationParser.isHidden("2 new messages"))
        assertFalse(NotificationParser.isHidden("I sent 3 new messages yesterday"))
    }

    @Test fun oneToOneUsesTitleAsSender() {
        val r = NotificationParser.parse(raw(title = "Sara", text = "Are you free tonight?"), on) as ParseResult.Messages
        assertEquals("Sara", r.items.single().sender)
        assertEquals("Are you free tonight?", r.items.single().text)
    }

    @Test fun groupSplitsSenderFromPlainText() {
        val r = NotificationParser.parse(raw(title = "Team", text = "Omar: meeting at 5", group = true), on) as ParseResult.Messages
        assertEquals("Omar", r.items.single().sender)
        assertEquals("Team", r.items.single().conversation)
        assertEquals("meeting at 5", r.items.single().text)
    }

    @Test fun messagingStyleLinesGiveEveryMessage() {
        val lines = listOf(RawLine("Omar", "one", 1), RawLine("Omar", "two", 2))
        val r = NotificationParser.parse(raw(title = "Team", lines = lines, group = true), on) as ParseResult.Messages
        assertEquals(listOf("one", "two"), r.items.map { it.text })
    }

    @Test fun excludedSenderOrConversationIsDropped() {
        val cfg = on.copy(excluded = setOf("  SARA "))
        assertEquals(ParseResult.Skipped(SkipReason.EXCLUDED), NotificationParser.parse(raw(title = "sara", text = "hello"), cfg))
        val grp = on.copy(excluded = setOf("team"))
        assertEquals(ParseResult.Skipped(SkipReason.EXCLUDED), NotificationParser.parse(raw(title = "Team", text = "Omar: x", group = true), grp))
    }

    @Test fun mediaPlaceholderDetectedButLongTextIsNot() {
        assertTrue(NotificationParser.isMedia("\uD83D\uDCF7 Photo"))
        assertTrue(NotificationParser.isMedia("رسالة صوتية (0:12)"))
        assertFalse(NotificationParser.isMedia("Please send me the photo of the contract we discussed yesterday evening"))
    }

    @Test fun dedupDropsRepeatsAndForgetsAfterTtl() {
        val d = Deduper(ttlMs = 1000)
        val m = msg("hello")
        assertTrue(d.isNew(m, 0))
        assertFalse(d.isNew(m, 500))
        assertTrue(d.isNew(m, 5000))
        assertTrue(d.isNew(msg("hello again"), 5000))
    }

    @Test fun batcherMergesConsecutiveMessagesAndFlushesAfterQuiet() {
        val b = MessageBatcher(windowMs = 8000)
        assertTrue(b.add(msg("a", t = 1), 0).isEmpty())
        assertTrue(b.add(msg("b", t = 2), 3000).isEmpty())
        assertTrue(b.flushDue(9000).isEmpty())
        val out = b.flushDue(11500)
        assertEquals(1, out.size)
        assertEquals(listOf("a", "b"), out[0].messages.map { it.text })
        assertTrue(b.flushDue(99999).isEmpty())
    }

    @Test fun batcherKeepsConversationsApart() {
        val b = MessageBatcher(windowMs = 1000)
        b.add(msg("a", conv = "c1"), 0)
        b.add(msg("b", conv = "c2"), 0)
        assertEquals(2, b.flushDue(2000).size)
    }

    @Test fun batcherClosesOversizedBatch() {
        val b = MessageBatcher(windowMs = 8000, maxPerBatch = 3)
        b.add(msg("1", t = 1), 0); b.add(msg("2", t = 2), 0)
        val closed = b.add(msg("3", t = 3), 0)
        assertEquals(1, closed.size)
        assertEquals(3, closed[0].messages.size)
    }

    private fun batchOf(vararg texts: String) = Batch(
        WaApp.WHATSAPP, "c", "Ahmed", "Ahmed", texts.mapIndexed { i, t -> msg(t, t = i.toLong()) }, 0, texts.size.toLong()
    )

    @Test fun localEngineSuggestsInTheMessageLanguageAndNeverSends() {
        val e = LocalRuleEngine()
        val ar = e.suggest(batchOf("إزاي الحال؟"))
        assertEquals("question", ar.kind)
        assertTrue(ar.reply!!.any { it in '\u0600'..'\u06FF' })
        val en = e.suggest(batchOf("Can you send the file?"))
        assertEquals("question", en.kind)
        assertTrue(en.reply!!.startsWith("Got your message"))
        assertEquals("thanks", e.suggest(batchOf("thanks a lot")).kind)
        assertEquals("greeting", e.suggest(batchOf("hello")).kind)
        assertEquals("general", e.suggest(batchOf("this is fine")).kind)
        assertEquals("media", e.suggest(batchOf("\uD83D\uDCF7 Photo")).kind)
    }

    @Test fun summaryMentionsCountForBatches() {
        val s = LocalRuleEngine().suggest(batchOf("one", "two", "three"))
        assertTrue(s.summary.contains("3"))
        assertTrue(s.summary.contains("three"))
    }
}
