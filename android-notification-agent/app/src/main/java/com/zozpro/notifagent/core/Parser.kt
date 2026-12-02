package com.zozpro.notifagent.core

object NotificationParser {
    private val hiddenOrCounter = listOf(
        Regex("^\\d+\\s+(new\\s+)?messages?(\\s+from\\s+\\d+\\s+chats?)?$", RegexOption.IGNORE_CASE),
        Regex("^\\d+\\s+رسال[ةه]?(\\s+جديدة)?(\\s+من\\s+\\d+\\s+محادثات?)?$"),
        Regex("^\\d+\\s+رسائل(\\s+جديدة)?(\\s+من\\s+\\d+\\s+محادثات?)?$"),
        Regex("^new messages?$", RegexOption.IGNORE_CASE),
        Regex("^(رسالة|رسائل) جديدة$")
    )
    private val systemTexts = listOf(
        "checking for new messages", "جارٍ التحقق من الرسائل", "جاري التحقق من الرسائل",
        "whatsapp web is currently active", "backup in progress", "جارٍ النسخ الاحتياطي",
        "wa web", "ongoing voice call", "ongoing video call"
    )
    private val mediaMarkers = listOf(
        "photo", "image", "video", "voice message", "audio", "sticker", "gif", "document", "contact", "location",
        "صورة", "فيديو", "رسالة صوتية", "صوتية", "ملصق", "مستند", "جهة اتصال", "موقع",
        "\uD83D\uDCF7", "\uD83C\uDFA4", "\uD83C\uDFA5"
    )

    fun isHidden(text: String): Boolean = hiddenOrCounter.any { it.matches(text.trim()) }

    fun isSystem(text: String): Boolean {
        val t = text.trim().lowercase()
        return systemTexts.any { t.startsWith(it) }
    }

    /** Short placeholders only: a long sentence that mentions "photo" is still a text message. */
    fun isMedia(text: String): Boolean {
        val t = text.trim().lowercase()
        return t.isNotEmpty() && t.length <= 40 && mediaMarkers.any { t.contains(it) }
    }

    fun appAllowed(app: WaApp, mode: CaptureMode): Boolean = when (mode) {
        CaptureMode.BOTH -> true
        CaptureMode.WHATSAPP_ONLY -> app == WaApp.WHATSAPP
        CaptureMode.BUSINESS_ONLY -> app == WaApp.BUSINESS
    }

    private val ownSenders = setOf("you", "me", "أنت", "انت", "أنا", "انا")
    fun isOwnSender(s: String?): Boolean = s != null && s.trim().lowercase().trimEnd(':') in ownSenders

    fun normalizeName(s: String): String = s.trim().lowercase().replace(Regex("\\s+"), " ")

    fun isExcluded(m: IncomingMessage, excluded: Set<String>): Boolean {
        if (excluded.isEmpty()) return false
        val names = setOf(normalizeName(m.sender), normalizeName(m.conversation))
        return excluded.any { normalizeName(it) in names }
    }

    fun parse(raw: RawNotification, config: AgentConfig): ParseResult {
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
        var sawOwn = false
        for (line in candidates) {
            val text = line.text.trim()
            if (text.isEmpty()) continue
            if (isSystem(text)) { sawSystem = true; continue }
            if (isHidden(text)) { sawHidden = true; continue }
            if (isOwnSender(line.sender)) { sawOwn = true; continue }
            var sender = line.sender?.trim().orEmpty()
            var body = text
            if (sender.isEmpty() && raw.isGroup) {
                val idx = text.indexOf(": ")
                if (idx in 1..40) { sender = text.substring(0, idx); body = text.substring(idx + 2).trim() }
            }
            if (sender.isEmpty()) sender = conversation
            if (sender.isEmpty() || body.isEmpty()) continue
            out += IncomingMessage(
                raw.app, raw.conversationKey, sender, conversation.ifEmpty { sender },
                raw.isGroup, body, isMedia(body), line.timeMs
            )
        }
        if (out.isEmpty()) {
            return ParseResult.Skipped(
                if (sawOwn) SkipReason.OWN_MESSAGE else if (sawHidden) SkipReason.HIDDEN_CONTENT else if (sawSystem) SkipReason.SYSTEM_TEXT else SkipReason.EMPTY
            )
        }
        val kept = out.filter { !isExcluded(it, config.excluded) }
        if (kept.isEmpty()) return ParseResult.Skipped(SkipReason.EXCLUDED)
        return ParseResult.Messages(kept)
    }
}
