package com.zozpro.notifagent.core

import java.io.File

/** Result of one reply attempt. Everything except SENT means nothing left the phone. */
enum class ReplyResult {
    SENT, BLOCKED_REPLY_OFF, BLOCKED_CAPTURE_OFF, BLOCKED_NOT_APPROVED, BLOCKED_NOT_WHITELISTED, BLOCKED_GROUP,
    BLOCKED_EXCLUDED, BLOCKED_TEXT, BLOCKED_ALREADY_SENT, BLOCKED_RATE_MINUTE, BLOCKED_RATE_DAY,
    FAILED_NO_LIVE_ACTION, FAILED_CANCELED, FAILED_ERROR,
    BLOCKED_AUTO_OFF, BLOCKED_SENSITIVE, BLOCKED_RATE_HOUR, BLOCKED_LOOP;

    /** Arabic status for the screens. */
    val ar: String get() = when (this) {
        SENT -> "تم الإرسال"
        BLOCKED_REPLY_OFF -> "الرد متوقف في الإعدادات"
        BLOCKED_CAPTURE_OFF -> "الالتقاط متوقف"
        BLOCKED_NOT_APPROVED -> "المسودة غير معتمدة"
        BLOCKED_NOT_WHITELISTED -> "المحادثة ليست في القائمة المسموحة"
        BLOCKED_GROUP -> "المجموعات ممنوعة"
        BLOCKED_EXCLUDED -> "المحادثة مستثناة"
        BLOCKED_TEXT -> "نص الرد مرفوض (رابط أو رقم أو مال أو طول)"
        BLOCKED_ALREADY_SENT -> "سبق الرد على هذه الرسالة"
        BLOCKED_RATE_MINUTE -> "حد التكرار الزمني للمحادثة"
        BLOCKED_RATE_DAY -> "بلغ الحد اليومي"
        FAILED_NO_LIVE_ACTION -> "إجراء الرد غير متاح أو انتهى الإشعار"
        FAILED_CANCELED -> "ألغى واتساب الإجراء (الإشعار انتهى)"
        FAILED_ERROR -> "فشل غير متوقع"
        BLOCKED_AUTO_OFF -> "الرد التلقائي متوقف"
        BLOCKED_SENSITIVE -> "حالة حساسة أو ملتبسة: تحتاج مراجعة يدوية"
        BLOCKED_RATE_HOUR -> "بلغ الحد في الساعة"
        BLOCKED_LOOP -> "منع رد على الذات أو حلقة"
    }
}

