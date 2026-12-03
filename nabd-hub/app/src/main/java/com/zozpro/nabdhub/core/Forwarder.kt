package com.zozpro.nabdhub.core

import java.net.HttpURLConnection
import java.net.URL

data class ForwardRequest(
    val endpoint: String,
    val body: ByteArray,
    val deviceId: String,
    val timestampSec: String,
    val nonce: String,
    val signature: String,
)

interface Forwarder {
    /** Returns the HTTP status code. Throws on transport failure. */
    fun send(req: ForwardRequest): Int
}

/** Sends over HTTPS only, to the one signed path. Unconnected until the owner approves and enrolls a device. */
class HttpsForwarder : Forwarder {
    override fun send(req: ForwardRequest): Int {
        require(isIngestUrl(req.endpoint)) { "endpoint must be https and end with the ingest path" }
        val conn = URL(req.endpoint).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 8000
            conn.readTimeout = 8000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("X-Nabd-Device", req.deviceId)
            conn.setRequestProperty("X-Nabd-Timestamp", req.timestampSec)
            conn.setRequestProperty("X-Nabd-Nonce", req.nonce)
            conn.setRequestProperty("X-Nabd-Signature", req.signature)
            conn.outputStream.use { it.write(req.body) }
            return conn.responseCode
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        fun isHttpsUrl(s: String): Boolean = s.startsWith("https://") && s.length > "https://".length

        /** https, no query or fragment, and the path is exactly the signed path. */
        fun isIngestUrl(s: String): Boolean =
            isHttpsUrl(s) && !s.contains('?') && !s.contains('#') && s.endsWith(Payload.PATH) &&
                s.removePrefix("https://").substringBefore('/').let { it.isNotEmpty() && '@' !in it }
    }
}

/** Test and unconnected-state stand-in: records requests, sends nothing. */
class MockForwarder(private val code: Int = 200) : Forwarder {
    val sent = mutableListOf<ForwardRequest>()
    override fun send(req: ForwardRequest): Int {
        sent.add(req)
        return code
    }
}
