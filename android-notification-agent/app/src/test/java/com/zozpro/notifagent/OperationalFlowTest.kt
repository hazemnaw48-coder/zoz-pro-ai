package com.zozpro.notifagent

import com.zozpro.notifagent.core.*
import org.junit.Assert.*
import org.junit.Test

/**
 * The full operational flow, proven end to end on synthetic data (no real messages, no device, no network).
 * Each stage prints one FLOW line so the CI run log is itself the evidence log.
 * Flow: notification -> capture -> grouping -> classification -> Arabic summary -> reply gate (auto OFF,
 * approval required) -> owner approval -> send through the gate only -> attempts -> analytics -> health -> agent contract.
 */
class OperationalFlowTest {
    private val T0 = 1_800_000_000_000L
    private val steps = ArrayList<String>()

    private fun step(name: String, ok: Boolean, detail: String) {
        val line = "FLOW|$name|${if (ok) "PASS" else "FAIL"}|$detail"
        steps += line
        println(line)
        assertTrue("$name failed: $detail", ok)
    }

    private fun dm(text: String, who: String = "Ahmed", t: Long = T0, key: String = "k1") =
        RawNotification(WaApp.WHATSAPP, key, who, text, listOf(RawLine(who, text, t)), postedAtMs = t)

    @Test fun full_operational_flow_end_to_end() {
        val store = InMemoryLogStore()
        val attempts = InMemoryAttemptLog()
        var cfg = AgentConfig(captureEnabled = true, replyEnabled = true, replyWhitelist = setOf("ahmed"))
        val engine = Engine(store, { cfg })
        val gate = ReplyGate(attempts)
        val pipeline = AutoReplyPipeline(store, gate) { cfg }
        val sent = ArrayList<String>()
        val sender = ReplySender { _, _, text -> sent += text; ReplyResult.SENT }

        // 1. Capture: a raw notification becomes a stored entry.
        val r1 = engine.process(dm("كام سعر الباقة؟"), T0)
        step("1_capture", r1.stored.size == 1 && r1.skipped == null, "stored=${r1.stored}")
        val entryId = r1.stored.single()

        // 2. Grouping: a second message in the same chat inside the window merges into the same draft entry.
        engine.process(dm("وسعر التوصيل كام؟", t = T0 + 10_000), T0 + 10_000)
        val merged = store.all().single()
        step("2_grouping", store.all().size == 1 && merged.messages.size == 2, "entries=1 messages=${merged.messages.size}")

        // 3. Classification and Arabic summary from the merged content.
        step("3_classify", merged.category == Category.PRICE && merged.lang == Lang.AR, "cat=${merged.category} lang=${merged.lang}")
        step("3_summary_ar", merged.summary.contains("Ahmed") || merged.summary.contains("رسائل"), merged.summary)

        // 4. Auto path stays OFF: the pipeline attempts nothing and logs nothing.
        val autoResult = pipeline.handle(entryId, T0 + 20_000, sender)
        step("4_auto_off", autoResult == null && attempts.all().isEmpty() && sent.isEmpty(), "pipeline=$autoResult attempts=0 sent=0")

        // 5. Manual reply without owner approval is blocked and the block is logged (without the text).
        val unapproved = gate.send(merged, cfg, T0 + 30_000, sender)
        step("5_manual_needs_approval", unapproved == ReplyResult.BLOCKED_NOT_APPROVED && sent.isEmpty(), "result=$unapproved")

        // 6. Owner approval, then the manual send goes through the gate only, and the attempt is logged without text.
        val approved = ApprovalGate.approve(store.all().single(), T0 + 40_000)
        store.put(approved)
        val manual = gate.send(store.all().single(), cfg, T0 + 50_000, sender)
        val logged = attempts.all()
        step("6_approved_send", manual == ReplyResult.SENT && sent.size == 1, "result=$manual")
        step("6_attempt_logged_no_text", logged.size == 2 && logged.last().result == ReplyResult.SENT &&
            logged.none { it.toString().contains(store.all().single().replyDraft.trim()) }, "attempts=${logged.size}")

        // 7. Groups are stored for review but can never be replied to.
        val g = RawNotification(WaApp.WHATSAPP, "g1", "Sales Team", "Mona: please send the invoice", isGroup = true, postedAtMs = T0 + 60_000)
        engine.process(g, T0 + 60_000)
        val groupEntry = store.all().first { it.isGroup }
        val groupResult = gate.send(ApprovalGate.approve(groupEntry, T0 + 61_000), cfg, T0 + 62_000, sender)
        step("7_group_blocked", groupResult == ReplyResult.BLOCKED_GROUP && sent.size == 1, "result=$groupResult")

        // 8. A sensitive message (OTP) is refused by the safety policy even with auto ON for an allowlisted chat.
        cfg = cfg.copy(autoEnabled = true)
        val otp = dm("رمز التحقق بتاعك 123456", who = "Bank", key = "k-bank", t = T0 + 70_000)
        cfg = cfg.copy(replyWhitelist = setOf("ahmed", "bank"))
        val r8 = engine.process(otp, T0 + 70_000)
        val otpResult = pipeline.handle(r8.stored.single(), T0 + 71_000, sender)
        step("8_sensitive_blocked", otpResult == ReplyResult.BLOCKED_SENSITIVE && sent.size == 1, "result=$otpResult")
        cfg = cfg.copy(autoEnabled = false)

        // 9. STOP NOW (same triple-off as Runtime.setCapture(false)): new capture is skipped and the gate refuses
        // before any send. The gate checks the reply switch first, so the refusal is BLOCKED_REPLY_OFF.
        cfg = cfg.copy(captureEnabled = false, replyEnabled = false, autoEnabled = false)
        val r9 = engine.process(dm("hello again", t = T0 + 80_000), T0 + 80_000)
        val stopResult = gate.send(store.all().first { !it.isGroup }, cfg, T0 + 81_000, sender)
        step("9_stop_now", r9.skipped == SkipReason.CAPTURE_OFF && stopResult == ReplyResult.BLOCKED_REPLY_OFF && sent.size == 1,
            "skip=${r9.skipped} gate=$stopResult")

        // 10. Analytics are computed from the real local data of this run.
        val stats = Analytics.compute(store.all(), attempts.all(), T0 + 90_000)
        step("10_analytics", stats.savedItems == 3 && stats.manualSent == 1 && stats.autoSent == 0 &&
            stats.blocked >= 3 && stats.failed == 0, stats.toString())

        // 11. Health snapshot reflects the stopped state and the clean failure record.
        val health = Health.snapshot(store.all(), attempts.all(), cfg, null, T0 + 90_000)
        step("11_health", !health.ok && health.notes.contains("capture_off") && health.failedLast24h == 0, health.toString())

        // 12. Agent contract: only minimised derived fields leave the entry; the mock adapter never uses the network.
        val req = AgentCoreBridge.buildRequest("device-test", store.all().first { it.id == entryId }, ownerApprovedUpload = false)
        val mock = MockAgentCoreAdapter()
        val resp = mock.classify(req)
        step("12_agent_contract", !req.ownerApprovedUpload && !mock.usesNetwork && !resp.networkUsed &&
            resp.requiresOwnerApproval && req.messageCount == 2, "req=${req.schema} network=false approval=${resp.requiresOwnerApproval} msgs=${req.messageCount}")

        println("FLOW_SUMMARY|stages=${steps.size}|all=PASS")
    }
}
