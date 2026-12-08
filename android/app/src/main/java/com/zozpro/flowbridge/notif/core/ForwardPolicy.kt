package com.zozpro.flowbridge.notif.core

/**
 * The only place that decides whether one captured notification may be turned into a payload for the
 * isolated test receiver. Pure Kotlin: no network, no storage, no clock, no Android.
 *
 * Rules (owner, 2026-12-08):
 * - off unless the owner opted in, and off whenever the kill switch is on;
 * - WhatsApp Business only;
 * - anything sensitive (OTP, passwords, card-like digits) is refused before a payload exists;
 * - metadata mode is the default and carries no message text;
 * - the destination is a constant, and it must pass a strict https + host + path check.
 */
object ForwardPolicy {
    const val ALLOWED_PACKAGE = "com.whatsapp.w4b"
    const val HOST = "zoz-appcontrol-notify-test.elzozhazem379.workers.dev"
    const val INGEST_PATH = "/ingest/appcontrol-notify"
    const val ENROLL_PATH = "/device/enroll"
    const val ENDPOINT = "https://$HOST$INGEST_PATH"
    const val ENROLL_ENDPOINT = "https://$HOST$ENROLL_PATH"

    data class Payload(val json: String, val dedupeKey: String)

    /** Strict: https only, no userinfo, exact host, exact path, no query or trailing junk. */
    fun isAllowedEndpoint(url: String, path: String = INGEST_PATH): Boolean {
        val u = url.trim()
        if (!u.startsWith("https://")) return false
        val rest = u.removePrefix("https://")
        if (rest.isEmpty() || rest.contains('@') || rest.contains(' ') || rest.contains('?')) return false
        val host = rest.substringBefore('/').lowercase()
        if (host != HOST) return false
        val actual = "/" + rest.substringAfter('/', "")
        return actual == path
    }

    fun payload(
        c: Captured,
        category: Category,
        forwardEnabled: Boolean,
        killSwitch: Boolean,
        textMode: Boolean,
    ): Payload? {
        if (!forwardEnabled || killSwitch) return null
        if (c.pkg != ALLOWED_PACKAGE) return null
        if (category == Category.SENSITIVE) return null
        if (!c.contentAvailable) return null
        // Defence in depth: the classifier runs again here, so a mislabelled category cannot leak a code.
        if (Classifier.isSensitive(c.title + "\n" + c.text)) return null
        if (!isAllowedEndpoint(ENDPOINT)) return null
        val key = Dedup.sha256Hex("${c.pkg}|${c.sbnId}|${c.postTime}")
        val from = if (textMode) c.title else maskSender(c.title)
        val json = buildString {
            append("{")
            append("\"package\":\"").append(esc(c.pkg)).append("\",")
            append("\"key\":\"").append(esc(key)).append("\",")
            append("\"from\":\"").append(esc(from)).append("\",")
            append("\"postedAt\":\"").append(esc(java.time.Instant.ofEpochMilli(c.postTime).toString())).append("\"")
            if (textMode && c.text.isNotEmpty()) append(",\"text\":\"").append(esc(c.text)).append("\"")
            append("}")
        }
        return Payload(json, key)
    }

    fun maskSender(title: String): String {
        val t = title.trim()
        if (t.isEmpty()) return ""
        val digits = t.filter { it.isDigit() }
        if (digits.length >= 4) return "****" + digits.takeLast(4)
        return t.take(1) + "***"
    }

    private fun esc(s: String): String = buildString {
        for (ch in s) when (ch) {
            '"' -> append("\\\"")
            '\\' -> append("\\\\")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> if (ch < ' ') append(" ") else append(ch)
        }
    }
}
