package com.zozpro.flowbridge.notif.outbox

/**
 * Result of one delivery attempt.
 *
 * [code] is a short machine code such as "http_200", "timeout" or "tls_error". It never carries
 * message content, the payload, or any secret, so it is safe to store and show.
 */
data class DeliveryResult(
    val status: Int,
    val code: String,
    val duplicate: Boolean = false,
    val skipped: String = "",
)

/**
 * Sends one already-built payload. An implementation must never log the body, a header or a secret,
 * must never retry on its own, and must never follow a redirect.
 */
interface ForwardTransport {
    fun post(url: String, headers: Map<String, String>, body: String): DeliveryResult
}
