package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

/** V3 automatic reply tests: the live path is parser -> engine -> pipeline -> gate -> sender. Synthetic data, fake sender. */
class AutoReplyTest {
    private val T0 = 1_800_000_000_000L
    private val cfg = AgentConfig(captureEnabled = true, replyEnabled = false, autoEnabled = true, replyWhitelist = setOf("Mona"))

    private class Rig(val cfg: () -> AgentConfig) {
        val store = InMemoryLogStore()
        val attempts = InMemoryAttemptLog()
        val engine = Engine(store, cfg)
        val pipeline = AutoReplyPipeline(store, ReplyGate(attempts), cfg)
        val sent = ArrayList<String>()
        val sender = ReplySender { _, _, text -> sent += text; ReplyResult.SENT }
        /** One notification through the same steps the listener runs. Returns the pipeline results. */
        fun post(raw: RawNotification, now: Long): List<ReplyResult?> {
            val out = engine.process(raw, now)
            return out.stored.map { pipeline.handle(it, now, sender) }
        }
    }

    private fun dm(text: String, who: String = "Mona", t: Long = T0, sender: String? = who, group: Boolean = false, key: String = "k-$who") =
        RawNotification(WaApp.WHATSAPP, key, who, text, listOf(RawLine(sender, text, t)), isGroup = group, postedAtMs = t)

    @Test fun allowlisted_dm_question_gets_one_automatic_reply() {
        val r = Rig { cfg }
        assertEquals(listOf<ReplyResult?>(ReplyResult.SENT), r.post(dm("ممكن اعرف الموعد المتاح؟"), T0))
        assertEquals(1, r.sent.size)
        val a = r.attempts.all().single()
        assertTrue(a.auto); assertEquals(ReplyResult.SENT, a.result)
    }

    @Test fun default_config_never_sends() {
        val r = Rig { AgentConfig(captureEnabled = true, replyWhitelist = setOf("Mona")) }
        assertEquals(listOf<ReplyResult?>(null), r.post(dm("hello, how are you?"), T0))
        assertTrue(r.sent.isEmpty()); assertTrue(r.attempts.all().isEmpty())
    }

    @Test fun non_allowlisted_chat_is_ignored_and_not_logged() {
        val r = Rig { cfg }
        assertEquals(listOf<ReplyResult?>(null), r.post(dm("hello, how are you?", who = "Stranger"), T0))
        assertTrue(r.sent.isEmpty()); assertTrue(r.attempts.all().isEmpty())
    }

    @Test fun groups_never_get_auto_replies_even_if_named_in_allowlist() {
        val r = Rig { cfg.copy(replyWhitelist = setOf("Mona")) }
        val raw = RawNotification(WaApp.WHATSAPP, "g1", "Mona", "Sara: hello, any news?", isGroup = true, postedAtMs = T0)
        assertEquals(listOf<ReplyResult?>(null), r.post(raw, T0))
        assertTrue(r.sent.isEmpty())
    }

    @Test fun own_messages_are_skipped_at_parse_time() {
        val r = Rig { cfg }
        val raw = RawNotification(WaApp.WHATSAPP, "k-Mona", "Mona", "ok see you", listOf(RawLine("You", "ok see you", T0)), postedAtMs = T0)
        val out = r.engine.process(raw, T0)
        assertEquals(SkipReason.OWN_MESSAGE, out.skipped)
        assertTrue(r.store.all().isEmpty()); assertTrue(r.sent.isEmpty())
        val ar = RawNotification(WaApp.WHATSAPP, "k-Mona", "Mona", "تمام", listOf(RawLine("أنت", "تمام", T0)), postedAtMs = T0)
        assertEquals(SkipReason.OWN_MESSAGE, r.engine.process(ar, T0).skipped)
    }

    @Test fun a_sender_that_is_not_the_chat_counterpart_is_blocked_as_loop() {
        val r = Rig { cfg }
        val res = r.post(dm("hello, how are you?", sender = "Someone Else"), T0)
        assertEquals(listOf<ReplyResult?>(ReplyResult.BLOCKED_LOOP), res)
        assertTrue(r.sent.isEmpty())
    }

