package com.zozpro.flowbridge.notif.outbox

import com.zozpro.flowbridge.notif.core.ForwardPolicy

/**
 * Where a payload would go. In this test build the only implementation is [NoopForwardSink]: nothing
 * leaves the device, there is no network code in the app, and no key is stored anywhere.
 */
interface ForwardSink {
    fun offer(payload: ForwardPolicy.Payload)
}

object NoopForwardSink : ForwardSink {
    override fun offer(payload: ForwardPolicy.Payload) {
        // Intentionally empty. This build performs no network call.
    }
}
