package com.zozpro.flowbridge.companion

import java.security.MessageDigest

/**
 * Pure Kotlin core of the WhatsApp Companion (no Android imports, fully unit-testable).
 * Phase 1: suggestion only. Nothing here sends, replies, logs message text or calls the network.
 */

enum class WaApp(val packageName: String, val label: String) {
    WHATSAPP("com.whatsapp", "WhatsApp"),
    BUSINESS("com.whatsapp.w4b", "WhatsApp Business");

    companion object {
        fun fromPackage(pkg: String?): WaApp? = values().firstOrNull { it.packageName == pkg }
    }
}

enum class CaptureMode { BOTH, WHATSAPP_ONLY, BUSINESS_ONLY }

data class CompanionConfig(
    val captureEnabled: Boolean = false,
    val mode: CaptureMode = CaptureMode.BOTH,
    val excluded: Set<String> = emptySet()
)

data class RawNotification(
    val app: WaApp,
    val conversationKey: String,
    val title: String?,
    val text: String?,
    val lines: List<RawLine> = emptyList(),
    val isGroup: Boolean = false,
    val isGroupSummary: Boolean = false,
    val isOngoing: Boolean = false,
    val isCall: Boolean = false,
    val postedAtMs: Long
)

data class RawLine(val sender: String?, val text: String, val timeMs: Long)

data class IncomingMessage(
    val app: WaApp,
    val conversationKey: String,
    val sender: String,
    val conversation: String,
    val text: String,
    val isMedia: Boolean,
    val timeMs: Long
)

sealed class ParseResult {
    data class Messages(val items: List<IncomingMessage>) : ParseResult()
    data class Skipped(val reason: SkipReason) : ParseResult()
}

enum class SkipReason {
    CAPTURE_OFF, APP_NOT_SELECTED, GROUP_SUMMARY, ONGOING, CALL, SYSTEM_TEXT, HIDDEN_CONTENT, EXCLUDED, EMPTY
}

object NotificationParser {
    private val hiddenOrCounter = listOf(
        Regex("^\\d+\\s+(new\\s+)?messages?(\\s+from\\s+\\d+\\s+chats?)?$", RegexOption.IGNORE_CASE),
        Regex("^\\d+\\s+رسال[ةه]?(\\s+جديدة)?(\\s+من\\s+\\d+\\s+محادثات?)?$"),
        Regex("^\\d+\\s+رسائل(\\s+جديدة)?(\\s+من\\s+\\d+\\s+محادثات?)?$"),
        Regex("^new messages?$", RegexOption.IGNORE_CASE)
    )
    private val systemTexts = listOf(
        "checking for new messages", "جارٍ التحقق من الرسائل", "جاري التحقق من الرسائل",
        "whatsapp web is currently active", "backup in progress", "جارٍ النسخ الاحتياطي",
        "wa web", "ongoing voice call", "ongoing video call"
    )
    private val mediaMarkers = listOf(
        "photo", "image", "video", "voice message", "audio", "sticker", "gif", "document", "contact", "location",
        "صورة", "فيديو", "رسالة صوتية", "صوتية", "ملصق", "مستند", "جهة اتصال", "موقع", "\uD83D\uDCF7", "\uD83C\uDFA4", "\uD83C\uDFA5"
    )

    fun isHidden(text: String): Boolean {
        val t = text.trim()
        return hiddenOrCounter.any { it.matches(t) }
    }

    fun isSystem(text: String): Boolean {
        val t = text.trim().lowercase()
        return systemTexts.any { t.startsWith(it) }
    }

    fun isMedia(text: String): Boolean {
        val t = text.trim().lowercase()
        if (t.isEmpty()) return false
        // Short placeholders only: a long sentence that mentions "photo" is still a text message.
        return t.length <= 40 && mediaMarkers.any { t.contains(it) }
    }

