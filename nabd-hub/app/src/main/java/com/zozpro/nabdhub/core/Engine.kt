package com.zozpro.nabdhub.core

/**
 * The whole capture decision in pure Kotlin, so it is unit-testable without Android.
 * Order: capture switch, per-app consent, dedup, mask and truncate, log, then optional forward.
 * There is no reply, send-to-contact or other external action anywhere in this class.
 */
class Engine(
    private val settings: SettingsStore,
    val log: LineStore,
    val audit: LineStore,
    private val forwarder: Forwarder,
    private val runAsync: (() -> Unit) -> Unit = { it() },
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val dedup: Dedup = Dedup(),
    private val newEventId: () -> String = { java.util.UUID.randomUUID().toString() },
    private val newNonce: () -> String = { Payload.newNonce() },
) {
    fun handle(c: Captured): Outcome {
        if (!settings.captureEnabled) return Outcome.CAPTURE_OFF
        settings.noteSeen(c.pkg, c.label)
        val policy = settings.policy(c.pkg)
        if (policy == null || !policy.consented) return Outcome.NOT_SELECTED

        val key = Dedup.sha256Hex("${c.pkg}|${c.sbnId}|${c.postTime}|${c.title}|${c.text}")
        if (!dedup.firstSeen(key)) {
            audit("DEDUP", c.pkg, key.take(12))
            return Outcome.DUPLICATE
        }

        val masked = c.copy(
            title = Redact.mask(c.title).take(MAX_TITLE),
            text = Redact.mask(c.text).take(MAX_TEXT),
        )
        log.append(
            listOf(
                clock().toString(), masked.pkg, masked.label, masked.postTime.toString(),
                masked.title, masked.text, masked.contentAvailable.toString(),
            ),
        )
        audit("CAPTURED", c.pkg, if (masked.contentAvailable) "content" else "no_content")
        if (policy.forward) forward(masked, policy.forwardContent)
        return Outcome.CAPTURED
    }

    private fun forward(masked: Captured, includeContent: Boolean) {
        val endpoint = settings.endpoint
        val secret = settings.secret()
        val device = settings.deviceId
        if (!HttpsForwarder.isIngestUrl(endpoint) || secret == null || !Payload.isDeviceId(device)) {
            audit("FORWARD_SKIPPED", masked.pkg, "not_configured")
            return
        }
        if (!Payload.isPackage(masked.pkg)) {
            audit("FORWARD_SKIPPED", masked.pkg, "bad_package")
            return
        }
        val body = Payload.build(masked, newEventId(), includeContent).toByteArray(Charsets.UTF_8)
        if (body.size > MAX_BODY) {
            audit("FORWARD_SKIPPED", masked.pkg, "too_large")
            return
        }
        val ts = (clock() / 1000).toString()
        val nonce = newNonce()
        val req = ForwardRequest(endpoint, body, device, ts, nonce, Payload.sign(secret, ts, nonce, body))
        runAsync {
            try {
                val code = forwarder.send(req)
                audit(if (code in 200..299) "FORWARD_OK" else "FORWARD_FAIL", masked.pkg, "http_$code")
            } catch (e: Exception) {
                audit("FORWARD_FAIL", masked.pkg, e.javaClass.simpleName)
            }
        }
    }

    fun wipeLog() {
        log.clear()
        audit("WIPED", "-", "log")
    }

    fun stopCapture() {
        settings.captureEnabled = false
        audit("STOPPED", "-", "capture_off")
    }

    private fun audit(kind: String, pkg: String, detail: String) =
        this.audit.append(listOf(clock().toString(), kind, pkg, detail))

    companion object {
        const val MAX_TITLE = 80
        const val MAX_TEXT = 280
        const val MAX_BODY = 16384
    }
}
