package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files

/** Synthetic-data acceptance tests. No real messages are used anywhere. */
class AcceptanceTest {
    private val T0 = 1_800_000_000_000L
    private fun on(mode: CaptureMode = CaptureMode.BOTH, ex: Set<String> = emptySet()) =
        AgentConfig(captureEnabled = true, mode = mode, excluded = ex)

    private fun engine(cfg: AgentConfig, store: LogStore = InMemoryLogStore(), access: () -> Boolean = { true }) =
        Pair(Engine(store, { cfg }, access), store)

    private fun dm(text: String, app: WaApp = WaApp.WHATSAPP, who: String = "Ahmed", t: Long = T0, key: String = "k1") =
        RawNotification(app, key, who, text, listOf(RawLine(who, text, t)), postedAtMs = t)

    // 1. individual
    @Test fun individual_message_is_stored_with_summary_reply_and_task() {
        val (e, s) = engine(on())
        val r = e.process(dm("كام سعر الباقة؟"), T0)
        assertNull(r.skipped)
        val x = s.all().single()
        assertEquals(Category.PRICE, x.category)
        assertEquals(Lang.AR, x.lang)
        assertTrue(x.summary.contains("Ahmed"))
        assertTrue(x.replyDraft.isNotBlank())
        assertNotNull(x.taskDraft)
        assertEquals(Status.DRAFT, x.status)
    }

    // 2. group
    @Test fun group_message_takes_sender_from_prefix_and_group_title() {
        val (e, s) = engine(on())
        val raw = RawNotification(WaApp.WHATSAPP, "g1", "Sales Team", "Mona: urgent, please send the invoice", isGroup = true, postedAtMs = T0)
        e.process(raw, T0)
        val x = s.all().single()
        assertTrue(x.isGroup)
        assertEquals("Sales Team", x.conversation)
        assertEquals("Mona", x.messages.single().sender)
        assertEquals(Category.URGENT, x.category)
        assertEquals(Priority.HIGH, x.priority)
        assertEquals(Lang.EN, x.lang)
    }

    // 3. business + app filter
    @Test fun business_notification_captured_and_filtered_by_mode() {
        val (e, s) = engine(on())
        e.process(dm("I want to order 2 items", WaApp.BUSINESS), T0)
        assertEquals(WaApp.BUSINESS, s.all().single().app)
        val (e2, s2) = engine(on(CaptureMode.WHATSAPP_ONLY))
        assertEquals(SkipReason.APP_NOT_SELECTED, e2.process(dm("hi", WaApp.BUSINESS), T0).skipped)
        assertTrue(s2.all().isEmpty())
        val (e3, s3) = engine(on(CaptureMode.BUSINESS_ONLY))
        assertEquals(SkipReason.APP_NOT_SELECTED, e3.process(dm("hi", WaApp.WHATSAPP), T0).skipped)
        assertTrue(s3.all().isEmpty())
    }

    // 4. long text and media
    @Test fun long_message_is_clipped_in_summary_and_media_is_marked() {
        val (e, s) = engine(on())
        val long = "تفاصيل ".repeat(400)
        e.process(dm(long), T0)
        val x = s.all().single()
        assertTrue(x.summary.length < 200)
        assertEquals(long.trim(), x.messages.single().text)
        val (e2, s2) = engine(on())
        e2.process(dm("\uD83D\uDCF7 Photo", t = T0 + 1, key = "k2", who = "Sara"), T0)
        val m = s2.all().single()
        assertTrue(m.messages.single().isMedia)
        assertEquals(Category.MEDIA, m.category)
        assertTrue(m.summary.contains("attachment"))
    }

    // 5. excluded chat
    @Test fun excluded_person_or_chat_is_never_stored() {
        val (e, s) = engine(on(ex = setOf("  ahmed ", "Family Group")))
        assertEquals(SkipReason.EXCLUDED, e.process(dm("hello"), T0).skipped)
        val grp = RawNotification(WaApp.WHATSAPP, "g", "Family Group", "Dad: dinner?", isGroup = true, postedAtMs = T0)
        assertEquals(SkipReason.EXCLUDED, e.process(grp, T0).skipped)
        assertTrue(s.all().isEmpty())
    }

    // 6. duplicates
    @Test fun repeated_posts_of_same_message_do_not_duplicate() {
        val (e, s) = engine(on())
        e.process(dm("hello there"), T0)
        assertEquals(SkipReason.DUPLICATE, e.process(dm("hello there"), T0 + 500).skipped)
        // WhatsApp re-posts history: old line plus a new one -> only the new one is added.
        val repost = RawNotification(WaApp.WHATSAPP, "k1", "Ahmed", null,
            listOf(RawLine("Ahmed", "hello there", T0), RawLine("Ahmed", "are you free?", T0 + 5_000)), postedAtMs = T0 + 5_000)
        e.process(repost, T0 + 5_000)
        val x = s.all().single()
        assertEquals(2, x.messages.size)
    }

    // 6b. batching
    @Test fun consecutive_messages_of_one_chat_merge_into_one_entry() {
        val (e, s) = engine(on())
        e.process(dm("السلام عليكم", t = T0), T0)
        e.process(dm("عايز اعرف الاسعار", t = T0 + 10_000), T0 + 10_000)
        e.process(dm("وبتوصلوا فين؟", t = T0 + 20_000), T0 + 20_000)
        val x = s.all().single()
        assertEquals(3, x.messages.size)
        assertEquals(Category.PRICE, x.category)
    }