    fun parse(raw: RawNotification, config: CompanionConfig): ParseResult {
        if (!config.captureEnabled) return ParseResult.Skipped(SkipReason.CAPTURE_OFF)
        if (!appAllowed(raw.app, config.mode)) return ParseResult.Skipped(SkipReason.APP_NOT_SELECTED)
        if (raw.isGroupSummary) return ParseResult.Skipped(SkipReason.GROUP_SUMMARY)
        if (raw.isOngoing) return ParseResult.Skipped(SkipReason.ONGOING)
        if (raw.isCall) return ParseResult.Skipped(SkipReason.CALL)

        val conversation = raw.title?.trim().orEmpty()
        val candidates: List<RawLine> =
            if (raw.lines.isNotEmpty()) raw.lines
            else listOfNotNull(raw.text?.takeIf { it.isNotBlank() }?.let { RawLine(null, it, raw.postedAtMs) })
        if (candidates.isEmpty()) return ParseResult.Skipped(SkipReason.EMPTY)

        val out = ArrayList<IncomingMessage>()
        var sawHidden = false
        var sawSystem = false
        for (line in candidates) {
            val text = line.text.trim()
            if (text.isEmpty()) continue
            if (isSystem(text)) { sawSystem = true; continue }
            if (isHidden(text)) { sawHidden = true; continue }
            // In a one-to-one chat the title is the sender. In a group the title is the group and the
            // line carries the person; a plain text notification may be "Person: message".
            var sender = line.sender?.trim().orEmpty()
            var body = text
            if (sender.isEmpty() && raw.isGroup) {
                val idx = text.indexOf(": ")
                if (idx in 1..40) { sender = text.substring(0, idx); body = text.substring(idx + 2).trim() }
            }
            if (sender.isEmpty()) sender = conversation
            if (sender.isEmpty() || body.isEmpty()) continue
            out += IncomingMessage(raw.app, raw.conversationKey, sender, conversation.ifEmpty { sender }, body, isMedia(body), line.timeMs)
        }
        if (out.isEmpty()) {
            return ParseResult.Skipped(if (sawHidden) SkipReason.HIDDEN_CONTENT else if (sawSystem) SkipReason.SYSTEM_TEXT else SkipReason.EMPTY)
        }
        val kept = out.filter { !isExcluded(it, config.excluded) }
        if (kept.isEmpty()) return ParseResult.Skipped(SkipReason.EXCLUDED)
        return ParseResult.Messages(kept)
    }

    fun appAllowed(app: WaApp, mode: CaptureMode): Boolean = when (mode) {
        CaptureMode.BOTH -> true
        CaptureMode.WHATSAPP_ONLY -> app == WaApp.WHATSAPP
        CaptureMode.BUSINESS_ONLY -> app == WaApp.BUSINESS
    }

    fun normalizeName(s: String): String = s.trim().lowercase().replace(Regex("\\s+"), " ")

    fun isExcluded(m: IncomingMessage, excluded: Set<String>): Boolean {
        if (excluded.isEmpty()) return false
        val names = setOf(normalizeName(m.sender), normalizeName(m.conversation))
        return excluded.any { normalizeName(it) in names }
    }
}

/** Drops repeats: WhatsApp re-posts the same notification (and its message history) on every update. */
class Deduper(private val ttlMs: Long = 10 * 60_000L, private val maxEntries: Int = 512) {
    private val seen = LinkedHashMap<String, Long>()

    private fun key(m: IncomingMessage): String {
        val md = MessageDigest.getInstance("SHA-256")
        md.update("${m.app.packageName}|${m.conversationKey}|${m.sender}|${m.timeMs}|${m.text}".toByteArray(Charsets.UTF_8))
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    /** True when the message is new (and is remembered); false when it was already seen. */
    @Synchronized
    fun isNew(m: IncomingMessage, nowMs: Long): Boolean {
        val it = seen.entries.iterator()
        while (it.hasNext()) { if (nowMs - it.next().value > ttlMs) it.remove() else break }
        val k = key(m)
        if (seen.containsKey(k)) return false
        seen[k] = nowMs
        while (seen.size > maxEntries) { val first = seen.entries.iterator(); first.next(); first.remove() }
        return true
    }

    @Synchronized fun clear() = seen.clear()
}

data class Batch(
    val app: WaApp,
    val conversationKey: String,
    val sender: String,
    val conversation: String,
    val messages: List<IncomingMessage>,
    val firstMs: Long,
    val lastMs: Long
)

/** Merges consecutive messages of one conversation that arrive within [windowMs] of each other. */
class MessageBatcher(val windowMs: Long = 8_000L, private val maxPerBatch: Int = 12) {
    private val open = LinkedHashMap<String, MutableList<IncomingMessage>>()
    private val lastAt = HashMap<String, Long>()

