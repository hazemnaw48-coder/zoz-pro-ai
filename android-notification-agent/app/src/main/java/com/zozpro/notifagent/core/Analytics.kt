package com.zozpro.notifagent.core

/** Numbers shown on the analytics screen. Every value is computed from the local log and the local attempt log. */
data class Stats(
    val savedItems: Int,
    val messages: Int,
    val conversations: Int,
    val suggestedReplies: Int,
    val autoSent: Int,
    val manualSent: Int,
    val failed: Int,
    val blocked: Int,
    val needsReview: Int,
    val avgResponseMs: Long?,
    val successRatePercent: Int?,
    val messagesLast24h: Int,
    val sentLast24h: Int,
    val byCategory: Map<Category, Int>
)

object Analytics {
    fun compute(entries: List<LogEntry>, attempts: List<ReplyAttempt>, nowMs: Long): Stats {
        val sent = attempts.filter { it.result == ReplyResult.SENT }
        val failed = attempts.count { it.result.name.startsWith("FAILED") }
        val blocked = attempts.count { it.result.name.startsWith("BLOCKED") }
        val latencies = sent.filter { it.auto && it.latencyMs >= 0 }.map { it.latencyMs }
        val sentIds = sent.map { it.entryId }.toSet()
        val reviewIds = attempts.filter { it.result == ReplyResult.BLOCKED_SENSITIVE }.map { it.entryId }.toSet()
        val needsReview = entries.count { it.id in reviewIds && it.id !in sentIds && it.status == Status.DRAFT }
        val attemptsDone = sent.size + failed
        return Stats(
            savedItems = entries.size,
            messages = entries.sumOf { it.messages.size },
            conversations = entries.map { it.app.packageName + "|" + it.conversationKey }.toSet().size,
            suggestedReplies = entries.count { it.replyDraft.isNotBlank() },
            autoSent = sent.count { it.auto },
            manualSent = sent.count { !it.auto },
            failed = failed,
            blocked = blocked,
            needsReview = needsReview,
            avgResponseMs = if (latencies.isEmpty()) null else latencies.sum() / latencies.size,
            successRatePercent = if (attemptsDone == 0) null else sent.size * 100 / attemptsDone,
            messagesLast24h = entries.sumOf { e -> e.messages.count { nowMs - it.timeMs in 0..86_400_000L } },
            sentLast24h = sent.count { nowMs - it.timeMs in 0..86_400_000L },
            byCategory = entries.groupingBy { it.category }.eachCount()
        )
    }

    /** Attempt rows only: time, chat name, mode, result, response time. Never message text. Shared only when the owner taps export. */
    fun csv(attempts: List<ReplyAttempt>): String {
        val sdf = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US)
        val sb = StringBuilder("time,conversation,mode,result,response_ms\n")
        for (a in attempts) {
            val name = "\"" + a.conversation.replace("\"", "\"\"") + "\""
            sb.append(sdf.format(java.util.Date(a.timeMs))).append(',').append(name).append(',')
                .append(if (a.auto) "auto" else "manual").append(',').append(a.result.name).append(',').append(a.latencyMs).append('\n')
        }
        return sb.toString()
    }
}