data class ReplyAttempt(
    val timeMs: Long, val entryId: String, val conversation: String, val result: ReplyResult,
    val auto: Boolean = false, val latencyMs: Long = -1L
)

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
                if (p.size != 4 && p.size != 6) return@mapNotNull null
                val r = ReplyResult.values().firstOrNull { it.name == p[3] } ?: return@mapNotNull null
                ReplyAttempt(p[0].toLongOrNull() ?: return@mapNotNull null, Codec.unesc(p[1]), Codec.unesc(p[2]), r,
                    p.size == 6 && p[4] == "1", if (p.size == 6) p[5].toLongOrNull() ?: -1L else -1L)
            }
        } catch (_: Exception) { emptyList() }
    }
    @Synchronized override fun add(a: ReplyAttempt) {
        file.parentFile?.mkdirs()
        file.appendText(listOf(a.timeMs.toString(), Codec.esc(a.entryId), Codec.esc(a.conversation), a.result.name, if (a.auto) "1" else "0", a.latencyMs.toString()).joinToString("\u001F") + "\n", Charsets.UTF_8)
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

    /**
     * @param auto true only from AutoReplyPipeline (V3). Auto skips the manual approval but adds the safety policy,
     * loop checks and the owner's daily and gap limits. Manual (auto=false) still needs an approved draft.
     */
    fun send(entry: LogEntry, cfg: AgentConfig, nowMs: Long, sender: ReplySender, auto: Boolean = false): ReplyResult {
        val latency = (nowMs - (entry.messages.lastOrNull()?.timeMs ?: nowMs)).coerceAtLeast(0)
        fun done(r: ReplyResult): ReplyResult { attempts.add(ReplyAttempt(nowMs, entry.id, entry.conversation, r, auto, latency)); return r }
        if (auto) { if (!cfg.autoEnabled) return done(ReplyResult.BLOCKED_AUTO_OFF) }
        else if (!cfg.replyEnabled) return done(ReplyResult.BLOCKED_REPLY_OFF)
        if (!cfg.captureEnabled) return done(ReplyResult.BLOCKED_CAPTURE_OFF)
        if (!auto && entry.status != Status.APPROVED) return done(ReplyResult.BLOCKED_NOT_APPROVED)
        if (entry.isGroup) return done(ReplyResult.BLOCKED_GROUP)
        val name = entry.conversation.trim().lowercase()
        if (cfg.excluded.any { it.trim().lowercase() == name }) return done(ReplyResult.BLOCKED_EXCLUDED)
        if (cfg.replyWhitelist.none { it.trim().lowercase() == name }) return done(ReplyResult.BLOCKED_NOT_WHITELISTED)
        if (auto) {
            val last = entry.messages.lastOrNull() ?: return done(ReplyResult.BLOCKED_LOOP)
            if (NotificationParser.isOwnSender(last.sender) || NotificationParser.normalizeName(last.sender) != NotificationParser.normalizeName(entry.conversation) ||
                NotificationParser.normalizeName(last.text) == NotificationParser.normalizeName(entry.replyDraft)) return done(ReplyResult.BLOCKED_LOOP)
            if (SafetyPolicy.review(entry) != null) return done(ReplyResult.BLOCKED_SENSITIVE)
        }
        if (textProblem(entry.replyDraft) != null) return done(ReplyResult.BLOCKED_TEXT)
        val sent = attempts.all().filter { it.result == ReplyResult.SENT }
        if (sent.any { it.entryId == entry.id }) return done(ReplyResult.BLOCKED_ALREADY_SENT)
        val gap = if (auto) cfg.autoGapMinutes * 60_000L else perConversationMs
        if (sent.any { it.conversation.trim().lowercase() == name && nowMs - it.timeMs < gap }) return done(ReplyResult.BLOCKED_RATE_MINUTE)
        if (auto && sent.count { it.auto && nowMs - it.timeMs < 3_600_000L } >= 6) return done(ReplyResult.BLOCKED_RATE_HOUR)
        val dayMax = if (auto) cfg.autoDailyMax else perDayMax
        if (sent.count { nowMs - it.timeMs < 86_400_000L } >= dayMax) return done(ReplyResult.BLOCKED_RATE_DAY)
        val r = try { sender.send(entry.app, entry.conversationKey, entry.replyDraft.trim()) } catch (_: Exception) { ReplyResult.FAILED_ERROR }
        return done(if (r == ReplyResult.SENT || r == ReplyResult.FAILED_NO_LIVE_ACTION || r == ReplyResult.FAILED_CANCELED) r else ReplyResult.FAILED_ERROR)
    }
}

/** Why a message must go to the owner instead of getting an automatic reply. Null means safe for an acknowledgement. */
object SafetyPolicy {
    private val sensitiveWords = listOf("otp", "cvv", "password", "passcode", "pin code", "iban", "card number", "verification code", "bank",
        "كلمه السر", "كلمة السر", "باسورد", "رمز التحقق", "كود التفعيل", "كود التحقق", "رقم البطاقه", "رقم البطاقة", "حساب بنكي", "رقم الحساب", "بطاقه ائتمان")
    private val autoCategories = setOf(Category.GREETING, Category.THANKS, Category.QUESTION, Category.ORDER, Category.APPOINTMENT, Category.PRICE)

    fun review(e: LogEntry): String? {
        val last = e.messages.lastOrNull() ?: return "empty"
        if (last.isMedia) return "media"
        if (e.category !in autoCategories) return "category " + e.category.name
        val recent = e.messages.takeLast(3).joinToString(" ") { it.text }.lowercase()
        if (recent.contains("http") || recent.contains("www.") || recent.contains("wa.me")) return "link"
        if (Regex("\\d[\\d\\s-]{5,}\\d").containsMatchIn(recent.map { if (Character.isDigit(it)) '0' else it }.joinToString(""))) return "long number"
        val norm = Classifier.normalize(recent)
        if (sensitiveWords.any { norm.contains(Classifier.normalize(it)) }) return "sensitive data"
        return null
    }
}

/** Live notification path to the gate: called by the listener after a message was stored. Never called for groups or chats outside the allowlist. */
class AutoReplyPipeline(private val store: LogStore, private val gate: ReplyGate, private val cfg: () -> AgentConfig) {
    /** Null means nothing was attempted (auto off, group, not allowlisted, entry gone): nothing is logged. */
    fun handle(entryId: String, nowMs: Long, sender: ReplySender): ReplyResult? {
        val c = cfg()
        if (!c.autoEnabled || !c.captureEnabled) return null
        val e = store.all().firstOrNull { it.id == entryId } ?: return null
        if (e.isGroup) return null
        val n = e.conversation.trim().lowercase()
        if (c.replyWhitelist.none { it.trim().lowercase() == n }) return null
        val r = gate.send(e, c, nowMs, sender, auto = true)
        if (r == ReplyResult.SENT) store.put(ApprovalGate.approve(e, nowMs))
        return r
    }
}
