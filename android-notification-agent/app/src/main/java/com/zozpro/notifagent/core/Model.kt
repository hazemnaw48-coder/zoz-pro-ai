package com.zozpro.notifagent.core

/** Pure Kotlin core: no Android imports, no network, runs in plain JVM unit tests. */

enum class WaApp(val packageName: String, val label: String) {
    WHATSAPP("com.whatsapp", "WhatsApp"),
    BUSINESS("com.whatsapp.w4b", "WhatsApp Business");

    companion object {
        fun fromPackage(pkg: String?): WaApp? = values().firstOrNull { it.packageName == pkg }
    }
}

enum class CaptureMode { BOTH, WHATSAPP_ONLY, BUSINESS_ONLY }

data class AgentConfig(
    val captureEnabled: Boolean = false,
    val mode: CaptureMode = CaptureMode.BOTH,
    val excluded: Set<String> = emptySet(),
    val retentionDays: Int = 7,
    /** V2 reply by hand: OFF by default. Even when ON, only whitelisted one-to-one chats and only on an owner tap per message. */
    val replyEnabled: Boolean = false,
    val replyWhitelist: Set<String> = emptySet(),
    /** Owner-edited reply templates, key = "CATEGORY:AR" or "CATEGORY:EN". Validated by ReplyGate.textProblem. */
    val templates: Map<String, String> = emptyMap(),
    /** Business-only auto reply (owner directive 2026-12-03 03:51): OFF by default, its own scope and allowlist.
     *  Ordinary WhatsApp has no auto path at all; these fields can never enable it. */
    val businessAutoEnabled: Boolean = false,
    val businessAutoAllowlist: Set<String> = emptySet(),
    /** Phase A1: metadata upload is OFF until the owner acknowledges. While OFF no payload is built at all. */
    val uploadScope: UploadScope = UploadScope.OFF,
    val uploadAckMs: Long = 0L
)

data class RawLine(val sender: String?, val text: String, val timeMs: Long)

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

data class IncomingMessage(
    val app: WaApp,
    val conversationKey: String,
    val sender: String,
    val conversation: String,
    val isGroup: Boolean,
    val text: String,
    val isMedia: Boolean,
    val timeMs: Long
)

enum class SkipReason {
    CAPTURE_OFF, ACCESS_REVOKED, APP_NOT_SELECTED, GROUP_SUMMARY, ONGOING, CALL, SYSTEM_TEXT,
    HIDDEN_CONTENT, EXCLUDED, EMPTY, DUPLICATE, OWN_MESSAGE
}

sealed class ParseResult {
    data class Messages(val items: List<IncomingMessage>) : ParseResult()
    data class Skipped(val reason: SkipReason) : ParseResult()
}

enum class Category(val ar: String, val en: String) {
    URGENT("عاجل", "Urgent"),
    COMPLAINT("شكوى", "Complaint"),
    PAYMENT("دفع", "Payment"),
    ORDER("طلب", "Order"),
    APPOINTMENT("موعد", "Appointment"),
    PRICE("استفسار سعر", "Price inquiry"),
    QUESTION("سؤال", "Question"),
    GREETING("تحية", "Greeting"),
    THANKS("شكر", "Thanks"),
    MEDIA("وسائط", "Media"),
    OTHER("عام", "General")
}

enum class Priority { HIGH, NORMAL, LOW }

enum class Lang { AR, EN }

/** DRAFT: nothing decided. APPROVED / REJECTED: the owner's local decision. V1 never sends anything. */
enum class Status { DRAFT, APPROVED, REJECTED }

data class LogMessage(val sender: String, val text: String, val timeMs: Long, val isMedia: Boolean)

data class LogEntry(
    val id: String,
    val app: WaApp,
    val conversationKey: String,
    val conversation: String,
    val isGroup: Boolean,
    val messages: List<LogMessage>,
    val category: Category,
    val priority: Priority,
    val lang: Lang,
    val summary: String,
    val replyDraft: String,
    val taskDraft: String?,
    val status: Status,
    val createdMs: Long,
    val updatedMs: Long
)
