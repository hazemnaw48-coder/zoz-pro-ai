package com.zozpro.flowbridge.notif.core

/**
 * One notification as an event, with no content in it at all.
 *
 * This type is the only input the forwarding path accepts. It is built from three fields the
 * operating system exposes about a notification (package, notification id, post time) and has no
 * field for a title, a text, a sender, a number, a chat or an attachment. The forward path cannot
 * carry content because there is nowhere to put it.
 */
data class NotifEvent(
    val packageName: String,
    val notifId: Int,
    val postTime: Long,
) {
    /**
     * Dedupe key: SHA-256 over the three fields above, truncated to 32 hex chars. Enough to spot a
     * repeat, not reversible into any of its inputs, and it never includes the notification tag
     * (which apps often set to a chat identifier).
     */
    fun key(): String = Dedup.sha256Hex("$packageName|$notifId|$postTime").take(32)

    /**
     * The exact body sent to the Worker. Five fields, all metadata:
     * v (constant), event (constant "posted"), package (app id), postedAt (OS timestamp), key (hash).
     */
    fun json(): String = buildString {
        append("{\"v\":1,")
        append("\"event\":\"posted\",")
        append("\"package\":\"").append(esc(packageName)).append("\",")
        append("\"postedAt\":\"").append(java.time.Instant.ofEpochMilli(postTime).toString()).append("\",")
        append("\"key\":\"").append(key()).append("\"}")
    }

    /** Metadata forwarding is limited to WhatsApp Business, the same rule the Worker enforces. */
    fun allowed(): Boolean = packageName == ALLOWED_PACKAGE

    private fun esc(s: String): String = buildString {
        for (ch in s) when (ch) {
            '"' -> append("\\\"")
            '\\' -> append("\\\\")
            else -> if (ch < ' ') append(" ") else append(ch)
        }
    }

    companion object {
        const val ALLOWED_PACKAGE = "com.whatsapp.w4b"

        /** One constant for host and path, checked before every send. */
        val ENDPOINT: String = "https://" + ForwardPolicy.HOST + ForwardPolicy.INGEST_PATH
        val ENROLL_ENDPOINT: String = "https://" + ForwardPolicy.HOST + ForwardPolicy.ENROLL_PATH

        fun endpointAllowed(url: String, path: String = ForwardPolicy.INGEST_PATH): Boolean =
            ForwardPolicy.isAllowedEndpoint(url, path)
    }
}
