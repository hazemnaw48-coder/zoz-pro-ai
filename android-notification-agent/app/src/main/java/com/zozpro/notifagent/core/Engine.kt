package com.zozpro.notifagent.core

import java.security.MessageDigest

/** Processes one raw notification end to end: parse, filter, dedup, merge, classify, draft, store. */
class Engine(
    private val store: LogStore,
    private val settings: () -> AgentConfig,
    private val accessGranted: () -> Boolean = { true },
    private val mergeWindowMs: Long = 60_000L,
    private val dupWindowMs: Long = 120_000L
) {
    data class Outcome(val stored: List<String>, val skipped: SkipReason?)

    fun process(raw: RawNotification, nowMs: Long): Outcome {
        val cfg = settings()
        if (!accessGranted()) return Outcome(emptyList(), SkipReason.ACCESS_REVOKED)
        val parsed = NotificationParser.parse(raw, cfg)
        if (parsed is ParseResult.Skipped) return Outcome(emptyList(), parsed.reason)
        // Mask credential-like strings at the capture boundary so raw secrets never reach the
        // store, a summary, a draft, or the dedup comparison (masked text dedups deterministically).
        val msgs = (parsed as ParseResult.Messages).items.map { it.copy(text = Redact.mask(it.text)) }

        val existing = store.all()
        val fresh = ArrayList<IncomingMessage>()
        for (m in msgs) {
            if (!isDuplicate(m, existing) && fresh.none { sameMsg(it, m) }) fresh += m
        }
        if (fresh.isEmpty()) return Outcome(emptyList(), SkipReason.DUPLICATE)

        val first = fresh.first()
        val convKey = first.app.packageName + "|" + first.conversationKey
        val target = existing.firstOrNull {
            it.app.packageName + "|" + it.conversationKey == convKey && it.status == Status.DRAFT &&
                nowMs - it.updatedMs <= mergeWindowMs
        }
        val newMsgs = fresh.map { LogMessage(Redact.mask(it.sender), it.text, it.timeMs, it.isMedia) }
        val all = ((target?.messages ?: emptyList()) + newMsgs).takeLast(40)
        val lang = Classifier.detectLang(all.joinToString(" ") { it.text })
        val (cat, prio) = Classifier.classify(all.map { it.text }, all.all { it.isMedia })
        val who = first.sender
        val id = target?.id ?: idFor(convKey, first.timeMs, nowMs)
        val entry = LogEntry(
            id = id, app = first.app, conversationKey = first.conversationKey, conversation = first.conversation,
            isGroup = first.isGroup, messages = all, category = cat, priority = prio, lang = lang,
            summary = Drafts.summary(who, all, lang), replyDraft = Drafts.compose(cat, lang, if (first.isGroup) null else who, cfg.templates),
            taskDraft = Drafts.task(cat, who, lang), status = Status.DRAFT,
            createdMs = target?.createdMs ?: nowMs, updatedMs = nowMs
        )
        store.put(entry)
        store.pruneOlderThan(nowMs - cfg.retentionDays * 86_400_000L)
        return Outcome(listOf(id), null)
    }

    private fun sameMsg(a: IncomingMessage, b: IncomingMessage) =
        a.conversationKey == b.conversationKey && a.sender == b.sender && a.text == b.text && a.timeMs == b.timeMs

    /** WhatsApp re-posts the same message (and its history) on every notification update. */
    private fun isDuplicate(m: IncomingMessage, entries: List<LogEntry>): Boolean =
        entries.any { e ->
            e.app == m.app && e.conversationKey == m.conversationKey &&
                e.messages.any { x -> x.sender == m.sender && x.text == m.text && (x.timeMs == m.timeMs || Math.abs(x.timeMs - m.timeMs) <= dupWindowMs) }
        }

    private fun idFor(key: String, t: Long, now: Long): String {
        val md = MessageDigest.getInstance("SHA-256").digest("$key|$t|$now".toByteArray(Charsets.UTF_8))
        return md.take(8).joinToString("") { "%02x".format(it) }
    }
}
