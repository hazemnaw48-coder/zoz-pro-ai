package com.zozpro.flowbridge.notif.outbox

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import javax.net.ssl.SSLException

/**
 * The only network code in the app: one HTTPS POST to the fixed test endpoint.
 *
 * No logging at all, no retries, no redirects, no cookies. The response body is read only far enough
 * to see the receiver's own duplicate flag; it is never stored or logged.
 */
class HttpsForwardTransport(
    private val connectTimeoutMs: Int = 8_000,
    private val readTimeoutMs: Int = 8_000,
) : ForwardTransport {

    override fun post(url: String, headers: Map<String, String>, body: String): DeliveryResult {
        var conn: HttpURLConnection? = null
        return try {
            val u = URL(url)
            if (u.protocol != "https") return DeliveryResult(0, "not_https")
            conn = (u.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                instanceFollowRedirects = false
                useCaches = false
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                doOutput = true
                for ((k, v) in headers) setRequestProperty(k, v)
            }
            val bytes = body.toByteArray(Charsets.UTF_8)
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
            val status = conn.responseCode
            val reply = readSmall(conn, status)
            DeliveryResult(
                status = status,
                code = "http_$status",
                duplicate = reply.contains("\"duplicate\":true"),
                skipped = skippedReason(reply),
            )
        } catch (e: java.net.SocketTimeoutException) {
            DeliveryResult(0, "timeout")
        } catch (e: SSLException) {
            DeliveryResult(0, "tls_error")
        } catch (e: IOException) {
            DeliveryResult(0, "io_error")
        } finally {
            conn?.disconnect()
        }
    }

    /** Only the receiver's own machine reason, e.g. "otp_suspected". Never message content. */
    private fun skippedReason(reply: String): String {
        val m = Regex("\"skipped\"\\s*:\\s*\"([a-z_]{1,32})\"").find(reply) ?: return ""
        return m.groupValues[1]
    }

    private fun readSmall(conn: HttpURLConnection, status: Int): String {
        val stream = if (status in 200..299) conn.inputStream else conn.errorStream ?: return ""
        return stream.use { s ->
            val buf = ByteArray(512)
            val n = s.read(buf)
            if (n <= 0) "" else String(buf, 0, n, Charsets.UTF_8)
        }
    }
}
