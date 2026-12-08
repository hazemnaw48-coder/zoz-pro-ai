package com.zozpro.flowbridge.notif.outbox

import com.zozpro.flowbridge.notif.core.ForwardPolicy

/**
 * Delivers one metadata-only payload to the fixed isolated test endpoint.
 *
 * Refuses to send when the endpoint fails the strict check, when this device is not paired, or when
 * the same payload key was already delivered by this process. It never logs anything.
 */
class HttpForwardSink(
    private val transport: ForwardTransport,
    private val credentialProvider: () -> String?,
    private val endpoint: String = ForwardPolicy.ENDPOINT,
    private val maxRememberedKeys: Int = 500,
) : ForwardSink {

    private val delivered = LinkedHashSet<String>()

    @Synchronized
    override fun offer(payload: ForwardPolicy.Payload): String {
        if (!ForwardPolicy.isAllowedEndpoint(endpoint)) return CODE_BAD_ENDPOINT
        val credential = credentialProvider()?.trim().orEmpty()
        if (credential.isEmpty()) return CODE_NO_CREDENTIAL
        if (payload.dedupeKey.isNotEmpty() && delivered.contains(payload.dedupeKey)) return CODE_DUPLICATE

        val result = transport.post(
            endpoint,
            mapOf(
                "Content-Type" to "application/json; charset=utf-8",
                "x-zoz-device-credential" to credential,
                "User-Agent" to "zoz-app-control-inbound-test/1",
            ),
            payload.json,
        )

        val ok = result.status in 200..299
        if (ok && payload.dedupeKey.isNotEmpty()) {
            delivered.add(payload.dedupeKey)
            while (delivered.size > maxRememberedKeys) delivered.remove(delivered.first())
        }
        return when {
            ok && result.duplicate -> CODE_DUPLICATE
            ok && result.skipped.isNotEmpty() -> CODE_SKIPPED + ":" + result.skipped
            ok -> CODE_SENT
            else -> CODE_FAILED + ":" + result.code
        }
    }

    companion object {
        const val CODE_SENT = "sent"
        const val CODE_DUPLICATE = "duplicate"
        const val CODE_NO_CREDENTIAL = "no_credential"
        const val CODE_BAD_ENDPOINT = "bad_endpoint"
        const val CODE_SKIPPED = "skipped"
        const val CODE_FAILED = "failed"
    }
}
