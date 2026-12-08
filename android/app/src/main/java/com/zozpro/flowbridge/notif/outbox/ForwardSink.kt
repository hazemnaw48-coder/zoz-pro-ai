package com.zozpro.flowbridge.notif.outbox

import com.zozpro.flowbridge.notif.core.ForwardPolicy

/**
 * Where a payload goes. [offer] returns a short code that is safe to show ("sent", "duplicate",
 * "no_key", "bad_endpoint", "failed:<reason>"). Nothing else about the payload is returned.
 */
interface ForwardSink {
    fun offer(payload: ForwardPolicy.Payload): String
}

/** Used when no test key is configured: the app then has no network path at all. */
object NoopForwardSink : ForwardSink {
    override fun offer(payload: ForwardPolicy.Payload): String = "noop"
}
