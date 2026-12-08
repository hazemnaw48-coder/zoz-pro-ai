package com.zozpro.flowbridge.notif.outbox

import com.zozpro.flowbridge.notif.core.NotifEvent

/**
 * Sends one event immediately and keeps it if that fails.
 *
 * Order of work: endpoint check, credential, one HTTPS attempt with the caller's timeouts. A 2xx is
 * the end of it. Anything else puts the event in the encrypted outbox and asks for one retry later;
 * it does not start a loop and it does not look for new notifications.
 *
 * Retry is a single delayed job per failure, with the delays below, capped at 30 minutes. The job
 * runs only while the outbox is non-empty, so a healthy device schedules nothing.
 */
class NotifDispatcher(
    private val outbox: NotifOutbox,
    private val transport: ForwardTransport,
    private val credential: () -> String?,
    private val scheduleRetry: (delayMs: Long) -> Unit = {},
    private val retryDelaysMs: LongArray = DEFAULT_DELAYS,
) {

    /** Returns a short machine code for the settings line, never a payload or a secret. */
    fun submit(event: NotifEvent): String {
        if (!NotifEvent.endpointAllowed(NotifEvent.ENDPOINT)) return CODE_BAD_ENDPOINT
        val cred = credential()?.trim().orEmpty()
        if (cred.isEmpty()) return CODE_NO_CREDENTIAL
        val code = send(event, cred)
        if (code == CODE_SENT || code == CODE_DUPLICATE || code.startsWith(CODE_SKIPPED)) return code
        outbox.add(event, 0)
        scheduleRetry(delayFor(0))
        return CODE_QUEUED
    }

    /** Drains what the outbox holds, oldest first, and stops at the first failure. Returns the count sent. */
    fun flush(): Int {
        val cred = credential()?.trim().orEmpty()
        if (cred.isEmpty()) return 0
        var delivered = 0
        for (pending in outbox.peek(MAX_PER_FLUSH)) {
            val code = send(pending.event, cred)
            if (code == CODE_SENT || code == CODE_DUPLICATE || code.startsWith(CODE_SKIPPED)) {
                outbox.remove(pending.localId)
                delivered += 1
            } else {
                outbox.remove(pending.localId)
                outbox.add(pending.event, pending.attempts + 1)
                scheduleRetry(delayFor(pending.attempts + 1))
                break
            }
        }
        return delivered
    }

    fun pending(): Int = outbox.size()

    private fun send(event: NotifEvent, credential: String): String {
        val result = runCatching {
            transport.post(
                NotifEvent.ENDPOINT,
                mapOf(
                    "Content-Type" to "application/json; charset=utf-8",
                    "x-zoz-device-credential" to credential,
                    "User-Agent" to "zoz-app-control-event/1",
                ),
                event.json(),
            )
        }.getOrElse { return CODE_FAILED + ":exception" }
        return when {
            result.status in 200..299 && result.duplicate -> CODE_DUPLICATE
            result.status in 200..299 && result.skipped.isNotEmpty() -> CODE_SKIPPED + ":" + result.skipped
            result.status in 200..299 -> CODE_SENT
            else -> CODE_FAILED + ":" + result.code
        }
    }

    private fun delayFor(attempts: Int): Long = retryDelaysMs[attempts.coerceIn(0, retryDelaysMs.size - 1)]

    companion object {
        const val CODE_SENT = "sent"
        const val CODE_DUPLICATE = "duplicate"
        const val CODE_QUEUED = "queued"
        const val CODE_NO_CREDENTIAL = "no_credential"
        const val CODE_BAD_ENDPOINT = "bad_endpoint"
        const val CODE_SKIPPED = "skipped"
        const val CODE_FAILED = "failed"
        const val MAX_PER_FLUSH = 20
        val DEFAULT_DELAYS = longArrayOf(2_000, 8_000, 30_000, 120_000, 600_000, 1_800_000)
    }
}