    // 7. locked screen / hidden content
    @Test fun hidden_or_counter_notifications_store_nothing() {
        val (e, s) = engine(on())
        assertEquals(SkipReason.HIDDEN_CONTENT, e.process(dm("3 new messages", who = "WhatsApp"), T0).skipped)
        assertEquals(SkipReason.HIDDEN_CONTENT, e.process(dm("٣ رسائل جديدة".replace("٣", "3")), T0).skipped)
        assertEquals(SkipReason.HIDDEN_CONTENT, e.process(dm("2 messages from 2 chats"), T0).skipped)
        assertEquals(SkipReason.SYSTEM_TEXT, e.process(dm("Checking for new messages"), T0).skipped)
        val summary = dm("hello").copy(isGroupSummary = true)
        assertEquals(SkipReason.GROUP_SUMMARY, e.process(summary, T0).skipped)
        assertEquals(SkipReason.CALL, e.process(dm("Incoming voice call").copy(isCall = true), T0).skipped)
        assertTrue(s.all().isEmpty())
    }

    // 8. capture off (default)
    @Test fun capture_is_off_by_default_and_stops_immediately() {
        assertFalse(AgentConfig().captureEnabled)
        val dir = Files.createTempDirectory("zoz").toFile()
        val settings = SettingsStore(File(dir, "s.txt"))
        assertFalse(settings.load().captureEnabled)
        val store = InMemoryLogStore()
        val eng = Engine(store, { settings.load() })
        assertEquals(SkipReason.CAPTURE_OFF, eng.process(dm("hello"), T0).skipped)
        settings.save(settings.load().copy(captureEnabled = true))
        assertNull(eng.process(dm("hello"), T0).skipped)
        settings.save(settings.load().copy(captureEnabled = false)) // instant off, next notification is dropped
        assertEquals(SkipReason.CAPTURE_OFF, eng.process(dm("another one", t = T0 + 1, key = "k9"), T0 + 1).skipped)
        assertEquals(1, store.all().size)
    }

    // 9. wipe
    @Test fun wipe_removes_history_file() {
        val dir = Files.createTempDirectory("zoz").toFile()
        val f = File(dir, "log.txt")
        val store = FileLogStore(f)
        val eng = Engine(store, { on() })
        eng.process(dm("hello"), T0)
        eng.process(dm("urgent\nmultiline\ttab", who = "Omar", key = "k5", t = T0 + 1), T0 + 1)
        assertTrue(f.exists())
        assertEquals(2, FileLogStore(f).all().size) // survives reload, incl. newline/tab escapes
        assertEquals("urgent\nmultiline\ttab", FileLogStore(f).all().first { it.conversation == "Omar" }.messages.single().text)
        store.clear()
        assertFalse(f.exists())
        assertTrue(FileLogStore(f).all().isEmpty())
    }

    // 10. permission revoke
    @Test fun revoked_notification_access_drops_everything() {
        var granted = true
        val (e, s) = engine(on(), access = { granted })
        e.process(dm("hello"), T0)
        granted = false
        assertEquals(SkipReason.ACCESS_REVOKED, e.process(dm("later", t = T0 + 1, key = "k3"), T0 + 1).skipped)
        assertEquals(1, s.all().size)
    }

    // approval gate
    @Test fun nothing_can_leave_the_app_even_after_approval() {
        val (e, s) = engine(on())
        e.process(dm("please pay the invoice"), T0)
        val d = s.all().single()
        assertNull(ApprovalGate.copyableReply(d))
        assertTrue(ApprovalGate.execute(d, ExternalAction.SEND_REPLY) is ActionResult.DeniedNotApproved)
        val a = ApprovalGate.approve(d, T0 + 1)
        assertEquals(d.replyDraft, ApprovalGate.copyableReply(a))
        assertTrue(ApprovalGate.execute(a, ExternalAction.SEND_REPLY) is ActionResult.BlockedInV1)
        assertTrue(ApprovalGate.execute(a, ExternalAction.UPLOAD_CONTEXT) is ActionResult.BlockedInV1)
        assertNull(ApprovalGate.copyableReply(ApprovalGate.reject(a, T0 + 2)))
    }

    // retention
    @Test fun old_entries_are_pruned_by_retention() {
        val store = InMemoryLogStore()
        val eng = Engine(store, { on().copy(retentionDays = 1) })
        eng.process(dm("old message", key = "a"), T0)
        eng.process(dm("see you tomorrow at the shop", who = "Zed", key = "b", t = T0 + 3 * 86_400_000L), T0 + 3 * 86_400_000L)
        assertEquals(listOf("Zed"), store.all().map { it.conversation })
    }

    // agent core mock
    @Test fun agent_core_mock_gets_no_message_text_and_no_network() {
        val (e, s) = engine(on())
        e.process(dm("secret order details 12345"), T0)
        val req = AgentCoreBridge.buildRequest("device-1", s.all().single(), ownerApprovedUpload = false)
        assertFalse(req.toString().contains("secret"))
        val mock = MockAgentCoreAdapter()
        val resp = mock.classify(req)
        assertFalse(mock.usesNetwork)
        assertFalse(resp.networkUsed)
        assertTrue(resp.requiresOwnerApproval)
        assertEquals(1, mock.calls)
    }

    @Test fun classifier_handles_arabic_variants() {
        assertEquals(Category.URGENT, Classifier.classify(listOf("ضروري جدا"), false).first)
        assertEquals(Category.COMPLAINT, Classifier.classify(listOf("عندي شكوى"), false).first)
        assertEquals(Category.APPOINTMENT, Classifier.classify(listOf("ميعاد بكرة"), false).first)
        assertEquals(Category.THANKS, Classifier.classify(listOf("شكراً"), false).first)
        assertEquals(Category.GREETING, Classifier.classify(listOf("hi"), false).first)
    }
}
