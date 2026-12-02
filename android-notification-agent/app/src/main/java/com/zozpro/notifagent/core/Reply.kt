package com.zozpro.notifagent.core

import java.io.File

/** Result of one reply attempt. Everything except SENT means nothing left the phone. */
enum class ReplyResult {
    SENT, BLOCKED_REPLY_OFF, BLOCKED_CAPTURE_OFF, BLOCKED_NOT_APPROVED, BLOCKED_NOT_WHITELISTED, BLOCKED_GROUP,
    BLOCKED_EXCLUDED, BLOCKED_TEXT, BLOCKED_ALREADY_SENT, BLOCKED_RATE_MINUTE, BLOCKED_RATE_DAY,
    FAILED_NO_LIVE_ACTION, FAILED_CANCELED, FAILED_ERROR
}

data class ReplyAttempt(val timeMs: Long, val entryId: String, val conversation: String, val result: ReplyResult)

/** Local attempt log. Never stores the reply text, only who, when and the outcome. */
interface AttemptLog {
    fun all(): List<ReplyAttempt>
    fun add(a: ReplyAttempt)
    fun clear()
}

class InMemoryAttemptLog : AttemptLog {
    private val l = ArrayList<ReplyAttempt>()
    @Synchronized override fun all() = l.toList()
    @Synchronized override fun add(a: ReplyAttempt) { l += a }
    @Synchronized override fun clear() = l.clear()
}

class FileAttemptLog(private val file: File) : AttemptLog {
    @Synchronized override fun all(): List<ReplyAttempt> {
        if (!file.exists()) return emptyList()
        return try {
            file.readLines(Charsets.UTF_8).mapNotNull { line ->
                val p = line.split('\u001F')
                if (p.size != 4) return@mapNotNull null
                val r = ReplyResult.values().firstOrNull { it.name == p[3] } ?: return@mapNotNull null
                ReplyAttempt(p[0].toLongOrNull() ?: return@mapNotNull null, Codec.unesc(p[1]), Codec.unesc(p[2]), r)
            }
        } catch (_: Exception) { emptyList() }
    }
    @Synchronized override fun add(a: ReplyAttempt) {
        file.parentFile?.mkdirs()
        file.appendText(listOf(a.timeMs.toString(), Codec.esc(a.entryId), Codec.esc(a.conversation), a.result.name).joinToString("\u001F") + "\n", Charsets.UTF_8)
    }
    @Synchronized override fun clear() { file.delete() }
}

/** The sending path is a function the Android layer supplies. Core never touches Android. */
fun interface ReplySender { fun send(app: WaApp, conversationKey: String, text: String): ReplyResult }

/**
 * V2 reply gate. Sends only when the owner taps send for one approved draft. There is no auto-send: nothing in the
 * listener calls this. Every refusal is recorded; the reply text is never recorded.
 */
class ReplyGate(
    private val attempts: AttemptLog,
    private val perConversationMs: Long = 60_000L,
    private val perDayMax: Int = 20
) {
    companion object {
        const val MAX_CHARS = 280
        private val MONEY_WORDS = listOf("$", "€", "£", "﷼", "usd", "egp", "eur", "sar", "dollar", "euro", "pound", "riyal",
            "جنيه", "دولار", "ريال", "يورو", "درهم", "دينار")

        /** Local template text only: short, no links, no digits, no money. Returns null when fine, else a reason. */
        fun textProblem(text: String): String? {
            val t = text.trim()
            if (t.isEmpty()) return "empty"
            if (t.length > MAX_CHARS) return "longer than $MAX_CHARS characters"
            val low = t.lowercase()
            if (low.contains("http") || low.contains("www.") || low.contains("://") || Regex("\\b[a-z0-9-]+\\.(com|net|org|io|me|app|co|eg)\\b").containsMatchIn(low) ||
                low.contains("@") || low.contains("wa.me")) return "contains a link or address"
            if (t.any { Character.isDigit(it) }) return "contains digits"
            if (MONEY_WORDS.any { low.contains(it) }) return "mentions money"
            return null
        }
    }

    fun send(entry: LogEntry, cfg: AgentConfig, nowMs: Long, sender: ReplySender): ReplyResult {
        fun done(r: ReplyResult): ReplyResult { attempts.add(ReplyAttempt(nowMs, entry.id, entry.conversation, r)); return r }
        if (!cfg.replyEnabled) return done(ReplyResult.BLOCKED_REPLY_OFF)
        if (!cfg.captureEnabled) return done(ReplyResult.BLOCKED_CAPTURE_OFF)
        if (entry.status != Status.APPROVED) return done(ReplyResult.BLOCKED_NOT_APPROVED)
        if (entry.isGroup) return done(ReplyResult.BLOCKED_GROUP)
        val name = entry.conversation.trim().lowercase()
        if (cfg.excluded.any { it.trim().lowercase() == name }) return done(ReplyResult.BLOCKED_EXCLUDED)
        if (cfg.replyWhitelist.none { it.trim().lowercase() == name }) return done(ReplyResult.BLOCKED_NOT_WHITELISTED)
        if (textProblem(entry.replyDraft) != null) return done(ReplyResult.BLOCKED_TEXT)
        val sent = attempts.all().filter { it.result == ReplyResult.SENT }
        if (sent.any { it.entryId == entry.id }) return done(ReplyResult.BLOCKED_ALREADY_SENT)
        if (sent.any { it.conversation.trim().lowercase() == name && nowMs - it.timeMs < perConversationMs }) return done(ReplyResult.BLOCKED_RATE_MINUTE)
        if (sent.count { nowMs - it.timeMs < 86_400_000L } >= perDayMax) return done(ReplyResult.BLOCKED_RATE_DAY)
        val r = try { sender.send(entry.app, entry.conversationKey, entry.replyDraft.trim()) } catch (_: Exception) { ReplyResult.FAILED_ERROR }
        return done(if (r == ReplyResult.SENT || r == ReplyResult.FAILED_NO_LIVE_ACTION || r == ReplyResult.FAILED_CANCELED) r else ReplyResult.FAILED_ERROR)
    }
}