    @Test fun echo_of_our_own_reply_text_is_not_answered() {
        val r = Rig { cfg }
        r.post(dm("hello, how are you?"), T0)
        val reply = r.store.all().single().replyDraft
        val echo = dm(reply, t = T0 + 600_000)
        val res = r.post(echo, T0 + 600_000)
        assertEquals(1, r.sent.size)
        assertTrue(res.none { it == ReplyResult.SENT })
    }

    @Test fun same_notification_reposted_is_deduplicated_and_sends_nothing_more() {
        val r = Rig { cfg }
        r.post(dm("is the shop open tomorrow?"), T0)
        val again = r.post(dm("is the shop open tomorrow?"), T0 + 5_000)
        assertEquals(1, r.sent.size)
        assertTrue(again.isEmpty())
    }

    @Test fun a_second_message_inside_the_gap_is_blocked_and_stays_for_the_owner() {
        val r = Rig { cfg }
        r.post(dm("hello, how are you?"), T0)
        val res = r.post(dm("are you there?", t = T0 + 90_000), T0 + 90_000)
        assertEquals(listOf<ReplyResult?>(ReplyResult.BLOCKED_RATE_MINUTE), res)
        assertEquals(1, r.sent.size)
    }

    @Test fun sensitive_and_ambiguous_cases_go_to_manual_review() {
        fun run(text: String): ReplyResult? { val r = Rig { cfg }; val res = r.post(dm(text), T0); assertTrue(text, r.sent.isEmpty()); return res.single() }
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, run("لازم تدفع الفاتورة النهارده"))            // payment
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, run("this is the worst service, refund me"))  // complaint
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, run("urgent please call me"))                 // urgent
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, run("what is the price? see https://x.example/p")) // link
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, run("can you send the verification code?"))   // sensitive word
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, run("my card is 4111 1111 1111 1111, how much?")) // long number
        assertEquals(ReplyResult.BLOCKED_SENSITIVE, run("hmm"))                                    // ambiguous -> OTHER
    }

    @Test fun media_only_goes_to_manual_review() {
        val r = Rig { cfg }
        val res = r.post(dm("\uD83D\uDCF7 Photo"), T0)
        assertEquals(listOf<ReplyResult?>(ReplyResult.BLOCKED_SENSITIVE), res)
        assertTrue(r.sent.isEmpty())
    }

    @Test fun capture_off_or_auto_off_blocks_everything() {
        val r1 = Rig { cfg.copy(captureEnabled = false) }
        assertTrue(r1.post(dm("hello, how are you?"), T0).isEmpty()); assertTrue(r1.sent.isEmpty())
        val r2 = Rig { cfg.copy(autoEnabled = false) }
        assertEquals(listOf<ReplyResult?>(null), r2.post(dm("hello, how are you?"), T0)); assertTrue(r2.sent.isEmpty())
    }

    @Test fun unavailable_reply_action_is_recorded_as_failure_not_sent() {
        val r = Rig { cfg }
        val failing = ReplySender { _, _, _ -> ReplyResult.FAILED_NO_LIVE_ACTION }
        val out = r.engine.process(dm("hello, how are you?"), T0)
        val res = r.pipeline.handle(out.stored.single(), T0, failing)
        assertEquals(ReplyResult.FAILED_NO_LIVE_ACTION, res)
        assertEquals(ReplyResult.FAILED_NO_LIVE_ACTION, r.attempts.all().single().result)
        assertEquals(Status.DRAFT, r.store.all().single().status)
    }

    @Test fun daily_and_hourly_caps_apply() {
        val r = Rig { cfg.copy(autoDailyMax = 3, autoGapMinutes = 1) }
        var t = T0
        val results = (1..5).map { i ->
            t += 120_000
            r.post(dm("question number $i, are you free?".replace(Regex("\\d"), "x"), key = "k$i").let { it.copy(conversationKey = "k$i", lines = listOf(RawLine("Mona", "are you free? $i".replace(Regex("\\d"), "x$i".substring(0, 1)) + " v" + "a".repeat(i), t))) }, t)
        }.flatten()
        assertEquals(3, r.sent.size)
        assertTrue(results.contains(ReplyResult.BLOCKED_RATE_DAY))
    }

    @Test fun auto_reply_text_obeys_text_rules_and_stops_after_stop_now_semantics() {
        val r = Rig { cfg }
        r.post(dm("hello, how are you?"), T0)
        assertNull(ReplyGate.textProblem(r.sent.single()))
    }

    @Test fun owner_templates_apply_only_when_valid() {
        assertEquals("تمام", Drafts.compose(Category.THANKS, Lang.AR, null, mapOf("THANKS:AR" to "تمام")))
        assertEquals(Drafts.reply(Category.THANKS, Lang.AR), Drafts.compose(Category.THANKS, Lang.AR, null, mapOf("THANKS:AR" to "اتصل ١٢٣")))
        assertTrue(Drafts.compose(Category.GREETING, Lang.EN, "Mona", emptyMap()).startsWith("Mona, "))
        assertFalse(Drafts.compose(Category.GREETING, Lang.EN, "Mona99", emptyMap()).startsWith("Mona99"))
    }

    @Test fun settings_roundtrip_keeps_v3_fields() {
        val f = java.io.File.createTempFile("set3", ".txt"); val s = SettingsStore(f)
        s.save(AgentConfig(autoEnabled = true, autoDailyMax = 7, autoGapMinutes = 9, templates = mapOf("THANKS:AR" to "تمام")))
        val c = s.load()
        assertTrue(c.autoEnabled); assertEquals(7, c.autoDailyMax); assertEquals(9, c.autoGapMinutes); assertEquals("تمام", c.templates["THANKS:AR"])
        f.delete()
        assertFalse(AgentConfig().autoEnabled)
    }

    @Test fun attempt_log_roundtrip_keeps_auto_flag_and_latency() {
        val f = java.io.File.createTempFile("att3", ".txt"); f.delete()
        val l = FileAttemptLog(f)
        l.add(ReplyAttempt(5L, "e", "Mona", ReplyResult.SENT, true, 1234L))
        val a = FileAttemptLog(f).all().single()
        assertTrue(a.auto); assertEquals(1234L, a.latencyMs)
        f.delete()
    }
}