    @Synchronized
    fun add(m: IncomingMessage, nowMs: Long): List<Batch> {
        val closed = ArrayList<Batch>()
        val k = m.app.packageName + "|" + m.conversationKey
        val list = open.getOrPut(k) { ArrayList() }
        list += m
        lastAt[k] = nowMs
        if (list.size >= maxPerBatch) { closed += build(list); open.remove(k); lastAt.remove(k) }
        return closed
    }

    /** Returns batches whose conversation has been quiet for at least [windowMs]. */
    @Synchronized
    fun flushDue(nowMs: Long): List<Batch> {
        val out = ArrayList<Batch>()
        val it = open.entries.iterator()
        while (it.hasNext()) {
            val e = it.next()
            val last = lastAt[e.key] ?: 0L
            if (nowMs - last >= windowMs) { out += build(e.value); lastAt.remove(e.key); it.remove() }
        }
        return out
    }

    @Synchronized
    fun flushAll(): List<Batch> {
        val out = open.values.map { build(it) }
        open.clear(); lastAt.clear()
        return out
    }

    private fun build(list: List<IncomingMessage>): Batch {
        val sorted = list.sortedBy { it.timeMs }
        val f = sorted.first()
        return Batch(f.app, f.conversationKey, f.sender, f.conversation, sorted, sorted.first().timeMs, sorted.last().timeMs)
    }
}

data class Suggestion(val summary: String, val reply: String?, val kind: String)

/** Interface kept so a ZOZ-engine implementation can be added later. Phase 1 uses [LocalRuleEngine] only. */
interface SuggestionEngine {
    fun suggest(batch: Batch): Suggestion
}

/** On-device rules and templates. No model, no network, no stored content. */
class LocalRuleEngine : SuggestionEngine {
    private fun isArabic(s: String): Boolean {
        val letters = s.count { it.isLetter() }
        if (letters == 0) return true
        val ar = s.count { it in '\u0600'..'\u06FF' }
        return ar * 2 >= letters
    }

    private fun clip(s: String, n: Int): String = if (s.length <= n) s else s.take(n - 1).trimEnd() + "\u2026"

    override fun suggest(batch: Batch): Suggestion {
        val texts = batch.messages.map { it.text }
        val joined = texts.joinToString(" ")
        val ar = isArabic(joined)
        val n = batch.messages.size
        val who = batch.sender
        val allMedia = batch.messages.all { it.isMedia }
        val last = texts.last()

        val summary = when {
            allMedia -> if (ar) "$who أرسل ${if (n == 1) "مرفقًا" else "$n مرفقات"} (وسائط، لا يظهر المحتوى)" else "$who sent ${if (n == 1) "an attachment" else "$n attachments"} (media, content not shown)"
            n == 1 -> "$who: ${clip(last, 110)}"
            else -> if (ar) "$n رسائل من $who. آخرها: ${clip(last, 90)}" else "$n messages from $who. Latest: ${clip(last, 90)}"
        }

        val l = joined.lowercase()
        val isQuestion = joined.contains('?') || joined.contains('\u061F')
        val greeting = listOf("السلام عليكم", "صباح الخير", "مساء الخير", "اهلا", "أهلا", "مرحبا", "good morning", "good evening")
            .any { l.contains(it) } || Regex("(^|\\W)(hi|hello|hey)(\\W|$)").containsMatchIn(l)
        val thanks = listOf("شكرا", "شكراً", "تسلم", "thanks", "thank you").any { l.contains(it) }

        val (kind, reply) = when {
            allMedia -> "media" to (if (ar) "وصلني، هشوفه وأرد عليك." else "Got it, I will take a look and get back to you.")
            thanks -> "thanks" to (if (ar) "العفو، في أي وقت." else "You are welcome, anytime.")
            isQuestion -> "question" to (if (ar) "وصلتني رسالتك، هراجع وأرد عليك في أقرب وقت." else "Got your message, I will check and reply as soon as I can.")
            greeting -> "greeting" to (if (ar) "أهلاً بيك، أؤمرني." else "Hi, how can I help?")
            else -> "general" to (if (ar) "تمام، وصلتني. هرد عليك قريبًا." else "Noted, thanks. I will reply soon.")
        }
        return Suggestion(summary, reply, kind)
    }
}