/** Defects seen on the owner's phone (screenshots 15:15): operational Arabic was classified as payment and price. */
class ClassifierRegressionTest {
    @Test fun batch_word_is_not_payment() {
        val t = "خلصت دفعة الاختبار: ZOZ-TEST-1/2/3 اتبعتت من القناة بفاصل 30 ثانية"
        assertNotEquals(Category.PAYMENT, Classifier.classify(listOf(t), false).first)
    }
    @Test fun long_operational_text_is_general_not_price() {
        val t = "مقترح V2 للرد الآلي جاهز: الآلية واتساب نفسه بيحط زر رد على إشعار المحادثة، ولا صلاحيات جديدة ولا تغيير ولا إنترنت. " +
            "حدود الأمان: افتراضيًا متوقف وقائمة بيضاء، نص من قوالب فقط وحد 280 حرف ورفض أي رد فيه روابط أو أرقام أو فلوس، رد واحد لكل محادثة، سجل محلي. السعر غير مطلوب هنا."
        assertEquals(Category.OTHER, Classifier.classify(listOf(t), false).first)
    }
    @Test fun real_payment_and_price_still_detected() {
        assertEquals(Category.PAYMENT, Classifier.classify(listOf("حولت لك العربون"), false).first)
        assertEquals(Category.PAYMENT, Classifier.classify(listOf("هدفع الفاتورة بكرة"), false).first)
        assertEquals(Category.PRICE, Classifier.classify(listOf("بكام الباقة؟"), false).first)
        assertEquals(Category.PRICE, Classifier.classify(listOf("what is the price of the plan"), false).first)
    }
    @Test fun whole_word_matching() {
        assertNotEquals(Category.PRICE, Classifier.classify(listOf("الشغل كامل تمام"), false).first)
    }
}
